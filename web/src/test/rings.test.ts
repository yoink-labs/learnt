/** S10 web: keyboard drag of ring centers and marks, and Check my answer (submit, retry, reopen). */
import { describe, expect, it, vi } from "vitest";
import {
  AnswerStore,
  ringBox,
  type AnswerTransport,
  type Attempt,
  type CanvasAtSequence,
  type CanvasHistory,
  type CanvasObject,
  type CommandReceipt,
  type LessonQuestions,
  type LessonSnapshot,
  type ObjectCommand,
  type ObjectCommandResult,
  type QuestionState,
  type SubmitAnswerCommand,
  type SubmitAnswerResult,
} from "@learnt/protocol";
import { HttpError } from "../api.ts";
import { CanvasSync, type CanvasTransport } from "../canvas/canvasSync.ts";
import { HistoryStore, type HistoryTransport } from "../canvas/historyStore.ts";
import { KeyboardDrag, NUDGE, NUDGE_COMMIT_MS, NUDGE_FAST, NUDGE_FINE, nudgeFor } from "../canvas/keyboardDrag.ts";

const L = "lsn_gps";

const ring = (id: string, center: { x: number; y: number }, r: number, revision = 1): CanvasObject => ({
  id,
  lessonId: L,
  kind: "ring",
  ...ringBox(center, r),
  text: `Satellite ${id.slice(-1).toUpperCase()}`,
  revision,
  deleted: false,
  author: "tutor",
  createdBy: "tutor",
  createdAt: "a",
  updatedAt: "a",
});

/** Minimal host for CanvasSync: applies updates and returns receipts. */
class FakeCanvasHost implements CanvasTransport {
  objects = new Map<string, CanvasObject>();
  sent: ObjectCommand[] = [];
  private ids = 0;
  newId(prefix: string) {
    return `${prefix}_${++this.ids}`;
  }
  async sleep() {}
  async snapshot(): Promise<LessonSnapshot> {
    return {
      schemaVersion: 1,
      lesson: { id: L, title: "GPS", createdAt: "", updatedAt: "", latestSequence: 1 },
      latestSequence: 1,
      turns: [],
      messages: [],
      objects: [...this.objects.values()],
    };
  }
  connect() {
    return { send: () => {}, close: () => {} };
  }
  async command(_l: string, cmd: ObjectCommand): Promise<CommandReceipt<ObjectCommandResult>> {
    this.sent.push(cmd);
    let object: CanvasObject;
    if (cmd.kind === "object.create") {
      object = { ...ring(cmd.objectId!, { x: 0, y: 0 }, 1), ...cmd.object, id: cmd.objectId!, revision: 1, author: "learner", createdBy: "learner" } as CanvasObject;
    } else if (cmd.kind === "object.update") {
      const cur = this.objects.get(cmd.objectId)!;
      object = { ...cur, ...cmd.patch, revision: cur.revision + 1, author: "learner" };
    } else {
      const cur = this.objects.get(cmd.objectId)!;
      object = { ...cur, deleted: cmd.kind === "object.delete", revision: cur.revision + 1 };
    }
    this.objects.set(object.id, object);
    return { commandId: cmd.commandId, lessonId: L, sequence: 2, result: { objectId: object.id, revision: object.revision, object } };
  }
}

describe("keyboard equivalents for dragging", () => {
  it("arrow keys step 10, Shift 50, Option/Alt 1; other keys don't move", () => {
    expect(nudgeFor({ key: "ArrowRight" })).toEqual({ x: NUDGE, y: 0 });
    expect(nudgeFor({ key: "ArrowUp", shiftKey: true })).toEqual({ x: 0, y: -NUDGE_FAST });
    expect(nudgeFor({ key: "ArrowLeft", altKey: true })).toEqual({ x: -NUDGE_FINE, y: 0 });
    expect(nudgeFor({ key: "ArrowDown" })).toEqual({ x: 0, y: NUDGE });
    expect(nudgeFor({ key: "Enter" })).toBeNull();
  });

  it("presses on one object coalesce into one move, shown live, committed after a pause", () => {
    vi.useFakeTimers();
    try {
      const commits: unknown[][] = [];
      const offsets: Array<[string, unknown]> = [];
      let g = 0;
      const drag = new KeyboardDrag({ commit: (...a) => commits.push(a), onOffset: (id, off) => offsets.push([id, off]), newGestureId: () => `g${++g}` });
      drag.nudge("ring-c", 3, nudgeFor({ key: "ArrowRight" })!);
      drag.nudge("ring-c", 99, nudgeFor({ key: "ArrowRight", shiftKey: true })!);
      drag.nudge("ring-c", 99, nudgeFor({ key: "ArrowUp", altKey: true })!);
      expect(drag.active).toEqual({ id: "ring-c", offset: { x: 60, y: -1 } });
      expect(offsets.at(-1)).toEqual(["ring-c", { x: 60, y: -1 }]);
      expect(commits).toEqual([]);
      vi.advanceTimersByTime(NUDGE_COMMIT_MS - 1);
      expect(commits).toEqual([]);
      vi.advanceTimersByTime(1);
      // One gesture, based on the revision the first press saw.
      expect(commits).toEqual([["ring-c", { x: 60, y: -1 }, "g1", 3]]);
      expect(offsets.at(-1)).toEqual(["ring-c", null]);
      expect(drag.active).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("moving to another object commits the first; back-and-forth to the start commits nothing", () => {
    const commits: unknown[][] = [];
    let g = 0;
    const drag = new KeyboardDrag({ commit: (...a) => commits.push(a), onOffset: () => {}, newGestureId: () => `g${++g}`, setTimer: () => 0, clearTimer: () => {} });
    drag.nudge("a", 1, { x: 10, y: 0 });
    drag.nudge("b", 1, { x: 0, y: 10 });
    expect(commits).toEqual([["a", { x: 10, y: 0 }, "g1", 1]]);
    drag.nudge("b", 1, { x: 0, y: -10 });
    drag.flush();
    expect(commits).toHaveLength(1);
    drag.nudge("c", 1, { x: 5, y: 5 });
    drag.cancel();
    drag.flush();
    expect(commits).toHaveLength(1);
  });

  it("a keyboard drag of a ring center sends one object.update with one gesture ID", async () => {
    const host = new FakeCanvasHost();
    host.objects.set("ring-c", ring("ring-c", { x: 360, y: 340 }, 100));
    const sync = new CanvasSync(L, host);
    await sync.start();
    const drag = new KeyboardDrag({
      newGestureId: () => "gst_kbd",
      onOffset: () => {},
      commit: (id, off, gestureId, base) => {
        const o = sync.state.objects[id]!;
        sync.update(id, { x: o.x + off.x, y: o.y + off.y }, { gestureId, baseRevision: base });
      },
      setTimer: () => 0,
      clearTimer: () => {},
    });
    for (const key of ["ArrowLeft", "ArrowLeft", "ArrowDown"]) drag.nudge("ring-c", sync.baseRevision("ring-c"), nudgeFor({ key })!);
    drag.nudge("ring-c", sync.baseRevision("ring-c"), nudgeFor({ key: "ArrowDown", shiftKey: true })!);
    drag.flush();
    await sync.idle();
    expect(host.sent).toEqual([
      { commandId: "cmd_1", kind: "object.update", objectId: "ring-c", expectedRevision: 1, gestureId: "gst_kbd", patch: { x: 260 - 20, y: 240 + 60 } },
    ]);
    // The radius is untouched: only the center moved.
    expect(sync.state.objects["ring-c"]).toMatchObject({ x: 240, y: 300, width: 200, height: 200, revision: 2 });
  });
});

// ---------------------------------------------------------------- Check my answer

const QUESTION: QuestionState = {
  question: {
    id: "q1",
    lessonId: L,
    version: 1,
    kind: "diagram_selection",
    prompt: "Where is the receiver?",
    criteria: { kind: "ring_intersection", ringIds: ["ring-a", "ring-b", "ring-c"], tolerance: 12 },
    author: "tutor",
    turnId: "t1",
    createdAt: "a",
    skill: { id: "q1", label: "Where is the receiver?" },
    hintCount: 2,
    topic: null,
    target: null,
  },
  attempts: [],
  evidence: [],
  status: { status: "unknown", attemptId: null, correctionId: null },
  draft: null,
};

const attemptFor = (cmd: SubmitAnswerCommand, number: number, canvasSequence: number): Attempt => ({
  id: `att_${number}`,
  lessonId: L,
  questionId: cmd.questionId,
  questionVersion: cmd.questionVersion,
  number,
  selected: (cmd.markIds ?? []).map((id) => ({ objectId: id, revision: 1, x: 300, y: 260 })),
  canvasSequence,
  objectRevisions: Object.fromEntries((cmd.markIds ?? []).map((id) => [id, 1])),
  assistance: [],
  result: { status: "correct", correct: true, expected: [{ x: 300, y: 260 }], found: 1, extra: 0, marks: (cmd.markIds ?? []).map(() => true), tolerance: 12, feedback: "Correct." },
  submittedAt: "2026-12-04T10:00:00Z",
  revisionOf: number > 1 ? `att_${number - 1}` : null,
  answer: null,
  sequence: canvasSequence + 1,
});

class FakeAnswerHost implements AnswerTransport, HistoryTransport {
  async tutorUndoPreview(): Promise<never> {
    throw new Error("Unexpected tutor undo preview");
  }
  questionsState: QuestionState[] = [structuredClone(QUESTION)];
  receipts = new Map<string, CommandReceipt<SubmitAnswerResult>>();
  sent: SubmitAnswerCommand[] = [];
  failures: HttpError[] = [];
  sequence = 10;
  atCalls: number[] = [];
  private ids = 0;
  newId() {
    return `cmd_${++this.ids}`;
  }
  async sleep() {}
  async questions(): Promise<LessonQuestions> {
    return { lessonId: L, questions: structuredClone(this.questionsState) };
  }
  async submit(_l: string, cmd: SubmitAnswerCommand): Promise<CommandReceipt<SubmitAnswerResult>> {
    this.sent.push(cmd);
    const fail = this.failures.shift();
    // A network failure after the host committed: the retry must get the same attempt.
    const known = this.receipts.get(cmd.commandId);
    if (!known) {
      const attempt = attemptFor(cmd, this.questionsState[0]!.attempts.length + 1, this.sequence);
      this.sequence += 1;
      this.questionsState[0]!.attempts.push(attempt);
      this.receipts.set(cmd.commandId, { commandId: cmd.commandId, lessonId: L, sequence: this.sequence, result: { attempt } });
    }
    if (fail) throw fail;
    return this.receipts.get(cmd.commandId)!;
  }
  async history(): Promise<CanvasHistory> {
    return {
      lessonId: L,
      latestSequence: this.sequence + 5,
      steps: [2, 6, 10, 14].map((sequence, i) => ({
        gestureId: `g${i}`,
        author: "learner" as const,
        turnId: null,
        action: "edit" as const,
        targetGestureId: null,
        firstSequence: sequence,
        sequence,
        objectIds: [],
        summary: `step ${i}`,
        createdAt: "a",
      })),
      undo: null,
      redo: null,
    };
  }
  async attempt(lessonId: string, id: string) {
    const submitted = this.questionsState[0]!.attempts.find((a) => a.id === id)!;
    return { ...(await this.canvasAt(lessonId, submitted.canvasSequence)), question: QUESTION.question };
  }
  async canvasAt(_l: string, sequence: number): Promise<CanvasAtSequence> {
    this.atCalls.push(sequence);
    return { sequence, objects: [ring("ring-a", { x: 180, y: 170 }, 150)] };
  }
  async command(): Promise<never> {
    throw new Error("not used");
  }
}

describe("Check my answer", () => {
  it("waits for queued canvas edits, then submits the marks on screen once", async () => {
    const host = new FakeAnswerHost();
    let marks = ["m1"];
    let release!: () => void;
    const settled = new Promise<void>((r) => (release = r));
    const store = new AnswerStore(L, host, () => settled);
    await store.refresh();
    const done = store.submit("q1", 1, () => marks);
    // A second press while the first is in flight does nothing.
    expect(await store.submit("q1", 1, () => marks)).toBeNull();
    expect(store.state.submitting).toBe("q1");
    marks = ["m1", "m2"]; // the mark still being placed settles before the submit reads the marks
    release();
    const attempt = await done;
    expect(host.sent).toEqual([{ commandId: "cmd_1", kind: "question.submit", questionId: "q1", questionVersion: 1, markIds: ["m1", "m2"] }]);
    expect(attempt).toMatchObject({ number: 1, result: { status: "correct" } });
    expect(store.state).toMatchObject({ submitting: null, error: null, last: { id: "att_1" } });
    expect(store.current?.attempts.map((a) => a.id)).toEqual(["att_1"]);
  });

  it("a network failure retries with the same command ID: one attempt is recorded", async () => {
    const host = new FakeAnswerHost();
    host.failures = [new HttpError(0, "network", "down"), new HttpError(503, "busy", "busy")];
    const store = new AnswerStore(L, host);
    await store.refresh();
    const attempt = await store.submit("q1", 1, () => ["m1"]);
    expect(host.sent.map((c) => c.commandId)).toEqual(["cmd_1", "cmd_1", "cmd_1"]);
    expect(attempt?.id).toBe("att_1");
    await store.refresh();
    expect(store.current?.attempts).toHaveLength(1);
  });

  it("a refused submit keeps the marks and explains; a changed question asks to re-read", async () => {
    const errors = [new HttpError(409, "question_version_stale", "changed"), ...Array(3).fill(new HttpError(0, "network", "down"))];
    const host: AnswerTransport = {
      questions: async () => ({ lessonId: L, questions: [QUESTION] }),
      submit: async () => {
        throw errors.shift();
      },
      newId: () => "cmd_x",
      sleep: async () => {},
    };
    const store = new AnswerStore(L, host);
    expect(await store.submit("q1", 1, () => [])).toBeNull();
    expect(store.state.error).toMatch(/changed this question/);
    expect(await store.submit("q1", 1, () => [])).toBeNull();
    expect(store.state.error).toMatch(/unreachable\. Your marks are kept/);
    expect(store.state.submitting).toBeNull();
  });

  it("manual Check reuses an unconfirmed receipt after all automatic retries fail", async () => {
    const host = new FakeAnswerHost();
    host.failures = Array.from({ length: 3 }, () => new HttpError(0, "network", "Response lost"));
    const store = new AnswerStore(L, host);
    await store.refresh();
    expect(await store.submit("q1", 1, () => ["m1"])).toBeNull();
    expect(await store.submit("q1", 1, () => ["m1"])).toMatchObject({ id: "att_1" });
    expect(new Set(host.sent.map((command) => command.commandId))).toEqual(new Set(["cmd_1"]));
    expect(host.questionsState[0]?.attempts).toHaveLength(1);
    expect(await store.submit("q1", 1, () => ["m1"])).toMatchObject({ id: "att_2" });
  });

  it("reopening an attempt previews the exact submitted canvas version, read-only, until Return to live", async () => {
    const host = new FakeAnswerHost();
    const history = new HistoryStore(L, host);
    const store = new AnswerStore(L, host, async () => {}, history);
    await store.refresh();
    const attempt = (await store.submit("q1", 1, () => ["m1"]))!;
    expect(attempt.canvasSequence).toBe(10);
    await store.open(attempt);
    expect(host.atCalls).toEqual([10]);
    expect(history.state.preview?.question).toEqual(QUESTION.question);
    expect(history.state.preview).toMatchObject({ sequence: 10, position: 3, loading: false, attempt: { id: "att_1" } });
    expect(history.state.preview?.objects?.map((o) => o.id)).toEqual(["ring-a"]);
    expect(await store.submit("q1", 1, () => ["m1"])).toBeNull();
    expect(await history.undo()).toBe(false);
    expect(await history.redo()).toBe(false);
    expect(history.state.preview?.attempt?.id).toBe(attempt.id);
    expect(host.sent).toHaveLength(1);
    history.returnToLive();
    expect(history.state.preview).toBeNull();
    // Scrubbing is an ordinary preview (no attempt).
    await history.scrubTo(1);
    expect(history.state.preview?.attempt).toBeNull();
  });
});
