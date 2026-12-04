import { describe, expect, it } from "vitest";
import fixture from "../fixtures/protocol.json" with { type: "json" };
import {
  activeTurn,
  applyDelta,
  applyEvent,
  applyFrame,
  fromSnapshot,
  timeline,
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
});
