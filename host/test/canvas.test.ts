/** S07: canvas objects with stable IDs, append-only revisions, stale conflicts and per-client view state. */
import { describe, expect, it } from "vitest";
import type { CanvasObject, LessonEvent, ObjectRevision, ServerFrame } from "@learnt/protocol";
import { FakeAdapter } from "./fakes.ts";
import { canvasObject, commandReceipt, lessonEvent, lessonSnapshot, staleRevisionError, viewState } from "../src/protocol.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

const box = { kind: "rect", x: 10, y: 20, width: 160, height: 80, text: "Satellite A" } as const;

function cmd(host: Running, lessonId: string, body: Record<string, unknown>) {
  return host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), ...body });
}

async function create(host: Running, lessonId: string, extra: Record<string, unknown> = {}): Promise<CanvasObject> {
  const r = await cmd(host, lessonId, { kind: "object.create", object: box, ...extra });
  expect(r.status, r.text).toBe(200);
  return r.json().result.object;
}

async function revisions(host: Running, lessonId: string, objectId: string): Promise<ObjectRevision[]> {
  const r = await host.get(`/api/v1/lessons/${lessonId}/objects/${objectId}/revisions`);
  expect(r.status, r.text).toBe(200);
  return r.json().revisions;
}

describe("canvas objects", () => {
  it("create gives a stable ID and revision 1; edits append revisions with parent and author", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const created = await cmd(host, lesson, { kind: "object.create", object: box });
    expect(created.status).toBe(200);
    const receipt = created.json();
    expectValid(commandReceipt, receipt);
    const object = receipt.result.object as CanvasObject;
    expectValid(canvasObject, object);
    expect(object.id).toMatch(/^obj_/);
    expect(receipt.result).toMatchObject({ objectId: object.id, revision: 1 });
    expect(object).toMatchObject({ revision: 1, author: "learner", deleted: false, text: "Satellite A" });
    expect(receipt.sequence).toBe(2); // lesson.created, object.created

    const moved = await cmd(host, lesson, {
      kind: "object.update",
      objectId: object.id,
      expectedRevision: 1,
      patch: { x: 50, y: 60 },
      gestureId: "drag_1",
    });
    expect(moved.status, moved.text).toBe(200);
    expect(moved.json()).toMatchObject({ sequence: 3, result: { objectId: object.id, revision: 2 } });
    expect(moved.json().result.object).toMatchObject({ x: 50, y: 60, text: "Satellite A" });

    // The PRD's label command.
    const labeled = await cmd(host, lesson, { kind: "object.label", objectId: object.id, expectedRevision: 2, text: "Distance to receiver" });
    expect(labeled.status, labeled.text).toBe(200);
    expect(labeled.json().result).toMatchObject({ revision: 3, object: { text: "Distance to receiver", x: 50 } });

    const history = await revisions(host, lesson, object.id);
    expect(history.map((r) => [r.revision, r.parentRevision, r.op, r.author, r.turnId, r.gestureId, r.sequence])).toEqual([
      [1, null, "create", "learner", null, null, 2],
      [2, 1, "update", "learner", null, "drag_1", 3],
      [3, 2, "update", "learner", null, null, 4],
    ]);
    expect(history[1]!.payload).toEqual({ objectId: object.id, expectedRevision: 1, patch: { x: 50, y: 60 } });
    expect(history[0]!.state).toMatchObject({ x: 10, y: 20, text: "Satellite A", deleted: false });
    expect(history[2]!.state).toMatchObject({ x: 50, y: 60, text: "Distance to receiver" });

    // Snapshot carries the objects at its latest sequence.
    const snap = await host.snapshot(lesson);
    expectValid(lessonSnapshot, snap);
    expect(snap.latestSequence).toBe(4);
    expect(snap.objects).toEqual([labeled.json().result.object]);
  });

  it("accepts a client-chosen stable ID once", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const object = await create(host, lesson, { objectId: "ring-a" });
    expect(object.id).toBe("ring-a");
    const again = await cmd(host, lesson, { kind: "object.create", objectId: "ring-a", object: box });
    expect(again.status).toBe(409);
    expect(again.json().error.code).toBe("object_exists");
  });

  it("a stale edit is rejected with the current revision and writes nothing; the draft can be reapplied", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const object = await create(host, lesson);

    // Tab A relabels at revision 1.
    const first = await cmd(host, lesson, { kind: "object.label", objectId: object.id, expectedRevision: 1, text: "From tab A" });
    expect(first.status).toBe(200);
    const before = await host.snapshot(lesson);

    // Tab B still holds revision 1 and edits the same object.
    const draft = { text: "Draft from tab B", x: 400 };
    const staleId = cid();
    const stale = await host.post(`/api/v1/lessons/${lesson}/commands`, {
      commandId: staleId,
      kind: "object.update",
      objectId: object.id,
      expectedRevision: 1,
      patch: draft,
    });
    expect(stale.status).toBe(409);
    const body = stale.json();
    expectValid(staleRevisionError, body);
    expect(body.error.code).toBe("stale_revision");
    expect(body.error.current).toMatchObject({ id: object.id, revision: 2, text: "From tab A", x: 10 });

    // Nothing was written: no event, no revision, no receipt.
    const after = await host.snapshot(lesson);
    expect(after.latestSequence).toBe(before.latestSequence);
    expect(after.objects).toEqual(before.objects);
    expect(await revisions(host, lesson, object.id)).toHaveLength(2);
    expect(host.host.db.get("SELECT 1 AS x FROM command_receipts WHERE command_id = ?", staleId)).toBeUndefined();

    // Retrying the stale command unchanged is still a conflict (the draft isn't lost or half-applied).
    const retried = await host.post(`/api/v1/lessons/${lesson}/commands`, {
      commandId: staleId,
      kind: "object.update",
      objectId: object.id,
      expectedRevision: 1,
      patch: draft,
    });
    expect(retried.status).toBe(409);

    // Reapply: the kept draft against the returned revision.
    const reapplied = await cmd(host, lesson, {
      kind: "object.update",
      objectId: object.id,
      expectedRevision: body.error.current.revision,
      patch: draft,
    });
    expect(reapplied.status, reapplied.text).toBe(200);
    expect(reapplied.json().result.object).toMatchObject({ revision: 3, text: "Draft from tab B", x: 400 });
    expect((await revisions(host, lesson, object.id)).map((r) => r.parentRevision)).toEqual([null, 1, 2]);
  });

  it("rolls back the object, revision and event if the receipt cannot be written", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const object = await create(host, lesson);
    const before = await host.snapshot(lesson);
    host.host.db.run("CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON command_receipts BEGIN SELECT RAISE(ABORT, 'receipt failed'); END");
    const command = { commandId: cid(), kind: "object.label" as const, objectId: object.id, expectedRevision: 1, text: "new" };
    expect(() => host.host.canvas.apply(lesson, command, { author: "learner" })).toThrow(/receipt failed/);
    expect(await host.snapshot(lesson)).toEqual(before);
    expect(await revisions(host, lesson, object.id)).toHaveLength(1);
    host.host.db.run("DROP TRIGGER fail_receipt");
    expect((await cmd(host, lesson, command)).json().result.revision).toBe(2);
  });

  it("independent objects accept concurrent edits based on their own revisions", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const a = await create(host, lesson);
    const b = await create(host, lesson);
    const ra = await cmd(host, lesson, { kind: "object.update", objectId: a.id, expectedRevision: 1, patch: { x: 1 } });
    const rb = await cmd(host, lesson, { kind: "object.update", objectId: b.id, expectedRevision: 1, patch: { x: 2 } });
    expect([ra.status, rb.status]).toEqual([200, 200]);
  });

  it("a retried command returns its original receipt once; reuse with different content is rejected", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const object = await create(host, lesson);
    const body = { commandId: cid(), kind: "object.update", objectId: object.id, expectedRevision: 1, patch: { y: 99 } };
    const first = await host.post(`/api/v1/lessons/${lesson}/commands`, body);
    // A later edit moves the object on; the retry still gets the saved outcome, not a conflict.
    await cmd(host, lesson, { kind: "object.label", objectId: object.id, expectedRevision: 2, text: "later" });
    const retry = await host.post(`/api/v1/lessons/${lesson}/commands`, body);
    expect(retry.status).toBe(200);
    expect(retry.json()).toEqual(first.json());
    expect(await revisions(host, lesson, object.id)).toHaveLength(3);

    const createBody = { commandId: cid(), kind: "object.create", object: box };
    const c1 = await host.post(`/api/v1/lessons/${lesson}/commands`, createBody);
    const c2 = await host.post(`/api/v1/lessons/${lesson}/commands`, createBody);
    expect(c2.json()).toEqual(c1.json());
    expect((await host.snapshot(lesson)).objects).toHaveLength(2);

    const reused = await host.post(`/api/v1/lessons/${lesson}/commands`, { ...body, patch: { y: 100 } });
    expect(reused.status).toBe(409);
    expect(reused.json().error.code).toBe("command_id_reused");
  });

  it("delete keeps the object recoverable; restore brings it back with its ID and history", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const object = await create(host, lesson);
    const del = await cmd(host, lesson, { kind: "object.delete", objectId: object.id, expectedRevision: 1 });
    expect(del.status, del.text).toBe(200);
    expect(del.json().result.object).toMatchObject({ deleted: true, revision: 2 });
    expect((await host.snapshot(lesson)).objects).toEqual([]);

    const listed = await host.get(`/api/v1/lessons/${lesson}/objects?deleted=1`);
    expect(listed.json().objects.map((o: CanvasObject) => [o.id, o.deleted])).toEqual([[object.id, true]]);

    const edit = await cmd(host, lesson, { kind: "object.label", objectId: object.id, expectedRevision: 2, text: "x" });
    expect(edit.status).toBe(409);
    expect(edit.json().error).toMatchObject({ code: "object_deleted", current: { revision: 2, deleted: true } });

    const restore = await cmd(host, lesson, { kind: "object.restore", objectId: object.id, expectedRevision: 2 });
    expect(restore.status, restore.text).toBe(200);
    expect(restore.json().result.object).toMatchObject({ id: object.id, deleted: false, revision: 3, text: "Satellite A" });
    expect((await host.snapshot(lesson)).objects.map((o) => o.id)).toEqual([object.id]);
    expect((await revisions(host, lesson, object.id)).map((r) => r.op)).toEqual(["create", "delete", "restore"]);

    const again = await cmd(host, lesson, { kind: "object.restore", objectId: object.id, expectedRevision: 3 });
    expect(again.json().error.code).toBe("object_not_deleted");
  });

  it("resolves the canvas at an earlier sequence", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const object = await create(host, lesson); // seq 2
    await cmd(host, lesson, { kind: "object.update", objectId: object.id, expectedRevision: 1, patch: { x: 500 } }); // 3
    await cmd(host, lesson, { kind: "object.delete", objectId: object.id, expectedRevision: 2 }); // 4
    const at = async (n: number) => (await host.get(`/api/v1/lessons/${lesson}/canvas?atSequence=${n}`)).json().objects as CanvasObject[];
    expect(await at(1)).toEqual([]);
    expect((await at(2)).map((o) => [o.revision, o.x])).toEqual([[1, 10]]);
    expect((await at(3)).map((o) => [o.revision, o.x])).toEqual([[2, 500]]);
    expect(await at(4)).toEqual([]);
  });

  it("derives the author from the caller, never the payload; tutor edits record their turn", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson();
    const spoofed = await cmd(host, lesson, { kind: "object.create", object: box, author: "tutor" });
    expect(spoofed.status).toBe(400);
    const nested = await cmd(host, lesson, { kind: "object.create", object: { ...box, author: "tutor" } });
    expect(nested.status).toBe(400);

    // The tutor path (S08/S09) goes through the same store with the turn as the actor.
    const turnId = (await host.send(lesson, "Draw the rings")).json().result.turnId;
    const tutorEdit = host.host.canvas.apply(
      lesson,
      { commandId: cid(), kind: "object.create", objectId: "ring-b", object: { ...box, kind: "ellipse" } },
      { author: "tutor", turnId },
    );
    host.host.bus.publish(tutorEdit.events);
    expect(tutorEdit.receipt.result).toMatchObject({ object: { author: "tutor" } });
    const [rev] = await revisions(host, lesson, "ring-b");
    expect(rev).toMatchObject({ author: "tutor", turnId, gestureId: null });

    tutor.release(turnId);
    await host.waitSettled(lesson);
    expect(() => host.host.canvas.apply(lesson, { commandId: cid(), kind: "object.create", object: box }, { author: "tutor", turnId }))
      .toThrow(/no longer edit/);

    // A learner edit on the tutor's object flips the latest author.
    const r = await cmd(host, lesson, { kind: "object.label", objectId: "ring-b", expectedRevision: 1, text: "mine" });
    expect(r.json().result.object.author).toBe("learner");

    expect(() =>
      host.host.canvas.apply(lesson, { commandId: cid(), kind: "object.create", object: box }, { author: "tutor", turnId: "turn_nope" }),
    ).toThrow(/Turn not found/);
  });

  it("validates bounds, kinds and IDs", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const bad: Record<string, unknown>[] = [
      { kind: "object.update", objectId: "a", expectedRevision: 1, patch: { constructor: "unknown property" } },
      { kind: "object.create", object: { ...box, kind: "image" } },
      { kind: "object.create", object: { ...box, width: 0 } },
      { kind: "object.create", object: { ...box, x: 1e12 } },
      { kind: "object.create", object: { ...box, text: "x".repeat(2001) } },
      { kind: "object.create", objectId: "bad id", object: box },
      { kind: "object.update", objectId: "a", expectedRevision: 0, patch: { x: 1 } },
      { kind: "object.update", objectId: "a", expectedRevision: 1, patch: {} },
      { kind: "object.update", objectId: "a", expectedRevision: 1, patch: { kind: "text" } },
    ];
    for (const body of bad) expect((await cmd(host, lesson, body)).status, JSON.stringify(body)).toBe(400);
    const missing = await cmd(host, lesson, { kind: "object.label", objectId: "nope", expectedRevision: 1, text: "x" });
    expect(missing.status).toBe(404);
    expect(() => host.host.canvas.apply(lesson, {
      commandId: cid(), kind: "object.create", object: { ...box, width: -1 },
    }, { author: "learner" })).toThrow(/width/);
    // Objects are scoped to their lesson.
    const other = await host.createLesson("Other");
    const object = await create(host, lesson);
    const cross = await cmd(host, other, { kind: "object.label", objectId: object.id, expectedRevision: 1, text: "x" });
    expect(cross.status).toBe(404);
  });

  it("publishes object events after commit, in sequence, and replays them", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const ws = await host.connect();
    await ws.subscribe(lesson, 1);
    const object = await create(host, lesson);
    await cmd(host, lesson, { kind: "object.update", objectId: object.id, expectedRevision: 1, patch: { x: 3 } });
    const live: ServerFrame[] = [await ws.next(), await ws.next()];
    const events = live.map((f) => (f as { event: LessonEvent }).event);
    for (const e of events) expectValid(lessonEvent, e);
    expect(events.map((e) => [e.sequence, e.type])).toEqual([
      [2, "object.created"],
      [3, "object.updated"],
    ]);
    expect(events[1]!.result).toMatchObject({ revision: { revision: 2, parentRevision: 1, author: "learner" } });
    // A stale edit publishes nothing.
    await cmd(host, lesson, { kind: "object.update", objectId: object.id, expectedRevision: 1, patch: { x: 4 } });
    await expect(ws.next(200)).rejects.toThrow("no frame");
    await ws.close();

    const replay = await host.connect();
    const frames = await replay.subscribe(lesson, 1);
    expect(frames.filter((f) => f.kind === "event").map((f) => (f as { event: LessonEvent }).event.type)).toEqual([
      "object.created",
      "object.updated",
    ]);
    await replay.close();
  });

  it("revisions are append-only in the database", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const object = await create(host, lesson);
    expect(() => host.host.db.run("DELETE FROM object_revisions WHERE object_id = ?", object.id)).toThrow(/append-only/);
    expect(() => host.host.db.run("UPDATE object_revisions SET op = 'update' WHERE object_id = ?", object.id)).toThrow(/append-only/);
  });

  it("survives a restart with objects, revisions and view state", async () => {
    const dir = tempDir();
    const host = await startHost(dir);
    const lesson = await host.createLesson();
    const object = await create(host, lesson);
    await host.request("PUT", `/api/v1/lessons/${lesson}/views/web_a`, {
      body: { viewport: { x: -40, y: 12.5, zoom: 1.5 }, selectedObjectId: object.id, split: 0.4 },
      headers: { origin: host.origin },
    });
    await host.stop();
    const again = await startHost(dir);
    expect((await again.snapshot(lesson)).objects).toEqual([object]);
    expect(await revisions(again, lesson, object.id)).toHaveLength(1);
    const view = (await again.get(`/api/v1/lessons/${lesson}/views/web_a`)).json().view;
    expect(view).toMatchObject({ viewport: { x: -40, y: 12.5, zoom: 1.5 }, selectedObjectId: object.id, split: 0.4 });
  });

  it("rejects missing or malformed atSequence on canvas replay", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    expect((await host.get(`/api/v1/lessons/${lesson}/canvas`)).status).toBe(400);
    expect((await host.get(`/api/v1/lessons/${lesson}/canvas?atSequence=`)).status).toBe(400);
    expect((await host.get(`/api/v1/lessons/${lesson}/canvas?atSequence=-1`)).status).toBe(400);
    expect((await host.get(`/api/v1/lessons/${lesson}/canvas?atSequence=1.5`)).status).toBe(400);
    expect((await host.get(`/api/v1/lessons/${lesson}/canvas?atSequence=0`)).status).toBe(200);
  });
});

describe("view state", () => {
  it("is saved per client and lesson and restored", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const other = await host.createLesson("Other");
    const put = (lessonId: string, client: string, body: unknown) =>
      host.request("PUT", `/api/v1/lessons/${lessonId}/views/${client}`, { body, headers: { origin: host.origin } });
    const get = async (lessonId: string, client: string) =>
      (await host.get(`/api/v1/lessons/${lessonId}/views/${client}`)).json().view;

    expect(await get(lesson, "web_a")).toBeNull();
    const saved = await put(lesson, "web_a", {
      viewport: { x: 100, y: -50, zoom: 2 }, selectedObjectId: null, selectedQuestionId: "question-a", split: 0.3,
    });
    expect(saved.status, saved.text).toBe(200);
    expectValid(viewState, saved.json().view);
    await put(lesson, "web_b", {
      viewport: { x: 0, y: 0, zoom: 0.5 }, selectedObjectId: "ring-a", selectedQuestionId: "question-b", split: null,
    });
    await put(other, "web_a", { viewport: { x: 9, y: 9, zoom: 1 }, selectedObjectId: null, split: 0.6 });
    // An older client can save the layout without clearing the saved question.
    await put(lesson, "web_a", { viewport: { x: 120, y: -50, zoom: 2 }, selectedObjectId: null, split: 0.35 });

    expect(await get(lesson, "web_a")).toMatchObject({
      clientId: "web_a", lessonId: lesson, viewport: { x: 120, y: -50, zoom: 2 }, selectedQuestionId: "question-a", split: 0.35,
    });
    expect(await get(lesson, "web_b")).toMatchObject({
      viewport: { zoom: 0.5 }, selectedObjectId: "ring-a", selectedQuestionId: "question-b", split: null,
    });
    expect(await get(other, "web_a")).toMatchObject({ selectedQuestionId: null, split: 0.6 });
    // View state is not a lesson event.
    expect((await host.snapshot(lesson)).latestSequence).toBe(1);
  });

  it("seeds a new window from the live selection without copying another client's layout", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const path = `/api/v1/lessons/${lesson}`;
    const headers = { origin: host.origin };
    const created = await host.request("POST", `${path}/commands`, {
      headers, body: {
        commandId: "seed-object", kind: "object.create",
        object: { kind: "rect", x: 340, y: 280, width: 60, height: 40, text: "Balance point" },
      },
    });
    expect(created.status, created.text).toBe(200);
    const selectedObjectId = created.json().result.objectId;
    const put = (client: string, body: unknown) => host.request("PUT", `${path}/views/${client}`, { headers, body });
    const get = async (client: string, resume: string) => (await host.get(`${path}/views/${client}?resume=${resume}`)).json().view;
    const legacy = { viewport: { x: -180, y: -150, zoom: 2 }, selectedObjectId, split: 0.31 };
    expect((await put("web_legacy", legacy)).status).toBe(200);
    expect(await get("new_tab", "web_legacy")).toMatchObject({ ...legacy, clientId: "new_tab" });
    expect(await get("macview_a", "mac_legacy")).toMatchObject({
      clientId: "macview_a", viewport: { x: 260, y: 220, zoom: 1 }, selectedObjectId, split: null,
    });
    await put("macview_a", { ...legacy, selectedObjectId: null });
    expect(await get("macview_a", "mac_legacy")).toMatchObject({ selectedObjectId: null, split: 0.31 });
    expect((await host.get(`${path}/views/web_legacy`)).json().view).toMatchObject(legacy);
    const movedLibrary = await host.request("PUT", `${path}/views/macview_a`, {
      headers: { ...headers, "x-learnt-library": "a-different-library" }, body: legacy,
    });
    expect(movedLibrary.status).toBe(409);
    expect(await get("macview_a", "mac_legacy")).toMatchObject({ selectedObjectId: null });

    const label = await host.request("POST", `${path}/commands`, {
      headers, body: {
        commandId: "seed-label", kind: "object.create",
        object: { kind: "text", x: 10, y: 20, width: 60, height: 30, text: "Pivot label", anchorId: selectedObjectId },
      },
    });
    expect(label.status, label.text).toBe(200);
    const labelId = label.json().result.objectId;
    await put("macview_a", { ...legacy, selectedObjectId: labelId });
    expect(await get("macview_b", "mac_legacy")).toMatchObject({
      viewport: { x: 270, y: 240, zoom: 1 }, selectedObjectId: labelId,
    });
  });

  it("validates input and requires an Origin for writes", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const put = (client: string, body: unknown, headers: Record<string, string> = { origin: host.origin }) =>
      host.request("PUT", `/api/v1/lessons/${lesson}/views/${client}`, { body, headers });
    const ok = { viewport: { x: 0, y: 0, zoom: 1 }, selectedObjectId: null, split: 0.5 };
    expect((await put("web_a", { ...ok, viewport: { x: 0, y: 0, zoom: 0 } })).status).toBe(400);
    expect((await put("web_a", { ...ok, split: 1 })).status).toBe(400);
    expect((await put("web_a", { ...ok, extra: 1 })).status).toBe(400);
    expect((await put("bad%20client!", ok)).status).toBe(400);
    expect((await put("web_a", ok, {})).status).toBe(403);
    expect((await host.request("PUT", `/api/v1/lessons/lsn_nope/views/web_a`, { body: ok, headers: { origin: host.origin } })).status).toBe(404);
  });
});
