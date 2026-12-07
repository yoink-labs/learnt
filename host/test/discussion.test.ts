import { describe, expect, it, vi } from "vitest";
import { objectPreview, selectionReference, type CanvasObject, type GlossaryTerm, type SelectionAttachment } from "@learnt/protocol";
import type { TutorToolCall } from "@learnt/bridge";
import sharp from "sharp";
import { REPLY, FakeAdapter } from "./fakes.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";
import { lessonEvent, lessonSnapshot } from "../src/protocol.ts";

const box = { kind: "rect", x: 4, y: 8, width: 100, height: 100, text: "Original" };
const tutorReadyWait = { timeout: 3000 };

async function command(host: Running, lessonId: string, body: Record<string, unknown>) {
  return host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), ...body });
}

async function ok(host: Running, lessonId: string, body: Record<string, unknown>) {
  const response = await command(host, lessonId, body);
  expect(response.status, response.text).toBe(200);
  return response.json().result;
}

async function hold(host: Running, lessonId: string, body = {}) {
  const { turnId } = await ok(host, lessonId, { kind: "message.send", text: "What does this mean?", ...body });
  // The tutor receives the turn after the selected canvas region is rendered.
  await vi.waitFor(() => expect(host.fake.sinks.has(turnId)).toBe(true), tutorReadyWait);
  return { turnId, tool: (call: TutorToolCall) => host.fake.sinks.get(turnId)!.tool!(call) };
}

describe("discussion context", () => {
  it("sends the selected diagram crop with annotations, reusing it until an edit", async () => {
    const term = { term: "Annotation", definition: "An annotation adds information to a diagram.", example: "A label names a part." };
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false, reply: `${term.definition} ${term.example}` }) });
    const lesson = await host.createLesson();
    const { objectId } = await ok(host, lesson, { kind: "object.create", object: box });
    const { objectId: noteId } = await ok(host, lesson, { kind: "object.create",
      object: { kind: "text", x: 12, y: 18, width: 80, height: 24, anchorId: objectId, text: "Check" },
    });
    const { objectId: penId } = await ok(host, lesson, { kind: "object.create",
      object: { kind: "pen", x: 8, y: 12, width: 32, height: 20, points: [{ x: 0, y: 0 }, { x: 32, y: 20 }] },
    });
    await ok(host, lesson, { kind: "object.create", object: { ...box, x: 2000, text: "Distant" } });
    const context = async (body: Record<string, unknown>, glossary?: GlossaryTerm) => {
      const { turnId, tool } = await hold(host, lesson, body);
      if (glossary) expect(tool({ name: "save_glossary_term", actionId: "annotation", args: { ...glossary } }).ok).toBe(true);
      const result = host.fake.held.get(turnId)!.context;
      host.fake.release(turnId);
      const saved = await host.waitSettled(lesson);
      if (glossary) expect(saved.messages.at(-1)?.glossary).toEqual([glossary]);
      return result;
    };
    expect(await context({ text: "What is the capital of France?" })).not.toHaveProperty("visualRegionPng");
    const ask = { selection: { kind: "object", objectId, revision: 1 } };
    const initial = await context(ask, term);
    expect(initial?.visualRegion?.objects).toHaveLength(3);
    expect(initial?.visualRegion?.objects).toEqual(expect.arrayContaining([
      { objectId, revision: 1 }, { objectId: noteId, revision: 1 }, { objectId: penId, revision: 1 },
    ]));
    expect(await sharp(initial!.visualRegionPng!).metadata()).toMatchObject({ format: "png" });
    const same = await context(ask);
    expect(same?.visualRegion).toEqual(initial?.visualRegion);
    expect(same).not.toHaveProperty("visualRegionPng");
    await ok(host, lesson, { kind: "object.label", objectId: noteId, expectedRevision: 1, text: "Recheck" });
    const edited = await context(ask);
    expect(edited?.visualRegion?.bounds).toEqual(initial?.visualRegion?.bounds);
    expect(edited?.visualRegion?.objects).toContainEqual({ objectId: noteId, revision: 2 });
    expect(edited?.changes).toMatchObject([{ id: noteId, revision: 2 }]);
    expect(edited?.visualRegionPng).toBeDefined();
    expect(Buffer.compare(edited!.visualRegionPng!, initial!.visualRegionPng!)).not.toBe(0);
    const explicit = await context({ text: "Where is the annotation on this diagram?" });
    expect(explicit?.visualRegion?.bounds.width).toBeGreaterThan(edited!.visualRegion!.bounds.width);
    expect(explicit?.visualRegionPng).toBeDefined();
  });

  it("attaches an immutable object revision and sends per-thread changes", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const { objectId } = await ok(host, lesson, { kind: "object.create", object: box });
    await ok(host, lesson, { kind: "object.label", objectId, expectedRevision: 1, text: "New" });
    const first = await hold(host, lesson, { selection: { kind: "object", objectId, revision: 1 } });
    expect(host.fake.held.get(first.turnId)).toMatchObject({
      context: {
        selection: { objectId, revision: 1, preview: "Box · rev 1 · Original" },
        selectedObject: { id: objectId, revision: 1, text: "Original" },
        changes: [{ id: objectId, revision: 2, text: "New" }],
      },
    });
    expect(first.tool({ name: "read_selection", args: {}, actionId: "read" })).toMatchObject({
      ok: true, value: { selectedObject: { id: objectId, revision: 1 } },
    });
    expectValid(lessonSnapshot, await host.snapshot(lesson));
    host.fake.release(first.turnId);
    const unchanged = await hold(host, lesson);
    expect(host.fake.held.get(unchanged.turnId)).not.toHaveProperty("context");
    host.fake.release(unchanged.turnId);
    await ok(host, lesson, { kind: "object.label", objectId, expectedRevision: 2, text: "Newest" });
    const changed = await hold(host, lesson);
    expect(host.fake.held.get(changed.turnId)).toMatchObject({ context: { changes: [{ id: objectId, revision: 3 }] } });
    expect(host.fake.count("thread.open")).toBe(1);
  });

  it("rebuilds the canvas baseline and resolves the same selected revision when a retry opens a new model thread", async () => {
    const dataDir = tempDir();
    const host = await startHost(dataDir, { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const { objectId } = await ok(host, lesson, { kind: "object.create", object: box });
    const { turnId } = await hold(host, lesson, { selection: { kind: "object", objectId, revision: 1 } });
    await ok(host, lesson, { kind: "object.label", objectId, expectedRevision: 1, text: "Edited while replying" });
    await host.stop();
    const successor = await startHost(dataDir, { tutor: new FakeAdapter({ auto: false }) });
    const retry = await ok(successor, lesson, { kind: "turn.retry", turnId });
    await vi.waitFor(() => expect(successor.fake.held.get(retry.turnId)).toMatchObject({
      context: {
        selectedObject: { id: objectId, revision: 1, text: "Original" },
        changes: [{ id: objectId, revision: 2, text: "Edited while replying" }],
      },
    }), tutorReadyWait);
    expect((await successor.snapshot(lesson)).messages).toHaveLength(1);
  });

  it("keeps a full reply with a stable backlink and resolves quoted passages in the same lesson", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    await host.send(lesson, "Explain angular momentum");
    const { messages } = await host.waitSettled(lesson);
    const reply = messages[1]!;
    const otherLesson = await host.createLesson("Other lesson");
    const keep = { kind: "canvas.keep_reply", messageId: reply.id, x: 40, y: 50, commandId: cid() };
    expect((await command(host, otherLesson, keep)).status).toBe(404);
    const kept = await ok(host, lesson, keep);
    expect(kept.object).toMatchObject({ kind: "text", text: REPLY, sourceMessageId: reply.id, author: "learner" });
    expect(await ok(host, lesson, keep)).toEqual(kept);
    expect((await host.snapshot(lesson)).messages).toEqual(messages);
    expect((await command(host, lesson, { ...keep, commandId: cid(), messageId: messages[0]!.id })).status).toBe(404);

    const selection = { kind: "passage", messageId: reply.id, start: 0, end: "Angular momentum".length };
    expect((await command(host, otherLesson, { kind: "message.send", text: "Why?", selection })).status).toBe(404);
    expect((await command(host, lesson, {
      kind: "message.send", text: "Why?", selection: { ...selection, end: 20_000 },
    })).status).toBe(400);
    const asked = await ok(host, lesson, { kind: "message.send", text: "Why?", selection });
    expect((await host.waitSettled(lesson)).messages.find((m) => m.id === asked.messageId)?.selection)
      .toEqual({ ...selection, preview: "Angular momentum" });
  });

  it("reuses a live pinned note on request while preserving exact receipts and independent copies", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    await host.send(lesson, "Explain angular momentum");
    const reply = (await host.waitSettled(lesson)).messages[1]!;
    const pin = { kind: "canvas.keep_reply", messageId: reply.id, x: 40, y: 50 };
    const first = { ...pin, commandId: cid(), reuseExisting: true };
    const opened = { ...first, commandId: cid(), x: 60 };
    const submit = async (body: Record<string, unknown>) => {
      const response = await command(host, lesson, body);
      expect(response.status, response.text).toBe(200);
      return response.json();
    };
    const created = await submit(first);
    const saved = await host.snapshot(lesson);
    const reused = await submit(opened);
    expect(reused).toEqual({ ...created, commandId: opened.commandId, sequence: saved.latestSequence });
    expect(await host.snapshot(lesson)).toEqual(saved);

    const copy = await ok(host, lesson, { ...pin, x: 80 });
    expect(copy.objectId).not.toBe(created.result.objectId);
    expect(copy.object).toMatchObject({ x: 80, sourceMessageId: reply.id });
    await ok(host, lesson, { kind: "object.delete", objectId: created.result.objectId, expectedRevision: 1 });
    expect(await submit(first)).toEqual(created);
    expect(await submit(opened)).toEqual(reused);
    expect((await host.snapshot(lesson)).objects?.map((object) => object.id)).toEqual([copy.objectId]);
  });

  it("keeps the original LaTeX searchable and attaches a math passage to a math answer", async () => {
    const reply = String.raw`The ratio is $\frac{1}{2}$.`;
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ reply }) });
    const lesson = await host.createLesson();
    await host.send(lesson, "What's the ratio?");
    const source = (await host.waitSettled(lesson)).messages[1]!;
    const { objectId } = await ok(host, lesson, { kind: "canvas.keep_reply", messageId: source.id, x: 0, y: 0 });
    const formula = String.raw`$\frac{1}{2}$`;
    const matches = await host.get(`/api/v1/lessons/${lesson}/equations?q=${encodeURIComponent(formula)}`);
    expect(matches.json().matches).toEqual([
      { kind: "message", id: source.id, latex: formula.slice(1, -1), display: false },
      { kind: "canvas", id: objectId, latex: formula.slice(1, -1), display: false },
    ]);

    const start = reply.indexOf(formula);
    const selection = { kind: "passage", messageId: source.id, start, end: start + formula.length };
    await ok(host, lesson, { kind: "message.send", text: "$x$", purpose: "math_answer", selection });
    const snapshot = await host.waitSettled(lesson);
    expectValid(lessonSnapshot, snapshot);
    expect(snapshot.messages[2]).toMatchObject({ purpose: "math_answer", selection: { ...selection, preview: formula } });
    expect(snapshot.objects[0]).toMatchObject({ sourceMessageId: source.id, text: reply });
  });
});

describe("classroom tool receipts", () => {
  it("shares kind, bounds, scope and stale-revision validation with learner edits", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const foreign = await host.createLesson("Other lesson");
    const { objectId: foreignId } = await ok(host, foreign, { kind: "object.create", object: box });
    const { objectId } = await ok(host, lesson, { kind: "object.create", object: box });
    const { tool } = await hold(host, lesson);
    const call = (name: string, args: Record<string, unknown>) => tool({ name, args, actionId: cid() });
    expect(call("create_object", { object: { ...box, kind: "text", text: "$$x$$", anchorId: objectId,
      transcription: { photoRevision: 1, line: 1 } } })).toMatchObject({ ok: false, message: expect.stringContaining("write_transcription") });
    expect(call("write_transcription", { lines: [{ latex: "x" }] })).toMatchObject({ ok: false });
    expect(call("read_photo", {})).toMatchObject({ ok: false });
    expect(call("create_object", { object: { ...box, kind: "executable" } })).toMatchObject({ ok: false, code: "bad_request" });
    expect(call("create_object", { object: { ...box, x: 2_000_000 } })).toMatchObject({ ok: false, code: "bad_request" });
    expect(call("create_object", { object: { ...box, kind: "pen" } })).toMatchObject({ ok: false, code: "bad_request" });
    expect(call("add_label", { objectId: foreignId, expectedRevision: 1, text: "Other" })).toMatchObject({ ok: false, code: "not_found" });
    expect(call("update_object", { objectId, expectedRevision: 2, patch: { x: 10 } }))
      .toMatchObject({ ok: false, code: "stale_revision", current: { revision: 1 } });
    expect(call("move_view", { objectId, expectedRevision: 2 })).toMatchObject({ ok: false, code: "stale_revision" });
    expect(call("highlight", { objectId: foreignId, expectedRevision: 1 })).toMatchObject({ ok: false, code: "not_found" });
    expect(call("read_current_objects", {})).toMatchObject({ ok: true, value: [{ id: objectId }] });
    expect(call("read_current_objects", { lessonId: foreign })).toMatchObject({ ok: false, code: "bad_request" });
    expect((await host.snapshot(lesson)).objects).toHaveLength(1);
  });

  it("uses learner geometry validation for GPS tools and preserves a submitted attempt", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const { turnId, tool } = await hold(host, lesson);
    const call = (name: string, args: Record<string, unknown>) => tool({ name, args, actionId: cid() });
    const ring = { ...box, kind: "ring" };
    const mark = { ...box, kind: "mark", width: 24, height: 24 };
    expect(call("create_object", { object: { ...ring, height: 20 } })).toMatchObject({ ok: false, code: "bad_request" });
    expect(call("create_object", { object: { ...mark, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] } }))
      .toMatchObject({ ok: false, code: "bad_request" });
    for (const [objectId, object] of [["r1", ring], ["r2", { ...ring, x: 50 }], ["p1", mark]] as const) {
      expect(call("create_object", { objectId, object })).toMatchObject({ ok: true, value: { id: objectId, kind: object.kind, revision: 1 } });
    }
    expect(call("update_object", { objectId: "r1", expectedRevision: 1, patch: { width: 80 } }))
      .toMatchObject({ ok: false, code: "bad_request" });
    expect(host.fake.sinks.get(turnId)!.question!({
      questionId: "gps", prompt: "Where do the rings meet?",
      criteria: { kind: "ring_intersection", ringIds: ["r1", "r2"], tolerance: 5 },
    })).toMatchObject({ ok: true });
    for (const objectId of ["r1", "p1"]) {
      expect(call("update_object", { objectId, expectedRevision: 1, patch: { x: 200 } }))
        .toMatchObject({ ok: false, code: "forbidden" });
    }
    expect(call("create_object", { objectId: "extra", object: mark })).toMatchObject({ ok: false, code: "forbidden" });
    host.fake.release(turnId);
    const { attempt } = await ok(host, lesson, { kind: "question.submit", questionId: "gps", questionVersion: 1, markIds: ["p1"] });
    const url = `/api/v1/lessons/${lesson}/attempts/${attempt.id}`;
    const original = (await host.get(url)).json();
    const followup = await hold(host, lesson, { selection: { kind: "object", objectId: "r1", revision: 1 } });
    expect(host.fake.held.get(followup.turnId)).toMatchObject({ context: { exercise: {
      question: { id: "gps", version: 1 }, recentAttempts: [{ id: attempt.id, questionVersion: 1 }],
    } } });
    for (const objectId of ["r1", "p1"]) {
      expect(followup.tool({ name: "add_label", args: { objectId, expectedRevision: 1, text: "Explore" }, actionId: cid() }))
        .toMatchObject({ ok: true, value: { id: objectId, text: "Explore", revision: 2 } });
    }
    expect(followup.tool({ name: "move_view", args: { objectId: "r1", expectedRevision: 1 }, actionId: cid() }))
      .toMatchObject({ ok: false, code: "stale_revision" });
    expect((await host.get(url)).json()).toEqual(original);
    expect(original.objects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "r1", kind: "ring", revision: 1 }),
      expect.objectContaining({ id: "p1", kind: "mark", revision: 1 }),
    ]));
  });

  it("reuses committed edits on redelivery and on learner retry without publishing twice", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const { tool, turnId } = await hold(host, lesson);
    const create = { name: "create_object", actionId: "create", args: { object: box } };
    const made = tool(create);
    expect(made).toMatchObject({ ok: true, value: { revision: 1, author: "tutor" } });
    expect(tool(create)).toEqual(made);
    expect(tool({ ...create, args: { object: { ...box, text: "different" } } })).toMatchObject({ code: "command_id_reused" });
    if (!made.ok) throw new Error(made.message);
    const objectId = (made.value as { id: string }).id;
    const second = tool({ ...create, actionId: "another-create" });
    expect(second.ok).toBe(true);
    expect(second).not.toEqual(made);
    const focus = { name: "move_view", actionId: "focus", args: { objectId, expectedRevision: 1 } };
    expect(tool(focus)).toMatchObject({ ok: true });
    expect(tool(focus)).toMatchObject({ ok: true });
    const events = host.host.store.eventsAfter(lesson, 0).filter((e) => e.type === "canvas.focus");
    expect(events).toHaveLength(1);
    expectValid(lessonEvent, events[0]);
    expect(Number(host.host.db.get("SELECT count(*) AS n FROM command_receipts WHERE kind GLOB 'tool.*'")?.n)).toBe(3);
    await ok(host, lesson, { kind: "turn.cancel", turnId });
    expect(tool(focus)).toMatchObject({ code: "turn_ended" });
    const retry = await ok(host, lesson, { kind: "turn.retry", turnId });
    await vi.waitFor(() => expect(host.fake.sinks.has(retry.turnId)).toBe(true));
    expect(host.fake.sinks.get(retry.turnId)!.tool!({ ...create, actionId: "new-transport-id" })).toEqual(made);
    const retryTool = host.fake.sinks.get(retry.turnId)!.tool!;
    expect(retryTool({ ...create, actionId: "another-retried-create" })).toEqual(second);
    expect(retryTool({ ...focus, actionId: "retried-focus" })).toMatchObject({ ok: true });
    expect(host.host.store.eventsAfter(lesson, 0).filter((e) => e.type === "canvas.focus")).toHaveLength(1);
    expect((await host.snapshot(lesson)).objects).toHaveLength(2);
  });

  it("strips UI preview with selectionReference so object-scoped message.send commits", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const { object } = (await ok(host, lesson, { kind: "object.create", object: box })) as { object: CanvasObject };
    const attachment: SelectionAttachment = {
      kind: "object",
      objectId: object.id,
      revision: object.revision,
      preview: objectPreview(object),
    };

    const rejected = await command(host, lesson, { kind: "message.send", text: "Explain this box", selection: attachment });
    expect(rejected.status).toBe(400);

    const ref = selectionReference(attachment);
    expect(ref).toEqual({ kind: "object", objectId: object.id, revision: object.revision });
    const accepted = await ok(host, lesson, { kind: "message.send", text: "Explain this box", selection: ref });
    expect(accepted.messageId).toBeTruthy();

    const snap = await host.snapshot(lesson);
    expectValid(lessonSnapshot, snap);
    const learnerMsg = snap.messages.find((m) => m.id === accepted.messageId);
    expect(learnerMsg?.selection).toEqual(attachment);
  });
});
