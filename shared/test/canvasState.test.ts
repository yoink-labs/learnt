import { describe, expect, it } from "vitest";
import fixture from "../fixtures/protocol.json" with { type: "json" };
import {
  applyCanvasEvent,
  applyCanvasFrame,
  canvasFromSnapshot,
  discardConflict,
  dropEdit,
  isObjectCommand,
  isObjectEvent,
  panBy,
  reapplyConflict,
  rejectEdit,
  screenToWorld,
  settleEdit,
  submitEdit,
  visibleObjects,
  worldToScreen,
  zoomAt,
  ZOOM_MAX,
  type CanvasObject,
  type LessonCommand,
  type LessonEvent,
  type LessonSnapshot,
  type ObjectEvent,
} from "../src/index.ts";

const snapshot = fixture.snapshot as LessonSnapshot;
const L = snapshot.lesson.id;

const obj = (over: Partial<CanvasObject> = {}): CanvasObject => ({
  id: "ring-a",
  lessonId: L,
  kind: "ellipse",
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  text: "Satellite A",
  revision: 1,
  deleted: false,
  author: "learner",
  createdBy: "learner",
  createdAt: "2026-12-04T10:00:00Z",
  updatedAt: "2026-12-04T10:00:00Z",
  ...over,
});

const ev = (sequence: number, type: ObjectEvent["type"], object: CanvasObject): LessonEvent => ({
  schemaVersion: 1,
  sequence,
  type,
  lessonId: L,
  commandId: null,
  result: {
    object,
    revision: { revision: object.revision, parentRevision: object.revision > 1 ? object.revision - 1 : null, author: object.author, turnId: null, gestureId: null },
  },
});

const base = () => canvasFromSnapshot({ ...snapshot, objects: [obj()] });
const S = snapshot.latestSequence;

describe("canvas reconciliation", () => {
  it("accepts a stable ID that is also a JavaScript property name", () => {
    const state = applyCanvasEvent(base(), ev(S + 1, "object.created", obj({ id: "constructor" })));
    expect(visibleObjects(state).map((o) => o.id)).toContain("constructor");
    expect(state.conflicts).toEqual({});
  });

  it("loads objects from the snapshot and applies object events in order", () => {
    let state = base();
    expect(state.sequence).toBe(S);
    expect(visibleObjects(state).map((o) => o.id)).toEqual(["ring-a"]);
    state = applyCanvasEvent(state, ev(S + 1, "object.updated", obj({ revision: 2, x: 40 })));
    state = applyCanvasEvent(state, ev(S + 2, "object.created", obj({ id: "note", kind: "text", createdAt: "2026-12-04T10:01:00Z" })));
    expect(state.sequence).toBe(S + 2);
    expect(visibleObjects(state).map((o) => [o.id, o.x])).toEqual([
      ["ring-a", 40],
      ["note", 0],
    ]);
    // Already-applied sequences are ignored; a gap asks for the snapshot.
    expect(applyCanvasEvent(state, ev(S + 1, "object.updated", obj({ revision: 2, x: 999 })))).toBe(state);
    expect(applyCanvasEvent(state, ev(S + 9, "object.updated", obj({ revision: 3 }))).needsSnapshot).toBe(true);
    expect(applyCanvasFrame(state, { kind: "reset", lessonId: L, reason: "x" }).needsSnapshot).toBe(true);
  });

  it("non-object events advance the sequence without touching objects", () => {
    const state = base();
    const next = applyCanvasEvent(state, { ...(fixture.events[1] as LessonEvent), sequence: S + 1, lessonId: L });
    expect(next.sequence).toBe(S + 1);
    expect(next.objects).toBe(state.objects);
  });

  it("deleted objects disappear from view but stay known; restore brings them back", () => {
    let state = applyCanvasEvent(base(), ev(S + 1, "object.deleted", obj({ revision: 2, deleted: true })));
    expect(visibleObjects(state)).toEqual([]);
    expect(state.objects["ring-a"]?.deleted).toBe(true);
    state = applyCanvasEvent(state, ev(S + 2, "object.restored", obj({ revision: 3 })));
    expect(visibleObjects(state).map((o) => o.revision)).toEqual([3]);
  });

  it("shows pending edits optimistically and settles to the committed object", () => {
    let state = submitEdit(base(), { commandId: "c1", objectId: "ring-a", op: "update", baseRevision: 1, patch: { x: 70 } });
    expect(visibleObjects(state)[0]).toMatchObject({ x: 70, revision: 1 });
    // Our own event can arrive before the HTTP response…
    state = applyCanvasEvent(state, ev(S + 1, "object.updated", obj({ revision: 2, x: 70 })));
    // …and settling with the receipt's (same) object is harmless.
    state = settleEdit(state, "c1", obj({ revision: 2, x: 70 }));
    expect(state.pending).toEqual([]);
    expect(visibleObjects(state)[0]).toMatchObject({ x: 70, revision: 2 });
    // An older object never overwrites a newer one.
    expect(settleEdit(state, "zz", obj({ revision: 1 })).objects["ring-a"]?.revision).toBe(2);
  });

  it("an optimistic create draws on top and a pending delete hides", () => {
    let state = submitEdit(base(), {
      commandId: "c2",
      objectId: "obj_new",
      op: "create",
      baseRevision: 0,
      kind: "text",
      patch: { x: 5, y: 6, width: 100, height: 40, text: "" },
    });
    expect(visibleObjects(state).map((o) => o.id)).toEqual(["ring-a", "obj_new"]);
    state = submitEdit(state, { commandId: "c3", objectId: "ring-a", op: "delete", baseRevision: 1, patch: {} });
    expect(visibleObjects(state).map((o) => o.id)).toEqual(["obj_new"]);
    expect(visibleObjects(dropEdit(state, "c3")).map((o) => o.id)).toEqual(["ring-a", "obj_new"]);
  });

  it("a stale edit keeps the draft next to the host's current object; reapply targets the current revision", () => {
    let state = submitEdit(base(), { commandId: "c4", objectId: "ring-a", op: "update", baseRevision: 1, patch: { text: "My draft" } });
    const current = obj({ revision: 2, text: "From the other tab", author: "learner" });
    state = rejectEdit(state, "c4", current);
    expect(state.pending).toEqual([]);
    expect(state.conflicts["ring-a"]).toEqual({ objectId: "ring-a", op: "update", draft: { text: "My draft" }, baseRevision: 1, current });
    // The canvas shows the host's object; the draft is kept aside.
    expect(visibleObjects(state)[0]?.text).toBe("From the other tab");

    // Another edit lands meanwhile: the conflict follows the latest revision.
    state = applyCanvasEvent(state, ev(S + 1, "object.updated", obj({ revision: 3, text: "Newer" })));
    expect(state.conflicts["ring-a"]?.current.revision).toBe(3);

    // A snapshot reload keeps the conflict.
    state = canvasFromSnapshot({ ...snapshot, latestSequence: S + 1, objects: [obj({ revision: 3, text: "Newer" })] }, state);
    expect(state.conflicts["ring-a"]?.draft).toEqual({ text: "My draft" });

    const { state: reapplied, edit } = reapplyConflict(state, "ring-a", "c5");
    expect(edit).toEqual({ commandId: "c5", objectId: "ring-a", op: "update", baseRevision: 3, patch: { text: "My draft" } });
    expect(reapplied.conflicts).toEqual({});
    expect(visibleObjects(reapplied)[0]?.text).toBe("My draft");
    const settled = settleEdit(reapplied, "c5", obj({ revision: 4, text: "My draft" }));
    expect(visibleObjects(settled)[0]).toMatchObject({ text: "My draft", revision: 4 });
  });

  it("discarding a conflict drops the draft and keeps the host's object", () => {
    let state = submitEdit(base(), { commandId: "c6", objectId: "ring-a", op: "update", baseRevision: 1, patch: { x: 300 } });
    state = rejectEdit(state, "c6", obj({ revision: 2, x: 10 }));
    state = discardConflict(state, "ring-a");
    expect(state.conflicts).toEqual({});
    expect(visibleObjects(state)[0]).toMatchObject({ x: 10, revision: 2 });
  });

  it("two stale drafts on one object merge, later props winning", () => {
    let state = submitEdit(base(), { commandId: "a", objectId: "ring-a", op: "update", baseRevision: 1, patch: { x: 1, text: "one" } });
    state = submitEdit(state, { commandId: "b", objectId: "ring-a", op: "update", baseRevision: 1, patch: { text: "two" } });
    state = rejectEdit(state, "a", obj({ revision: 2 }));
    state = rejectEdit(state, "b", obj({ revision: 2 }));
    expect(state.conflicts["ring-a"]?.draft).toEqual({ x: 1, text: "two" });
  });

  it("recognizes object commands and events", () => {
    for (const c of fixture.canvas.commands) expect(isObjectCommand(c as LessonCommand)).toBe(true);
    expect(isObjectCommand(fixture.commands[0] as LessonCommand)).toBe(false);
    expect(isObjectEvent(fixture.canvas.events[0] as LessonEvent)).toBe(true);
    expect(isObjectEvent(fixture.events[0] as LessonEvent)).toBe(false);
  });
});

describe("viewport math", () => {
  const v = { x: -100, y: -50, zoom: 2 };
  it("round-trips screen and world points", () => {
    const w = screenToWorld(v, { x: 40, y: 60 });
    expect(w).toEqual({ x: -80, y: -20 });
    expect(worldToScreen(v, w)).toEqual({ x: 40, y: 60 });
  });
  it("zooms around the cursor and clamps", () => {
    const at = { x: 300, y: 200 };
    const z = zoomAt(v, 1.5, at);
    expect(z.zoom).toBe(3);
    expect(screenToWorld(z, at)).toEqual(screenToWorld(v, at));
    expect(zoomAt(v, 1000, at).zoom).toBe(ZOOM_MAX);
  });
  it("pans by screen pixels", () => {
    expect(panBy(v, 20, -10)).toEqual({ x: -110, y: -45, zoom: 2 });
  });
});
