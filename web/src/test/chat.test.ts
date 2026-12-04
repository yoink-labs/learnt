import { describe, expect, it } from "vitest";
import { timeline, type LessonEvent, type LessonSnapshot, type Message, type ServerFrame, type Turn } from "@learnt/protocol";
import { CommandIds, composerHint, composerMode, isSendKey, turnNotice, tutorLabel } from "../chat.ts";
import { LessonSync } from "../lessonSync.ts";

const L = "lsn_1";
const at = (s: number) => `2026-12-04T10:00:${String(s).padStart(2, "0")}Z`;

function turn(id: string, status: Turn["status"], extra: Partial<Turn> = {}): Turn {
  return { id, lessonId: L, status, learnerMessageId: "msg_l1", adapter: "demo", model: null, createdAt: at(1), completedAt: null, ...extra };
}
const learner: Message = { id: "msg_l1", lessonId: L, turnId: "turn_1", author: "learner", text: "Why?", createdAt: at(1) };
const reply: Message = { id: "msg_t1", lessonId: L, turnId: "turn_1", author: "tutor", text: "Because it is conserved.", createdAt: at(3) };

function ev<T extends LessonEvent["type"]>(sequence: number, type: T, result: Extract<LessonEvent, { type: T }>["result"]): ServerFrame {
  return { kind: "event", event: { schemaVersion: 1, sequence, type, lessonId: L, commandId: "c1", result } as LessonEvent };
}
const delta = (index: number, text: string, turnId = "turn_1"): ServerFrame => ({ kind: "delta", lessonId: L, turnId, index, text });

function snapshot(seq: number, turns: Turn[], messages: Message[]): LessonSnapshot {
  return {
    schemaVersion: 1,
    lesson: { id: L, title: "T", createdAt: at(0), updatedAt: at(0), latestSequence: seq },
    latestSequence: seq,
    turns,
    messages,
    objects: [],
  };
}

const tutorTexts = (sync: LessonSync) =>
  timeline(sync.state!).flatMap((i) =>
    i.kind === "message" && i.message.author === "tutor" ? [`committed:${i.message.text}`] : i.kind === "provisional" ? [`preview:${i.text}`] : [],
  );

describe("reconciliation in the browser", () => {
  it("renders deltas progressively and replaces them with the committed message exactly once", () => {
    const sync = new LessonSync(L);
    sync.load(snapshot(1, [], []));
    sync.receive(ev(2, "message.committed", { message: learner }));
    sync.receive(ev(3, "turn.started", { turn: turn("turn_1", "streaming") }));
    sync.receive(delta(0, "Because "));
    expect(tutorTexts(sync)).toEqual(["preview:Because "]);
    sync.receive(delta(1, "Because it is "));
    expect(tutorTexts(sync)).toEqual(["preview:Because it is "]);
    const done = ev(4, "turn.completed", { turn: turn("turn_1", "completed", { completedAt: at(3) }), message: reply });
    sync.receive(done);
    expect(tutorTexts(sync)).toEqual(["committed:Because it is conserved."]);
    // Duplicate event and a late delta change nothing.
    expect(sync.receive(done).changed).toBe(false);
    expect(sync.receive(delta(2, "Because it is con")).changed).toBe(false);
    expect(tutorTexts(sync)).toEqual(["committed:Because it is conserved."]);
  });

  it("ignores duplicate and stale delta frames", () => {
    const sync = new LessonSync(L);
    sync.load(snapshot(3, [turn("turn_1", "streaming")], [learner]));
    sync.receive(delta(2, "One two three"));
    expect(sync.receive(delta(2, "One two three")).changed).toBe(false);
    expect(sync.receive(delta(1, "One two")).changed).toBe(false);
    expect(tutorTexts(sync)).toEqual(["preview:One two three"]);
  });

  it("reconnect mid-stream: resubscribes from the last sequence, overlap is ignored, nothing is lost", () => {
    const sync = new LessonSync(L);
    sync.load(snapshot(3, [turn("turn_1", "streaming")], [learner]));
    sync.receive(delta(0, "Because "));
    // Socket drops. The next subscribe asks only for what was missed.
    expect(sync.subscribeFrame()).toEqual({ kind: "subscribe", lessonId: L, afterSequence: 3 });
    // The host replays from 3 (overlap with an already-applied event is harmless) and resends the preview.
    sync.receive(ev(3, "turn.started", { turn: turn("turn_1", "streaming") }));
    sync.receive({ kind: "subscribed", lessonId: L, latestSequence: 3 });
    sync.receive(delta(3, "Because it is conserved"));
    expect(tutorTexts(sync)).toEqual(["preview:Because it is conserved"]);
    sync.receive(ev(4, "turn.completed", { turn: turn("turn_1", "completed"), message: reply }));
    expect(tutorTexts(sync)).toEqual(["committed:Because it is conserved."]);
  });

  it("reconnect after the turn finished while offline: replay commits it, no preview left behind", () => {
    const sync = new LessonSync(L);
    sync.load(snapshot(3, [turn("turn_1", "streaming")], [learner]));
    sync.receive(delta(0, "Because "));
    sync.receive(ev(4, "turn.completed", { turn: turn("turn_1", "completed"), message: reply }));
    expect(tutorTexts(sync)).toEqual(["committed:Because it is conserved."]);
    expect(sync.state!.provisional).toEqual({});
  });

  it("a gap or host reset reloads the snapshot and keeps a still-streaming preview", () => {
    const sync = new LessonSync(L);
    sync.load(snapshot(3, [turn("turn_1", "streaming")], [learner]));
    sync.receive(delta(0, "Because "));
    expect(sync.receive(ev(6, "turn.started", { turn: turn("turn_9", "streaming") })).reload).toBe(true);
    sync.load(snapshot(3, [turn("turn_1", "streaming")], [learner]));
    expect(sync.state!.needsSnapshot).toBe(false);
    expect(tutorTexts(sync)).toEqual(["preview:Because "]);
    expect(sync.receive({ kind: "reset", lessonId: L, reason: "ahead_of_host" }).reload).toBe(true);
  });

  it("host restart mid-turn: replay marks the turn interrupted and keeps the learner message", () => {
    const sync = new LessonSync(L);
    sync.load(snapshot(3, [turn("turn_1", "streaming")], [learner]));
    sync.receive(delta(0, "Because "));
    sync.receive(ev(4, "turn.interrupted", { turn: turn("turn_1", "interrupted", { reason: "host_restart" }), reason: "host_restart" }));
    const items = timeline(sync.state!);
    expect(items.map((i) => i.kind)).toEqual(["message", "status"]);
    expect(turnNotice((items[1] as { turn: Turn }).turn).title).toMatch(/restarted/);
  });
});

describe("composer and turn status", () => {
  it("one command ID per intent until the host answers", () => {
    let n = 0;
    const ids = new CommandIds(() => `cmd_${++n}`);
    expect(ids.for("retry:turn_1")).toBe("cmd_1");
    expect(ids.for("retry:turn_1")).toBe("cmd_1"); // double-click / network retry
    expect(ids.for("send:hello")).toBe("cmd_2");
    ids.forget("retry:turn_1");
    expect(ids.for("retry:turn_1")).toBe("cmd_3");
  });

  it("blocks sending while a turn runs and says so", () => {
    expect(composerMode({ sending: false, streaming: true })).toBe("replying");
    expect(composerMode({ sending: true, streaming: false })).toBe("sending");
    expect(composerMode({ sending: false, streaming: false })).toBe("ready");
    expect(composerHint("replying", "live")).toMatch(/Stop to send sooner/);
    expect(composerHint("ready", "reconnecting")).toMatch(/Reconnecting/);
  });

  it("Enter sends, Shift+Enter and IME composition do not", () => {
    expect(isSendKey({ key: "Enter", shiftKey: false })).toBe(true);
    expect(isSendKey({ key: "Enter", shiftKey: true })).toBe(false);
    expect(isSendKey({ key: "Enter", shiftKey: false, isComposing: true })).toBe(false);
    expect(isSendKey({ key: "a", shiftKey: false })).toBe(false);
  });

  it("explains stops, restarts and failures with the adapter's recovery hint", () => {
    expect(turnNotice(turn("t", "interrupted", { reason: "cancelled" })).tone).toBe("stopped");
    const failed = turnNotice(
      turn("t", "failed", { error: { code: "auth_required", message: "Sign in to Claude.", recoverable: true, recovery: "sign_in" } }),
    );
    expect(failed).toMatchObject({ tone: "failed", recovery: "sign_in" });
    expect(failed.title).toContain("Sign in to Claude.");
    expect(failed.detail).toMatch(/sign in/);
    expect(turnNotice(turn("t", "failed", { error: { code: "x", message: "", recoverable: true, recovery: "choose_model" } })).detail).toMatch(/another tutor in the classroom/);
    expect(turnNotice(turn("t", "failed")).recovery).toBe("retry");
  });

  it("labels the configured tutor before the first turn", () => {
    expect(tutorLabel({ demo: true })).toBe("Demo tutor");
    expect(tutorLabel({ demo: false, model: { label: "Claude Sonnet 5.5" }, provider: "claude" })).toBe("Claude Sonnet 5.5");
    expect(tutorLabel(null)).toBe("Tutor");
  });

  it("math in a streaming reply is plain text until S43, so an unclosed $ never breaks the preview", () => {
    const sync = new LessonSync(L);
    sync.load(snapshot(3, [turn("turn_1", "streaming")], [learner]));
    sync.receive(delta(0, "The area is $\\pi r"));
    expect(tutorTexts(sync)).toEqual(["preview:The area is $\\pi r"]);
  });
});
