import { conceptSourceLink, type ConceptGraph, type ConceptInference, type ConceptSource } from "@learnt/protocol";
import { describe, expect, it } from "vitest";
import { Database, MIGRATIONS } from "../src/db.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";
import { FakeAdapter } from "./fakes.ts";
import { RoutingFake } from "./routing-fake.ts";
import { lessonEvent, lessonSnapshot } from "../src/protocol.ts";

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

const command = (host: Running, lessonId: string, body: object) =>
  host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), ...body });

async function seedAppearances(host: Running) {
  const past = await host.createLesson("Clock lab");
  const current = await host.createLesson("Satellite ranging");
  const source = { kind: "notebook", lessonId: past, pageId: "notes", blockId: "drift", revision: 1 } as const;
  expect((await command(host, past, { kind: "notebook.compose", pageId: source.pageId, title: "Clocks",
    blocks: [{ kind: "passage", id: source.blockId, text: clock }],
  })).status).toBe(200);
  const target = await note(host, current, "timing", timing);
  const currentSource = await note(host, current, "drift", clock);
  for (const location of [source, currentSource]) {
    const response = await host.post("/api/v1/concepts/connect", { commandId: cid(), source: location, target });
    expect(response.status, response.text).toBe(200);
    expect(response.json().result.connectionId).toBeTruthy();
  }
  return { current, source, currentSource };
}

const cite = (args: Record<string, unknown> = { appearance: 1 }) => ({ name: "cite_past_concept", actionId: cid(), args });
const followUp = "How does clock drift change signal timing?";
const explanation = "Clock drift adds a timing error.";

describe("ordinary tutor concept citations", () => {
  it("commits one earlier appearance, restores it on restart, and checks that its source still opens", async () => {
    const dir = tempDir();
    const tutor = new FakeAdapter({ reply: JSON.stringify(proposal) });
    let host = await startHost(dir, { tutor });
    const { current, source } = await seedAppearances(host);
    tutor.auto = false;
    const ask = async () => {
      const sent = await host.send(current, followUp);
      expect(sent.status, sent.text).toBe(200);
      const { turnId } = sent.json().result;
      await expect.poll(() => tutor.held.has(turnId)).toBe(true);
      return { prompt: tutor.held.get(turnId)!, sink: tutor.sinks.get(turnId)! };
    };
    const opening = await ask();
    expect(opening.prompt.conceptCandidates).toBeUndefined();
    expect(opening.sink.tool!(cite())).toMatchObject({ ok: false, code: "bad_request" });
    opening.sink.completed(explanation, "fake");
    const beforeCitation = (await host.waitSettled(current)).latestSequence;
    const omitted = await ask();
    expect(omitted.sink.tool!(cite())).toMatchObject({ ok: true });
    omitted.sink.completed("An offset changes the elapsed time.", "fake");
    expect((await host.waitSettled(current)).messages.at(-1)?.conceptCitation).toBeUndefined();

    const { prompt, sink } = await ask();
    expect(prompt.conceptCandidates).toEqual([
      { name: "Signal timing", lessonTitle: "Satellite ranging", quote: timing },
      { name: "Clock drift", lessonTitle: "Clock lab", quote: clock },
    ]);
    expect(sink.tool!(cite({ appearance: 2, source }))).toMatchObject({ ok: false, code: "bad_request" });
    expect(sink.tool!(cite({ appearance: 2 }))).toMatchObject({ ok: true });
    expect(sink.tool!(cite())).toMatchObject({ ok: false, code: "citation_full" });
    sink.completed(explanation, "fake");
    const saved = { name: "Clock drift", lessonTitle: "Clock lab", quote: clock, source };
    const reply = (await host.waitSettled(current)).messages.at(-1)!;
    expect(reply.conceptCitation).toEqual(saved);

    const { cookie, port } = host;
    await host.stop();
    host = await startHost(dir, { cookie, port, tutor });
    const reopen = await host.snapshot(current);
    const replay = () => host.host.store.eventsAfter(current, beforeCitation).filter((event) => event.type === "turn.completed");
    expectValid(lessonSnapshot, reopen);
    expect(reopen.messages.find(({ id }) => id === reply.id)?.conceptCitation).toEqual(saved);
    for (const event of replay()) expectValid(lessonEvent, event);
    expect(replay()).toContainEqual(expect.objectContaining({ result: expect.objectContaining({ message: reply }) }));

    const inFlight = await ask();
    expect(inFlight.sink.tool!(cite({ appearance: 2 }))).toMatchObject({ ok: true });
    const remove = await command(host, source.lessonId, {
      kind: "notebook.compose", pageId: source.pageId, expectedRevision: 1, blocks: [],
    });
    expect(remove.status, remove.text).toBe(200);
    inFlight.sink.completed(explanation, "fake");
    const restored = await host.waitSettled(current);
    expect(restored.messages.every(({ conceptCitation }) => !conceptCitation)).toBe(true);
    expect(replay().every(({ result }) => !result.message.conceptCitation)).toBe(true);
    expect(host.host.db.get(
      "SELECT json_type(result_json, '$.message.conceptCitation') AS citation FROM events WHERE lesson_id = ? AND type = 'turn.completed' ORDER BY sequence DESC LIMIT 1",
      current,
    )).toEqual({ citation: null });
  });

  it.each(["failure", "cancellation", "handoff"] as const)("drops a staged citation across %s", async (outcome) => {
    const tutor = new RoutingFake((model, prompt, sink) => {
      if (prompt.conceptComparison) sink.completed(JSON.stringify(proposal), model);
    });
    const host = await startHost(tempDir(), { adapter: "daex", tutor });
    const { current } = await seedAppearances(host);
    const routing = { tutors: [{ modelId: "haiku", effort: null }, { modelId: "sonnet", effort: null }], consultant: null,
      auto: true, fallbackOnProviderFailure: false };
    expect((await host.request("PUT", "/api/v1/tutor/routing", { headers: { origin: host.origin }, body: routing })).status).toBe(200);
    const turns = () => tutor.sends.filter(({ prompt }) => !prompt.conceptComparison);
    await host.send(current, "How does GPS work?");
    await expect.poll(() => turns().length).toBe(1);
    turns()[0]!.sink.completed("Start with the time of flight.", "haiku");
    await host.waitSettled(current);
    const sent = await host.send(current, followUp);
    const { turnId } = sent.json().result;
    await expect.poll(() => turns().length).toBe(2);
    const first = turns()[1]!.sink;
    expect(first.tool!(cite({ appearance: 2 }))).toMatchObject({ ok: true });
    if (outcome === "cancellation") {
      expect((await command(host, current, { kind: "turn.cancel", turnId })).status).toBe(200);
    } else {
      first.error({ code: outcome === "handoff" ? "rate_limited" : "provider_busy", message: "Try again", recoverable: true });
    }
    expect(first.tool!(cite({ appearance: 2 }))).toMatchObject({ ok: false, code: "turn_ended" });
    if (outcome !== "handoff") {
      await host.waitSettled(current);
      expect((await command(host, current, { kind: "turn.retry", turnId })).status).toBe(200);
    }
    await expect.poll(() => turns().length).toBe(3);
    const next = turns()[2]!;
    expect(next.model).toBe(outcome === "handoff" ? "sonnet" : "haiku");
    next.sink.completed(explanation, next.model);
    const snapshot = await host.waitSettled(current);
    expect(snapshot.messages.at(-1)).toMatchObject({ text: explanation });
    expect(snapshot.messages.at(-1)?.conceptCitation).toBeUndefined();
  });
});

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
