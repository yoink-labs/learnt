/** S08: text/arrow/pen objects, attached labels, gestures as history steps, undo as new revisions, tutor authorship. */
import { describe, expect, it } from "vitest";
import type { CanvasHistory, CanvasObject, ObjectRevision, ServerFrame, TutorUndoPreview } from "@learnt/protocol";
import { join } from "node:path";
import { Database, MIGRATIONS } from "../src/db.ts";
import { canvasHistory, commandReceipt, lessonEvent } from "../src/protocol.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

const ring = { kind: "ellipse", x: 0, y: 0, width: 200, height: 200, text: "Satellite A" } as const;

function cmd(host: Running, lessonId: string, body: Record<string, unknown>) {
  return host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), ...body });
}

async function ok(host: Running, lessonId: string, body: Record<string, unknown>) {
  const r = await cmd(host, lessonId, body);
  expect(r.status, r.text).toBe(200);
  expectValid(commandReceipt, r.json());
  return r.json();
}

async function create(host: Running, lessonId: string, object: Record<string, unknown>, extra: Record<string, unknown> = {}): Promise<CanvasObject> {
  return (await ok(host, lessonId, { kind: "object.create", object, ...extra })).result.object;
}

async function history(host: Running, lessonId: string): Promise<CanvasHistory> {
  const r = await host.get(`/api/v1/lessons/${lessonId}/history`);
  expect(r.status, r.text).toBe(200);
  expectValid(canvasHistory, r.json());
  return r.json();
}

async function at(host: Running, lessonId: string, sequence: number): Promise<CanvasObject[]> {
  const r = await host.get(`/api/v1/lessons/${lessonId}/canvas?atSequence=${sequence}`);
  expect(r.status, r.text).toBe(200);
  return r.json().objects;
}

async function revisions(host: Running, lessonId: string, objectId: string): Promise<ObjectRevision[]> {
  return (await host.get(`/api/v1/lessons/${lessonId}/objects/${objectId}/revisions`)).json().revisions;
}

describe("annotation objects", () => {
  it("a label attached to an object follows it; a free note stays put", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const a = await create(host, lesson, ring, { objectId: "ring-a" });
    const label = await create(host, lesson, { kind: "text", anchorId: "ring-a", x: 150, y: -40, width: 200, height: 40, text: "r₁ = 20,180 km" });
    const note = await create(host, lesson, { kind: "text", x: 400, y: 300, width: 200, height: 56, text: "free note" });
    expect(label).toMatchObject({ anchorId: "ring-a", x: 150, y: -40, createdBy: "learner" });
    expect(note.anchorId).toBeUndefined();
    expect(a).not.toHaveProperty("points");

    // Move the ring: one revision on the ring, none on the label (its offset is relative).
    const moved = await ok(host, lesson, { kind: "object.update", objectId: "ring-a", expectedRevision: 1, patch: { x: 300, y: 80 }, gestureId: "g_drag" });
    expect(moved.result.revision).toBe(2);
    expect((await revisions(host, lesson, label.id)).length).toBe(1);
    const now = (await host.snapshot(lesson)).objects;
    expect(now.find((o) => o.id === label.id)).toMatchObject({ anchorId: "ring-a", x: 150, y: -40, revision: 1 });
    expect(now.find((o) => o.id === note.id)).toMatchObject({ x: 400, y: 300 });

    // Detach: the client sends the absolute position with anchorId null.
    const detached = await ok(host, lesson, { kind: "object.update", objectId: label.id, expectedRevision: 1, patch: { anchorId: null, x: 450, y: 40 } });
    expect(detached.result.object).toMatchObject({ x: 450, y: 40 });
    expect(detached.result.object).not.toHaveProperty("anchorId");
  });

  it("arrows join points or objects; pen strokes keep relative points", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    await create(host, lesson, ring, { objectId: "ring-a" });
    await create(host, lesson, { ...ring, x: 400 }, { objectId: "ring-b" });
    const arrow = await create(host, lesson, {
      kind: "arrow", x: 100, y: 100, width: 400, height: 1, points: [{ x: 0, y: 0 }, { x: 400, y: 0 }], fromId: "ring-a", toId: "ring-b",
    });
    expect(arrow).toMatchObject({ kind: "arrow", fromId: "ring-a", toId: "ring-b", points: [{ x: 0, y: 0 }, { x: 400, y: 0 }] });
    const stroke = await create(host, lesson, { kind: "pen", x: 10, y: 10, width: 30, height: 12, points: [{ x: 0, y: 0 }, { x: 12, y: 12 }, { x: 30, y: 4 }] }, { gestureId: "g_stroke" });
    expect(stroke.points).toHaveLength(3);
    const moved = await ok(host, lesson, { kind: "object.update", objectId: stroke.id, expectedRevision: 1, patch: { x: 50, y: 60 } });
    expect(moved.result.object).toMatchObject({ x: 50, y: 60, points: stroke.points });
  });

  it("rejects shapes and references that don't fit the kind", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    await create(host, lesson, ring, { objectId: "ring-a" });
    const label = await create(host, lesson, { kind: "text", anchorId: "ring-a", x: 0, y: -40, width: 100, height: 30, text: "A" }, { objectId: "label-a" });
    const bad = async (object: Record<string, unknown>, status = 400) => {
      const r = await cmd(host, lesson, { kind: "object.create", object });
      expect(r.status, r.text).toBe(status);
      return r.json().error.message as string;
    };
    expect(await bad({ kind: "arrow", x: 0, y: 0, width: 1, height: 1, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }] })).toMatch(/exactly 2/);
    expect(await bad({ kind: "pen", x: 0, y: 0, width: 1, height: 1 })).toMatch(/required/);
    expect(await bad({ kind: "rect", x: 0, y: 0, width: 1, height: 1, anchorId: "ring-a" })).toMatch(/only text/);
    expect(await bad({ kind: "text", x: 0, y: 0, width: 1, height: 1, anchorId: label.id })).toMatch(/another label/);
    expect(await bad({ kind: "text", x: 0, y: 0, width: 1, height: 1, anchorId: "nope" }, 404)).toMatch(/not found/);
    // The ring has a label, so it can't become a label itself; nor can anything refer to itself.
    const r = await cmd(host, lesson, { kind: "object.update", objectId: label.id, expectedRevision: 1, patch: { anchorId: label.id } });
    expect(r.status).toBe(400);
  });
});

describe("gestures and undo", () => {
  it("groups one gesture into one history step and undoes it with new revisions", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const a = await create(host, lesson, ring, { objectId: "ring-a", gestureId: "g_create" });
    const ws = await host.connect();
    await ws.subscribe(lesson, (await host.snapshot(lesson)).latestSequence);
    // One drag sent as two commands with the same gesture (e.g. a long drag with an intermediate save).
    await ok(host, lesson, { kind: "object.update", objectId: a.id, expectedRevision: 1, patch: { x: 50 }, gestureId: "g_drag" });
    await ok(host, lesson, { kind: "object.update", objectId: a.id, expectedRevision: 2, patch: { x: 120, y: 30 }, gestureId: "g_drag" });
    await ok(host, lesson, { kind: "object.label", objectId: a.id, expectedRevision: 3, text: "Sat A" }); // its own step

    let h = await history(host, lesson);
    expect(h.steps.map((st) => [st.gestureId, st.action, st.summary])).toEqual([
      ["g_create", "edit", "Added a circle “Satellite A”"],
      ["g_drag", "edit", "Moved circle"],
      [expect.stringMatching(/^cmd:/), "edit", "Edited circle “Sat A”"],
    ]);
    expect(h.undo?.summary).toBe("Edited circle “Sat A”");
    expect(h.redo).toBeNull();

    // Undo the label edit, then the whole drag in one command.
    const undoLabel = await ok(host, lesson, { kind: "canvas.undo", expectedGestureId: h.undo!.gestureId });
    expect(undoLabel.result.objects[0]).toMatchObject({ text: "Satellite A", x: 120, revision: 5 });
    h = await history(host, lesson);
    expect(h.undo?.gestureId).toBe("g_drag");
    const undoDrag = await ok(host, lesson, { kind: "canvas.undo", expectedGestureId: "g_drag" });
    expect(undoDrag.result).toMatchObject({ action: "undo", gestureId: "g_drag" });
    expect(undoDrag.result.objects[0]).toMatchObject({ x: 0, y: 0, text: "Satellite A", revision: 6 });

    // History is append-only: every revision is still there, plus the undo revisions.
    const revs = await revisions(host, lesson, a.id);
    expect(revs.map((r) => [r.revision, r.op, r.historyAction ?? null, r.targetGestureId ?? null])).toEqual([
      [1, "create", null, null],
      [2, "update", null, null],
      [3, "update", null, null],
      [4, "update", null, null],
      [5, "update", "undo", expect.stringMatching(/^cmd:/)],
      [6, "update", "undo", "g_drag"],
    ]);
    // Undo events carry the undo command ID and history metadata.
    const frames: ServerFrame[] = [];
    while (frames.length < 5) frames.push(await ws.next());
    const undoEvents = frames.flatMap((f) => (f.kind === "event" && f.event.commandId === undoDrag.commandId ? [f.event] : []));
    expect(undoEvents).toHaveLength(1);
    expectValid(lessonEvent, undoEvents[0]);
    expect(undoEvents[0]!.type === "object.updated" && undoEvents[0]!.result.revision).toMatchObject({ historyAction: "undo", targetGestureId: "g_drag" });
    await ws.close();

    // Redo reapplies the drag; Undo of the create deletes the object (a new revision); Redo restores it.
    h = await history(host, lesson);
    expect(h.redo?.gestureId).toBe("g_drag");
    expect(h.steps.at(-1)!.summary).toBe("Undid: moved circle");
    const redo = await ok(host, lesson, { kind: "canvas.redo", expectedGestureId: "g_drag" });
    expect(redo.result.objects[0]).toMatchObject({ x: 120, y: 30, revision: 7 });
    expect((await history(host, lesson)).redo?.summary).toBe("Edited circle “Sat A”");
    await ok(host, lesson, { kind: "canvas.undo" }); // drag
    const undoCreate = await ok(host, lesson, { kind: "canvas.undo" }); // create
    expect(undoCreate.result.objects[0]).toMatchObject({ deleted: true, revision: 9 });
    expect((await host.snapshot(lesson)).objects).toEqual([]);
    const none = await cmd(host, lesson, { kind: "canvas.undo" });
    expect(none.status).toBe(409);
    expect(none.json().error.code).toBe("nothing_to_undo");
    const restored = await ok(host, lesson, { kind: "canvas.redo" });
    expect(restored.result.objects[0]).toMatchObject({ deleted: false, x: 0, revision: 10 });
    expect((await revisions(host, lesson, a.id)).map((r) => r.op).slice(-2)).toEqual(["delete", "restore"]);
  });

  it("keeps an explicit gesture separate from a command-derived step", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const a = await create(host, lesson, ring, { commandId: "first" });
    const b = await create(host, lesson, ring, { gestureId: "cmd:first" });
    expect((await history(host, lesson)).steps.map((s) => s.objectIds)).toEqual([[a.id], [b.id]]);
    expect((await ok(host, lesson, { kind: "canvas.undo" })).result.objects.map((o: CanvasObject) => o.id)).toEqual([b.id]);
    expect(() => host.host.canvas.applyHistory(lesson, { kind: "object.create", commandId: cid(), object: ring } as never, { author: "learner" }))
      .toThrow(/expected a history command/);
  });

  it("undoes and redoes all objects together, including retries and a competing tutor revision", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson();
    const a = await create(host, lesson, ring, { gestureId: "group" });
    const b = await create(host, lesson, ring, { gestureId: "group" });
    const before = await host.snapshot(lesson);
    const undo = await ok(host, lesson, { kind: "canvas.undo" });
    expect(undo.result.objects.map((o: CanvasObject) => [o.id, o.deleted])).toEqual([[a.id, true], [b.id, true]]);
    expect(await at(host, lesson, before.latestSequence)).toEqual(before.objects);
    expect(await at(host, lesson, undo.sequence)).toEqual([]);
    const redoCmd = { commandId: cid(), kind: "canvas.redo" };
    const redo = await ok(host, lesson, redoCmd);
    expect(await ok(host, lesson, redoCmd)).toEqual(redo);
    expect(await at(host, lesson, redo.sequence)).toEqual((await host.snapshot(lesson)).objects);

    const turnId = (await host.send(lesson, "update")).json().result.turnId;
    await waitFor(() => tutor.sinks.has(turnId));
    const sink = tutor.sinks.get(turnId)!;
    // A tutor writes the same visible value to the second object.
    expect(sink.canvas!({ kind: "object.label", objectId: b.id, expectedRevision: 3, text: ring.text })).toMatchObject({ ok: true });
    const latest = await host.snapshot(lesson);
    expect((await cmd(host, lesson, { kind: "canvas.undo" })).json().error.code).toBe("history_conflict");
    expect(await host.snapshot(lesson)).toEqual(latest);
    expect((await revisions(host, lesson, a.id))).toHaveLength(3);
    tutor.release(turnId);
  });

  it("a new gesture clears redo; a retried undo returns its receipt; a stale step or changed object is refused", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const a = await create(host, lesson, ring, { gestureId: "g1" });
    await ok(host, lesson, { kind: "object.update", objectId: a.id, expectedRevision: 1, patch: { x: 10 }, gestureId: "g2" });
    const commandId = cid();
    const first = await host.post(`/api/v1/lessons/${lesson}/commands`, { commandId, kind: "canvas.undo" });
    const again = await host.post(`/api/v1/lessons/${lesson}/commands`, { commandId, kind: "canvas.undo" });
    expect(again.json()).toEqual(first.json());
    expect((await revisions(host, lesson, a.id)).length).toBe(3);

    const stale = await cmd(host, lesson, { kind: "canvas.undo", expectedGestureId: "g2" });
    expect(stale.status).toBe(409);
    expect(stale.json().error.code).toBe("history_moved");

    await ok(host, lesson, { kind: "object.update", objectId: a.id, expectedRevision: 3, patch: { y: 99 }, gestureId: "g3" });
    const h = await history(host, lesson);
    expect(h.redo).toBeNull();
    expect(h.undo?.gestureId).toBe("g3");

    // Another writer (the tutor) changes the object after g3: undoing g3 would discard that, so nothing is written.
    const fake = new FakeAdapter({ auto: false });
    const tutorHost = await startHost(tempDir(), { tutor: fake });
    const l2 = await tutorHost.createLesson();
    const obj = await create(tutorHost, l2, ring, { gestureId: "mine" });
    const turnId = (await tutorHost.send(l2, "label it")).json().result.turnId;
    await waitFor(() => fake.sinks.has(turnId));
    expect(fake.sinks.get(turnId)!.canvas!({ kind: "object.label", objectId: obj.id, expectedRevision: 1, text: "Tutor's name" })).toMatchObject({ ok: true });
    const conflict = await cmd(tutorHost, l2, { kind: "canvas.undo" });
    expect(conflict.status).toBe(409);
    expect(conflict.json().error).toMatchObject({ code: "history_conflict", current: { text: "Tutor's name", author: "tutor" } });
    expect((await revisions(tutorHost, l2, obj.id)).length).toBe(2);
    fake.release(turnId);
  });

  it("reviews the entire conflicting learner gesture and reverses only its changes at the reviewed revisions", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson();
    const a = await create(host, lesson, ring);
    const b = await create(host, lesson, ring);
    const gestureId = "label-and-move";
    await ok(host, lesson, { kind: "object.label", objectId: a.id, expectedRevision: 1, text: "Learner estimate", gestureId });
    await ok(host, lesson, { kind: "object.update", objectId: b.id, expectedRevision: 1, patch: { y: 40 }, gestureId });

    const tutorEdit = async (expectedRevision: number, text: string) => {
      const turnId = (await host.send(lesson, "Revise the label")).json().result.turnId;
      await waitFor(() => tutor.sinks.has(turnId));
      expect(tutor.sinks.get(turnId)!.canvas!({
        kind: "object.update", objectId: a.id, expectedRevision, patch: { text, x: 90 },
      })).toMatchObject({ ok: true });
      tutor.release(turnId);
      await host.waitSettled(lesson);
    };
    const review = async () => {
      const before = await host.snapshot(lesson);
      const response = await cmd(host, lesson, { kind: "canvas.undo", expectedGestureId: gestureId });
      expect(response.status).toBe(409);
      expect(response.json().error.code).toBe("history_conflict");
      expect(await host.snapshot(lesson)).toEqual(before);
      return response.json().error.undoPreview;
    };

    await tutorEdit(2, "Tutor estimate");
    const first = await review();
    expect(first).toMatchObject({ gestureId, changes: expect.arrayContaining([
      { current: expect.objectContaining({ id: a.id, text: "Tutor estimate", x: 90 }),
        proposed: expect.objectContaining({ id: a.id, text: ring.text, x: 90 }), overlaps: ["text"] },
      { current: expect.objectContaining({ id: b.id, y: 40 }),
        proposed: expect.objectContaining({ id: b.id, y: 0 }), overlaps: [] },
    ]) });

    await tutorEdit(3, "Revised tutor estimate");
    const live = await host.snapshot(lesson);
    const confirm = { kind: "canvas.confirm_undo", gestureId };
    const stale = await cmd(host, lesson, { ...confirm, previewToken: first.previewToken });
    expect(stale.json().error.code).toBe("history_moved");
    expect(await host.snapshot(lesson)).toEqual(live);

    const fresh = await review();
    const command = { ...confirm, previewToken: fresh.previewToken, commandId: cid() };
    const receipt = await ok(host, lesson, command);
    expect(await ok(host, lesson, command)).toEqual(receipt);
    expect(receipt.result.objects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: a.id, text: ring.text, x: 90, revision: 5 }),
      expect.objectContaining({ id: b.id, y: 0, revision: 3 }),
    ]));
    expect((await history(host, lesson)).redo?.gestureId).toBe(gestureId);
    const redo = await ok(host, lesson, { kind: "canvas.redo", expectedGestureId: gestureId });
    expect(redo.result.objects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: a.id, text: "Revised tutor estimate", x: 90, revision: 6 }),
      expect.objectContaining({ id: b.id, y: 40, revision: 4 }),
    ]));
  });
});

describe("tutor edits", () => {
  it("previews and reverses a selected tutor step only at the reviewed revisions", async () => {
    const fake = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor: fake });
    const lesson = await host.createLesson();
    const a = await create(host, lesson, ring, { objectId: "ring-a" });
    const b = await create(host, lesson, ring, { objectId: "ring-b" });
    const label = await create(host, lesson, { ...ring, kind: "text", anchorId: a.id, text: "Learner label offset" });
    const turnId = (await host.send(lesson, "Adjust both rings")).json().result.turnId;
    await waitFor(() => fake.sinks.has(turnId));
    const sink = fake.sinks.get(turnId)!;
    expect(sink.canvas!({ kind: "object.update", objectId: a.id, expectedRevision: 1, patch: { x: 30, text: "Tutor label" } })).toMatchObject({ ok: true });
    expect(sink.canvas!({ kind: "object.update", objectId: b.id, expectedRevision: 1, patch: { x: 45, width: 220 } })).toMatchObject({ ok: true });
    expect(sink.canvas!({ kind: "object.update", objectId: b.id, expectedRevision: 2, patch: { width: 200 } })).toMatchObject({ ok: true });
    const gestureId = `turn:${turnId}`;
    const route = `/api/v1/lessons/${lesson}/history/tutor-undo?gestureId=`;
    expect((await host.get(route + encodeURIComponent(gestureId))).status).toBe(409);
    fake.release(turnId);
    await host.waitSettled(lesson);

    await ok(host, lesson, { kind: "object.update", objectId: a.id, expectedRevision: 2, patch: { y: 100, text: "Learner label" } });
    const preview = async (): Promise<TutorUndoPreview> => {
      const response = await host.get(route + encodeURIComponent(gestureId));
      expect(response.status, response.text).toBe(200);
      return response.json();
    };
    const planned = await preview();
    expect(planned.changes).toMatchObject([
      { current: { id: a.id, x: 30, y: 100, text: "Learner label", revision: 3 },
        proposed: { x: 0, y: 100, text: a.text }, overlaps: ["text"] },
      { current: { id: b.id, x: 45, revision: 3 }, proposed: { x: 0 }, overlaps: [] },
    ]);
    expect(planned.affectedAttachments).toEqual([{ objectId: label.id, text: label.text, effect: "label_moved" }]);
    await ok(host, lesson, { kind: "object.label", objectId: label.id, expectedRevision: 1, text: "Updated offset label" });
    const confirm = { kind: "canvas.undo_tutor", gestureId, previewToken: planned.previewToken };
    const rejected = await cmd(host, lesson, confirm);
    expect([rejected.status, rejected.json().error.code]).toEqual([409, "history_moved"]);
    expect((await revisions(host, lesson, a.id))).toHaveLength(3);
    expect((await revisions(host, lesson, b.id))).toHaveLength(3);

    await ok(host, lesson, { kind: "object.update", objectId: b.id, expectedRevision: 3, patch: { y: 70, width: 240 } });
    const updated = await preview();
    expect(updated.changes[1]?.overlaps).toEqual([]);
    const unrelated = await create(host, lesson, { ...ring, text: "Unrelated sketch" }, { gestureId: "g_unrelated" });
    const undo = { ...confirm, previewToken: updated.previewToken, commandId: cid() };
    const receipt = await ok(host, lesson, undo);
    expect(receipt.result.objects).toMatchObject([
      { id: a.id, revision: 4, x: 0, y: 100, text: a.text, author: "learner" },
      { id: b.id, revision: 5, x: 0, y: 70, width: 240, author: "learner" },
    ]);
    expect(await ok(host, lesson, undo)).toEqual(receipt);
    expect((await cmd(host, lesson, { ...undo, commandId: cid() })).status).toBe(409);
    const h = await history(host, lesson);
    expect(h.steps.at(-1)).toMatchObject({ author: "learner", action: "undo", targetGestureId: gestureId });
    expect(h.undo?.gestureId).toBe("g_unrelated");
    expect(h.redo).toBeNull();
    expect((await host.get(route + "g_unrelated")).status).toBe(404);
    expect((await host.snapshot(lesson)).objects.find((o) => o.id === unrelated.id)).toEqual(unrelated);
  });

  it("warns about later edits that would be hidden by undoing a tutor restore", async () => {
    const fake = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor: fake });
    const lesson = await host.createLesson();
    const object = await create(host, lesson, ring);
    await ok(host, lesson, { kind: "object.delete", objectId: object.id, expectedRevision: 1 });
    const turnId = (await host.send(lesson, "Bring back the ring")).json().result.turnId;
    await waitFor(() => fake.sinks.has(turnId));
    expect(fake.sinks.get(turnId)!.canvas!({ kind: "object.restore", objectId: object.id, expectedRevision: 2 })).toMatchObject({ ok: true });
    fake.release(turnId);
    await host.waitSettled(lesson);
    await ok(host, lesson, { kind: "object.label", objectId: object.id, expectedRevision: 3, text: "My label" });

    const gestureId = `turn:${turnId}`;
    const preview = await host.get(`/api/v1/lessons/${lesson}/history/tutor-undo?gestureId=${encodeURIComponent(gestureId)}`);
    expect(preview.status, preview.text).toBe(200);
    expect(preview.json().changes).toMatchObject([
      { current: { deleted: false, text: "My label" }, proposed: { deleted: true, text: "My label" }, overlaps: ["text"] },
    ]);
    const attached = await create(host, lesson, { ...ring, kind: "text", anchorId: object.id, text: "Learner annotation" });
    const undo = { kind: "canvas.undo_tutor", gestureId, previewToken: preview.json().previewToken };
    expect((await cmd(host, lesson, undo)).status).toBe(409);
    const updated = (await host.get(`/api/v1/lessons/${lesson}/history/tutor-undo?gestureId=${encodeURIComponent(gestureId)}`)).json();
    expect(updated.affectedAttachments).toEqual([{ objectId: attached.id, text: attached.text, effect: "label_hidden" }]);
    await ok(host, lesson, { ...undo, previewToken: updated.previewToken });
    expect((await host.snapshot(lesson)).objects).toEqual([attached]);
  });

  it("rechecks attachments that reappear or reconnect when undo restores their anchor", async () => {
    const fake = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor: fake });
    const lesson = await host.createLesson();
    const anchor = await create(host, lesson, ring);
    const label = await create(host, lesson, { ...ring, kind: "text", anchorId: anchor.id, text: "Learner label" });
    const arrow = await create(host, lesson, {
      kind: "arrow", x: 400, y: 400, width: 100, height: 100,
      points: [{ x: 0, y: 0 }, { x: 100, y: 100 }], toId: anchor.id,
    });
    const turnId = (await host.send(lesson, "Remove the ring")).json().result.turnId;
    await waitFor(() => fake.sinks.has(turnId));
    expect(fake.sinks.get(turnId)!.canvas!({ kind: "object.delete", objectId: anchor.id, expectedRevision: 1 })).toMatchObject({ ok: true });
    fake.release(turnId);
    await host.waitSettled(lesson);

    const gestureId = `turn:${turnId}`;
    const route = `/api/v1/lessons/${lesson}/history/tutor-undo?gestureId=${encodeURIComponent(gestureId)}`;
    const preview = (await host.get(route)).json() as TutorUndoPreview;
    expect(preview.affectedAttachments).toEqual(expect.arrayContaining([
      { objectId: label.id, text: label.text, effect: "label_shown" },
      { objectId: arrow.id, text: arrow.text, effect: "arrow_changed" },
    ]));
    // Deleting a hidden label is still an edit to the proposed outcome.
    await ok(host, lesson, { kind: "object.delete", objectId: label.id, expectedRevision: 1 });
    const undo = { kind: "canvas.undo_tutor", gestureId, previewToken: preview.previewToken };
    expect((await cmd(host, lesson, undo)).status).toBe(409);
    const updated = (await host.get(route)).json() as TutorUndoPreview;
    expect(updated.affectedAttachments).toEqual([{ objectId: arrow.id, text: arrow.text, effect: "arrow_changed" }]);
    expect((await ok(host, lesson, { ...undo, previewToken: updated.previewToken })).result.objects)
      .toMatchObject([{ id: anchor.id, deleted: false, revision: 3 }]);
  });

  it("go through the same handlers with the author taken from the turn, as one history step", async () => {
    const fake = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor: fake });
    const lesson = await host.createLesson();
    const ws = await host.connect();
    await ws.subscribe(lesson, 1);
    const turnId = (await host.send(lesson, "Draw the rings")).json().result.turnId;
    await waitFor(() => fake.sinks.has(turnId));
    const sink = fake.sinks.get(turnId)!;
    const made = sink.canvas!({ kind: "object.create", objectId: "t-ring", object: ring });
    expect(made).toMatchObject({ ok: true, object: { author: "tutor", createdBy: "tutor", revision: 1 } });
    expect(sink.canvas!({ kind: "object.create", object: { kind: "text", anchorId: "t-ring", x: 0, y: -40, width: 160, height: 30, text: "r₁" } })).toMatchObject({ ok: true });
    // Same validation as learner commands, and non-object commands are rejected.
    expect(sink.canvas!({ kind: "object.create", object: { kind: "arrow", x: 0, y: 0, width: 1, height: 1 } })).toMatchObject({ ok: false, code: "bad_request" });
    expect(sink.canvas!({ kind: "canvas.undo" } as never)).toMatchObject({ ok: false, code: "bad_request" });

    const revs = await revisions(host, lesson, "t-ring");
    expect(revs[0]).toMatchObject({ author: "tutor", turnId, gestureId: null });
    let h = await history(host, lesson);
    expect(h.steps).toHaveLength(1);
    expect(h.steps[0]).toMatchObject({ gestureId: `turn:${turnId}`, author: "tutor", turnId, summary: "Tutor added 2 objects" });
    // The learner's Undo only covers the learner's own gestures.
    expect(h.undo).toBeNull();

    // Events reach subscribers with tutor provenance.
    let created: ServerFrame | undefined;
    for (let i = 0; i < 6 && !created; i++) {
      const f = await ws.next();
      if (f.kind === "event" && f.event.type === "object.created") created = f;
    }
    expect(created?.kind === "event" && created.event.type === "object.created" && created.event.result.revision).toMatchObject({ author: "tutor", turnId });

    // A learner move keeps who made it (the tutor treatment) and records the learner as the latest author.
    const moved = await ok(host, lesson, { kind: "object.update", objectId: "t-ring", expectedRevision: 1, patch: { x: 80 }, gestureId: "g_move" });
    expect(moved.result.object).toMatchObject({ author: "learner", createdBy: "tutor" });
    h = await history(host, lesson);
    expect(h.undo?.gestureId).toBe("g_move");

    // Once the turn ends its sink can't edit.
    fake.release(turnId);
    await host.waitSettled(lesson);
    expect(sink.canvas!({ kind: "object.create", object: ring })).toMatchObject({ ok: false, code: "turn_ended" });
    await ws.close();
  });

  it("the demo tutor draws one labelled object on the first answer", async () => {
    process.env.LEARNT_DEMO_DELAY_MS = "0";
    const host = await startHost(tempDir(), { tutor: null, adapter: "demo" });
    const lesson = await host.createLesson("Compass");
    // (A GPS question starts the GPS rings lesson instead: see questions.test.ts.)
    await host.send(lesson, "How does a compass find north?");
    const snap = await host.waitSettled(lesson);
    expect(snap.objects.map((o) => [o.kind, o.createdBy, o.anchorId ?? null, o.text]).sort()).toEqual([
      ["ellipse", "tutor", null, "Satellite A"],
      ["text", "tutor", `demo-ring-${lesson}`, "r = signal time × c"],
    ]);
    await host.send(lesson, "And then?");
    expect((await host.waitSettled(lesson)).objects).toHaveLength(2);
  });
});

describe("history at a sequence", () => {
  it("resolves each step's canvas, including attached labels and deleted objects", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    await create(host, lesson, ring, { objectId: "ring-a", gestureId: "s1" });
    await create(host, lesson, { kind: "text", anchorId: "ring-a", x: 10, y: -40, width: 100, height: 30, text: "A" }, { objectId: "lab", gestureId: "s2" });
    await ok(host, lesson, { kind: "object.update", objectId: "ring-a", expectedRevision: 1, patch: { x: 500 }, gestureId: "s3" });
    await ok(host, lesson, { kind: "object.delete", objectId: "lab", expectedRevision: 1, gestureId: "s4" });
    const h = await history(host, lesson);
    expect(h.steps.map((st) => st.gestureId)).toEqual(["s1", "s2", "s3", "s4"]);
    const [s1, s2, s3, s4] = h.steps.map((st) => st.sequence) as [number, number, number, number];
    expect((await at(host, lesson, s1)).map((o) => o.id)).toEqual(["ring-a"]);
    expect((await at(host, lesson, s2)).map((o) => [o.id, o.x]).sort()).toEqual([["lab", 10], ["ring-a", 0]]);
    expect((await at(host, lesson, s3)).map((o) => [o.id, o.x, o.revision]).sort()).toEqual([["lab", 10, 1], ["ring-a", 500, 2]]);
    expect((await at(host, lesson, s4)).map((o) => o.id)).toEqual(["ring-a"]);
    expect(await at(host, lesson, 1)).toEqual([]);
    expect(h.latestSequence).toBe(s4);
  });
});

describe("migration 0006", () => {
  it("keeps S07 objects and revisions, backfills created_by and history keys, and still guards history", () => {
    const db = new Database(join(tempDir(), "old.sqlite3"));
    try {
      db.migrate(MIGRATIONS.slice(0, 5));
      db.write(() => {
        db.run("INSERT INTO lessons (id, title, created_at, updated_at, last_sequence) VALUES ('l', 'L', 'a', 'a', 3)");
        db.run(`INSERT INTO canvas_objects (id, lesson_id, kind, state_json, revision, deleted, author, created_at, updated_at)
                VALUES ('o', 'l', 'rect', '{"x":1,"y":2,"width":3,"height":4,"text":"t"}', 2, 0, 'learner', 'a', 'b')`);
        const rev = `INSERT INTO object_revisions (object_id, revision, lesson_id, parent_revision, op, author, turn_id, gesture_id, command_id, sequence, payload_json, state_json, created_at)
                     VALUES ('o', ?, 'l', ?, ?, 'learner', NULL, ?, ?, ?, '{}', '{"x":1,"y":2,"width":3,"height":4,"text":"t","kind":"rect","deleted":false}', 'a')`;
        db.run(rev, 1, null, "create", null, "c1", 2);
        db.run(rev, 2, 1, "update", "g", "c2", 3);
      });
      db.run("INSERT INTO reading_state (client_id, lesson_id, draft, anchor_json, updated_at) VALUES ('web','l','unsent','{}','b')");
      db.run("INSERT INTO view_states VALUES ('web','l',3,4,2,'o',0.4,'b')");
      db.run(`INSERT INTO events VALUES ('l',2,'object.created','c1','{"object":{"id":"o","revision":1}}','a')`);
      db.run(`INSERT INTO command_receipts VALUES ('c1','l','object.create','digest','{"result":{"object":{"id":"o","revision":1}}}','a')`);
      const savedReading = db.all("SELECT * FROM reading_state");
      const savedViews = db.all("SELECT * FROM view_states");
      const oldColumns = db.all("PRAGMA table_info(object_revisions)").map((c) => c.name).join(",");
      const revisions = () => db.all(`SELECT ${oldColumns} FROM object_revisions ORDER BY revision`);
      const savedRevisions = revisions();
      expect(db.migrate(MIGRATIONS.slice(0, 6))).toEqual(["0006_annotations.sql"]);
      expect(db.migrate(MIGRATIONS.slice(0, 6))).toEqual([]);
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
      expect(revisions()).toEqual(savedRevisions);
      expect(db.all("SELECT * FROM reading_state")).toEqual(savedReading);
      expect(db.all("SELECT * FROM view_states")).toEqual(savedViews);
      expect(JSON.parse(String(db.get("SELECT result_json FROM events")?.result_json))).toEqual({object: {id: "o", revision: 1, createdBy: "learner"}});
      expect(JSON.parse(String(db.get("SELECT receipt_json FROM command_receipts")?.receipt_json))).toEqual({result: {object: {id: "o", revision: 1, createdBy: "learner"}}});
      expect(db.get("SELECT created_by FROM canvas_objects WHERE id = 'o'")?.created_by).toBe("learner");
      expect(db.all("SELECT gesture_key FROM object_revisions ORDER BY revision").map((r) => r.gesture_key)).toEqual(["cmd:c1", "g"]);
      expect(() => db.write(() => db.run("UPDATE object_revisions SET op = 'delete'"))).toThrow(/append-only/);
      expect(() => db.write(() => db.run("DELETE FROM object_revisions"))).toThrow(/append-only/);
      expect(() => db.write(() => db.run("INSERT INTO canvas_objects (id, lesson_id, kind, state_json, revision, author, created_by, created_at, updated_at) VALUES ('p', 'l', 'pen', '{}', 1, 'learner', 'learner', 'a', 'a')"))).not.toThrow();
      // The revisions' foreign key follows the rebuilt objects table.
      expect(db.all("PRAGMA foreign_key_list(object_revisions)").map((r) => r.table).sort()).toEqual(["canvas_objects", "lessons", "turns"]);
    } finally {
      db.close();
    }
  });
});

async function waitFor(fn: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}
