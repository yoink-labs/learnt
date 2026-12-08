import { conceptSourceLink, type ConceptGraph, type ConceptInference, type ConceptSource } from "@learnt/protocol";
import { describe, expect, it } from "vitest";
import { Database, MIGRATIONS } from "../src/db.ts";
import { cid, startHost, tempDir, type Running } from "./harness.ts";
import { FakeAdapter } from "./fakes.ts";

const clock = "Clock drift makes physical timestamps drift apart.";
const timing = "The signal's travel time determines the measured distance.";
const rings = "Distance rings show every location at the measured distance.";
const proposal: ConceptInference = {
  sourceConcept: "Clock drift", targetConcept: "Signal timing", relation: "relates to",
  explanation: "Clock drift changes the apparent travel time, which changes the measured distance.",
  sourceQuote: clock, targetQuote: timing,
};

const graph = async (host: Running, lesson?: string): Promise<ConceptGraph> => {
  const response = await host.get(`/api/v1/concepts${lesson ? `?lesson=${lesson}` : ""}`);
  expect(response.status).toBe(200);
  return response.json();
};

async function message(host: Running, lessonId: string, text: string): Promise<ConceptSource> {
  const response = await host.send(lessonId, text);
  expect(response.status).toBe(200);
  await host.waitSettled(lessonId);
  return { kind: "message", lessonId, messageId: response.json().result.messageId };
}

async function note(host: Running, lessonId: string, objectId: string, text: string): Promise<ConceptSource> {
  const response = await host.post(`/api/v1/lessons/${lessonId}/commands`, {
    commandId: cid(), kind: "object.create", objectId,
    object: { kind: "text", x: -212, y: 91, width: 300, height: 68, text },
  });
  expect(response.status).toBe(200);
  return { kind: "object", lessonId, objectId, revision: 1 };
}

describe("concept connections", () => {
  it("adds concept tables to an existing library with search enabled", () => {
    const db = new Database(":memory:");
    try {
      db.migrate(MIGRATIONS.filter(([name]) => name !== "0028_concept_connections.sql"));
      expect(db.migrate()).toEqual(["0028_concept_connections.sql"]);
      expect(db.get("SELECT COUNT(*) AS count FROM concept_connections")?.count).toBe(0);
      expect(db.migrate()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("checks two persisted locations, derives backlinks, counts each appearance once and preserves a moved canvas", async () => {
    const dir = tempDir();
    const tutor = new FakeAdapter();
    const host = await startHost(dir, { tutor });
    const gps = await host.createLesson("GPS and trilateration");
    const distributed = await host.createLesson("Distributed ordering");
    const unlinked = await host.createLesson("Unrelated lesson");
    const source = await message(host, distributed, `Background. ${clock} Extra context.`);
    const target = await note(host, gps, "timing", timing);
    const target2 = await note(host, gps, "rings", rings);
    const source2 = await message(host, gps, timing);

    const arrange = await host.post(`/api/v1/lessons/${gps}/commands`, {
      commandId: cid(), kind: "object.update", objectId: "timing", expectedRevision: 1, patch: { x: 130, y: -84, text: "This is the updated note." },
    });
    expect(arrange.status).toBe(200);
    const viewport = `/api/v1/lessons/${gps}/views/web_a`;
    expect((await host.request("PUT", viewport, {
      body: { viewport: { x: -54, y: 18, zoom: 1.4 }, selectedObjectId: "timing", split: 0.38 },
      headers: { origin: host.origin },
    })).status).toBe(200);
    const beforeView = (await host.get(viewport)).json();
    const before = await host.snapshot(gps);

    tutor.opts.reply = JSON.stringify(proposal);
    const command = { commandId: cid(), source, target };
    const [first, retry] = await Promise.all([
      host.post("/api/v1/concepts/connect", command),
      host.post("/api/v1/concepts/connect", command),
    ]);
    expect(first.status, first.text).toBe(200);
    expect(retry.json()).toEqual(first.json());
    expect(tutor.calls.filter(([method, params]) => method === "thread.open" && params.role === "consultant")).toHaveLength(1);
    expect([...tutor.sinks.values()].at(-1)?.tool).toBeUndefined();
    const id = first.json().result.connectionId;
    const edge = (await graph(host, gps)).connections[0]!;
    expect(edge).toMatchObject({ id, source: { lessonTitle: "Distributed ordering", quote: clock },
      target: { source: target, quote: timing, available: true }, model: "fake" });
    expect((await graph(host, distributed)).connections).toEqual([edge]);
    expect((await graph(host, unlinked)).connections).toEqual([]);
    expect(conceptSourceLink(edge.source.source)).toContain(`&start=12&end=${12 + clock.length}`);
    expect(conceptSourceLink(edge.target.source)).toBe(`/lessons/${gps}?object=timing&rev=1&citation=1`);
    expect(await host.snapshot(gps)).toEqual(before);
    expect((await host.get(viewport)).json()).toEqual(beforeView);

    tutor.opts.reply = JSON.stringify({ ...proposal, sourceConcept: proposal.targetConcept, targetConcept: proposal.sourceConcept,
      sourceQuote: timing, targetQuote: clock });
    const reverse = await host.post("/api/v1/concepts/connect", { commandId: cid(), source: target, target: source });
    expect(reverse.json().result.connectionId).toBe(id);

    tutor.opts.reply = JSON.stringify({ ...proposal, sourceConcept: "signal  timing", targetConcept: "Distance rings",
      relation: "explains", sourceQuote: timing, targetQuote: rings });
    for (const occurrence of [target, source2]) {
      const response = await host.post("/api/v1/concepts/connect", {
        commandId: cid(), source: occurrence, target: target2, fromConceptId: occurrence === target ? edge.to : undefined,
      });
      expect(response.status, response.text).toBe(200);
    }
    expect((await graph(host)).concepts.map(({ name, referenceCount }) => [name, referenceCount])).toEqual([
      ["Clock drift", 1], ["Signal timing", 2], ["Distance rings", 1],
    ]);
    for (const [left, right, flipped] of [[source, target, false], [target, source, true]] as const) {
      tutor.opts.reply = JSON.stringify({ ...proposal, relation: "explains", ...(flipped ? {
        sourceConcept: proposal.targetConcept, targetConcept: proposal.sourceConcept, sourceQuote: timing, targetQuote: clock,
      } : {}) });
      expect((await host.post("/api/v1/concepts/connect", { commandId: cid(), source: left, target: right })).status).toBe(200);
    }
    const directional = (await graph(host)).connections.slice(-2);
    expect(directional.map(({ from, to }) => [from, to])).toEqual([[edge.from, edge.to], [edge.to, edge.from]]);
    await host.stop();
    const restarted = await startHost(dir);
    expect((await graph(restarted)).connections).toHaveLength(5);
    const removed = await restarted.post(`/api/v1/lessons/${gps}/commands`, {
      commandId: cid(), kind: "object.delete", objectId: "timing", expectedRevision: 2,
    });
    expect(removed.status).toBe(200);
    expect((await graph(restarted)).connections[0]?.target).toMatchObject({ available: false, quote: timing });
  });

  it("compares only the selected transcription and rejects a correction during inference", async () => {
    const tutor = new FakeAdapter();
    const host = await startHost(tempDir(), { tutor });
    const source = await message(host, await host.createLesson("Clocks"), clock);
    const lessonId = await host.createLesson("Photographed worksheet");
    tutor.auto = false;
    const sent = await host.send(lessonId, "Private background outside the comparison");
    const transcriptionTurn = sent.json().result.turnId;
    await expect.poll(() => tutor.held.has(transcriptionTurn)).toBe(true);
    const assetHash = "a".repeat(64);
    host.host.db.run("INSERT INTO assets (hash, mime, size, width, height, created_at) VALUES (?, 'image/png', 10, 80, 120, 'now')", assetHash);
    const box = { x: 0, y: 0, width: 80, height: 120 };
    host.host.canvas.apply(lessonId, { kind: "object.create", commandId: cid(), objectId: "photo",
      object: { ...box, kind: "image", assetHash, text: "Private photo caption" },
    }, { author: "learner" });
    host.host.canvas.apply(lessonId, { kind: "object.create", commandId: cid(), objectId: "line",
      object: { ...box, kind: "text", text: timing, anchorId: "photo", transcription: { line: 1, photoRevision: 1, format: "text" } },
    }, { author: "tutor", turnId: transcriptionTurn });
    tutor.release(transcriptionTurn);
    await host.waitSettled(lessonId);

    tutor.opts.reply = JSON.stringify(proposal);
    const pending = host.post("/api/v1/concepts/connect", {
      commandId: cid(), source, target: { kind: "photo", lessonId, objectId: "photo" },
    });
    await expect.poll(() => tutor.held.size).toBe(1);
    const prompt = [...tutor.held.values()][0]!;
    expect(prompt.conceptComparison).toEqual({ source: clock, target: timing });
    expect(prompt.text).not.toContain("Private");
    expect(tutor.sinks.get(prompt.turnId)?.tool).toBeUndefined();
    const edit = await host.post(`/api/v1/lessons/${lessonId}/commands`, {
      commandId: cid(), kind: "object.update", objectId: "line", expectedRevision: 1, patch: { text: rings },
    });
    expect(edit.status).toBe(200);
    tutor.release(prompt.turnId);
    expect((await pending).status).toBe(409);
    expect((await graph(host)).connections).toEqual([]);
  });

  it("quotes the chosen notebook revision and keeps the live backlink tied to the same block", async () => {
    const tutor = new FakeAdapter();
    const host = await startHost(tempDir(), { tutor });
    const lessonId = await host.createLesson("Clock notes");
    const another = await host.createLesson("Signal timing");
    const target = await message(host, another, timing);
    const source = { kind: "notebook", lessonId, pageId: "notes", blockId: "drift", revision: 1 } satisfies ConceptSource;
    const command = async (data: object) => host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), ...data });
    const compose = (fields: object) => command({ kind: "notebook.compose", pageId: source.pageId, ...fields });
    const block = { kind: "passage", id: source.blockId, text: clock };
    await note(host, lessonId, "clock-diagram", "Clock diagram");
    expect((await compose({ title: "Lab notes", blocks: [block,
      { kind: "diagram", id: "diagram", objectIds: ["clock-diagram"] },
    ] })).status).toBe(200);
    expect((await compose({ expectedRevision: 1, blocks: [{ ...block, text: "The corrected clock is now stable." }] })).status).toBe(200);

    tutor.opts.reply = JSON.stringify(proposal);
    const connect = (location: ConceptSource) => host.post("/api/v1/concepts/connect", { commandId: cid(), source: location, target });
    expect((await connect({ ...source, lessonId: another })).status).toBe(404);
    expect((await connect({ ...source, revision: 9 })).status).toBe(404);
    expect((await connect({ ...source, blockId: "diagram" })).status).toBe(404);
    expect((await connect({ ...source, revision: 2 })).status).toBe(422);
    const saved = await connect(source);
    expect(saved.status, saved.text).toBe(200);
    expect(await graph(host, another)).toMatchObject({
      connections: [{ source: { source, quote: clock, available: true }, target: { source: target, quote: timing } }],
    });
    expect(conceptSourceLink(source)).toBe(`/lessons/${lessonId}?notebook=notes&block=drift`);

    expect((await compose({ expectedRevision: 2, blocks: [{ ...block, text: clock }] })).status).toBe(200);
    const sameAppearance = await connect({ ...source, revision: 3 });
    expect(sameAppearance.json().result.connectionId).toBe(saved.json().result.connectionId);
    expect((await graph(host)).concepts.find(({ name }) => name === "Clock drift")?.referenceCount).toBe(1);
    expect((await compose({ expectedRevision: 3, blocks: [] })).status).toBe(200);
    expect((await graph(host)).connections[0]?.source).toMatchObject({ source, quote: clock, available: false });
    expect((await connect(source)).status).toBe(404);
  });

  it("does not write edges for missing or fabricated evidence, or when the tutor finds no relationship", async () => {
    const tutor = new FakeAdapter();
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson();
    const original = await message(host, lesson, `${clock} Unrelated sentence about apples.`);
    if (original.kind !== "message") throw new Error("Expected a message");
    const source = { ...original, range: { start: 0, end: clock.length } };
    const target = await note(host, lesson, "timing", timing);
    const connect = (overrides = {}) => host.post("/api/v1/concepts/connect", { commandId: cid(), source, target, ...overrides });

    expect((await connect({ target: { ...target, lessonId: "missing" } })).status).toBe(404);
    expect((await connect({ target: original })).status).toBe(400);
    tutor.opts.reply = JSON.stringify({ ...proposal, sourceQuote: "Unrelated sentence about apples." });
    expect((await connect()).status).toBe(422);
    tutor.opts.reply = JSON.stringify({ ...proposal, targetQuote: "A fabricated quotation." });
    expect((await connect()).status).toBe(422);
    const secondMessage = await message(host, lesson, `Other context. ${timing}`);
    if (secondMessage.kind !== "message") throw new Error("Expected a message");
    tutor.opts.reply = JSON.stringify(proposal);
    expect((await connect({ target: { ...secondMessage, range: { start: 0, end: 14 } } })).status).toBe(422);
    tutor.opts.reply = "null";
    const response = await connect();
    expect(response.status).toBe(200);
    expect(response.json().result.connectionId).toBeNull();
    expect(await graph(host)).toEqual({ concepts: [], connections: [] });
    tutor.opts.reply = JSON.stringify(proposal);
    const commandId = cid();
    const db = host.host.db;
    db.run("CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON command_receipts BEGIN SELECT RAISE(ABORT, 'receipt failed'); END");
    expect((await connect({ commandId })).status).toBe(500);
    expect(db.get("SELECT COUNT(*) AS count FROM concepts")?.count).toBe(0);
    expect((await graph(host)).connections).toEqual([]);
    db.run("DROP TRIGGER fail_receipt");
    const saved = await connect({ commandId });
    expect(saved.status).toBe(200);
    expect((await connect({ commandId })).json()).toEqual(saved.json());
    expect((await connect({ commandId, target: secondMessage })).status).toBe(409);
    const visitor = await startHost(tempDir(), { signedIn: false });
    expect((await visitor.get("/api/v1/concepts")).status).toBe(401);
  });
});
