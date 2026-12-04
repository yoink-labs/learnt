import { describe, expect, it } from "vitest";
import fixture from "../fixtures/protocol.json" with { type: "json" };
import {
  activeTurn,
  applyDelta,
  applyEvent,
  applyFrame,
  fromSnapshot,
  retryableTurn,
  timeline,
  type CanvasObject,
  type LessonEvent,
  type LessonSnapshot,
  type LessonViewState,
} from "../src/index.ts";

const events = fixture.events as LessonEvent[];
const snapshot = fixture.snapshot as LessonSnapshot;
const L = snapshot.lesson.id;

function empty(): LessonViewState {
  return fromSnapshot({
    ...snapshot,
    latestSequence: 0,
    lesson: { ...snapshot.lesson, latestSequence: 0 },
    turns: [],
    messages: [],
    objects: [],
  });
}

describe("reconciliation", () => {
  it("replaying all events reproduces the snapshot", () => {
    const state = events.reduce(applyEvent, empty());
    const fromSnap = fromSnapshot(snapshot);
    expect(state.sequence).toBe(fromSnap.sequence);
    expect(state.messages).toEqual(fromSnap.messages);
    expect(state.turns).toEqual(fromSnap.turns);
    expect(state.needsSnapshot).toBe(false);
  });

  it("ignores already-applied sequence numbers (replay overlap)", () => {
    const once = events.reduce(applyEvent, empty());
    const twice = events.reduce(applyEvent, once);
    expect(twice).toEqual(once);
  });

  it("hydrates and replays canvas revisions with the chat feed sequence", () => {
    const at = snapshot.lesson.createdAt;
    const object: CanvasObject = {
      id: "obj_ring", kind: "ring", lessonId: L, text: "Satellite",
      x: 10, y: 15, width: 100, height: 100, revision: 1, deleted: false,
      author: "tutor", createdBy: "tutor", createdAt: at, updatedAt: at,
    };
    const loaded = fromSnapshot({ ...snapshot, objects: [object], coaching: {
      objectId: object.id, mode: "writing", objective: "Describe the orbit", watching: true,
      allowPause: false, note: null, edit: null,
    } });
    const moved = { ...object, x: 37, revision: 2, author: "learner" as const };
    const changed = applyEvent(loaded, {
      schemaVersion: 1, sequence: loaded.sequence + 1, type: "object.updated", lessonId: L, commandId: "cmd_move",
      result: { object: moved, revision: { revision: 2, parentRevision: 1, author: "learner", turnId: null, gestureId: null } },
    });
    expect(loaded.canvasObjects[object.id]).toEqual(object);
    expect(changed.canvasObjects[object.id]).toEqual(moved);
    expect(changed.coachingDraft).toEqual(moved);
    expect(changed.messages).toBe(loaded.messages);
  });

  it("flags a gap so the client reloads the snapshot", () => {
    const state = applyEvent(empty(), events[2]!);
    expect(state.needsSnapshot).toBe(true);
    expect(state.sequence).toBe(0);
  });

  it("shows provisional deltas, then replaces them with the committed message", () => {
    let s = events.slice(0, 3).reduce(applyEvent, empty());
    expect(activeTurn(s)?.id).toBe("turn_01");
    s = applyDelta(s, { lessonId: L, turnId: "turn_01", index: 0, text: "Angular" });
    s = applyDelta(s, { lessonId: L, turnId: "turn_01", index: 1, text: "Angular momentum" });
    // A stale or repeated delta does not roll the preview back.
    s = applyDelta(s, { lessonId: L, turnId: "turn_01", index: 0, text: "Angular" });
    expect(timeline(s).at(-1)).toEqual({ kind: "provisional", turnId: "turn_01", text: "Angular momentum" });

    s = applyEvent(s, events[3]!);
    expect(s.provisional).toEqual({});
    const last = timeline(s).at(-1);
    expect(last?.kind).toBe("message");
    expect(last?.kind === "message" && last.message.author).toBe("tutor");
    expect(activeTurn(s)).toBeNull();

    // A late delta after commit is ignored.
    s = applyDelta(s, { lessonId: L, turnId: "turn_01", index: 9, text: "late" });
    expect(s.provisional).toEqual({});
  });

  it("marks an interrupted turn after its learner message", () => {
    const s = events.reduce(applyEvent, empty());
    const items = timeline(s);
    expect(items.at(-1)).toMatchObject({ kind: "status", turn: { id: "turn_02", status: "interrupted" } });
    expect(items.filter((i) => i.kind === "message")).toHaveLength(3);
  });

  it("handles frames for other lessons and resets", () => {
    const s = empty();
    expect(applyFrame(s, { kind: "delta", lessonId: "other", turnId: "x", index: 0, text: "x" })).toBe(s);
    expect(applyFrame(s, { kind: "reset", lessonId: L, reason: "replay_unavailable" }).needsSnapshot).toBe(true);
  });

  it("a retry supersedes the interrupted turn without a second learner message", () => {
    let s = events.reduce(applyEvent, empty());
    const interrupted = s.turns["turn_02"]!;
    expect(retryableTurn(s)?.id).toBe("turn_02");
    const seq = s.sequence;
    const retry = { ...interrupted, id: "turn_03", status: "streaming" as const, completedAt: null, createdAt: "2026-12-03T10:05:00Z" };
    const started: LessonEvent = {
      schemaVersion: 1, sequence: seq + 1, type: "turn.started", lessonId: L, commandId: "cmd_retry_3", result: { turn: retry },
    };
    s = applyEvent(s, started);
    expect(retryableTurn(s)).toBeNull();
    expect(activeTurn(s)?.id).toBe("turn_03");
    s = applyDelta(s, { lessonId: L, turnId: "turn_03", index: 0, text: "Again" });
    expect(timeline(s).at(-1)).toEqual({ kind: "provisional", turnId: "turn_03", text: "Again" });
    expect(timeline(s).filter((i) => i.kind === "status")).toEqual([]);

    const message = { id: "msg_99", lessonId: L, turnId: "turn_03", author: "tutor" as const, text: "Again, fully.", createdAt: "2026-12-04T10:05:02Z" };
    const done: LessonEvent = {
      schemaVersion: 1, sequence: seq + 2, type: "turn.completed", lessonId: L, commandId: "cmd_retry_3",
      result: { turn: { ...retry, status: "completed", completedAt: message.createdAt }, message },
    };
    s = applyEvent(applyEvent(s, done), done);
    const items = timeline(s);
    const learner = items.filter((i) => i.kind === "message" && i.message.author === "learner");
    expect(learner).toHaveLength(2); // one per send, none added by the retry
    expect(items.at(-1)).toEqual({ kind: "message", message });
    expect(items.some((i) => i.kind === "status" || i.kind === "provisional")).toBe(false);
  });
});

it("replays a handoff by clearing the old preview while keeping the learner turn streaming", () => {
  const handoff = fixture.routing.handoff as LessonEvent;
  const events = fixture.events.slice(0, 3) as LessonEvent[];
  let state = fromSnapshot({ ...fixture.snapshot, latestSequence: 0, turns: [], messages: [] } as LessonSnapshot);
  for (const event of events) state = applyEvent(state, event);
  const turnId = fixture.routing.handoff.result.turn.id;
  state = applyDelta(state, { turnId, lessonId: state.lessonId, index: 0, text: "Previous reply" });
  state = applyEvent(state, handoff);
  expect(state.turns[turnId]).toMatchObject({ status: "streaming", route: { active: { id: "sonnet" } } });
  expect(state.provisional[turnId]).toBeUndefined();
  expect(state.messages).toHaveLength(1);
  state = applyDelta(state, { turnId, lessonId: state.lessonId, index: 1, text: "Successor reply" });
  expect(state.provisional[turnId]?.text).toBe("Successor reply");
});
