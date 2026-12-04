import type { AssetStore } from "./assets.ts";
/**
 * Runs tutor turns through the in-process adapter and commits their outcome.
 *
 * Deltas are transient: they go to subscribers only. The committed tutor message
 * (turn.completed) replaces the streaming preview on clients.
 */
import type { BridgeErrorBody, CanvasObject, LessonEvent, TutorCanvasContext, TutorLearnerContext, ObjectCommand, ObjectCommandResult, OpenQuestionCommand, OpenQuestionResult, ServerFrame } from "@learnt/protocol";
import {
  AdapterError,
  type TurnSink,
  type TutorAdapter,
  type TutorCanvasCommand,
  type TutorCanvasOutcome,
  type TutorQuestionCommand,
  type TutorQuestionOutcome,
  type TutorToolCall,
  type TutorToolOutcome,
} from "@learnt/bridge";
import { resolveSelection, type CanvasStore } from "./canvas.ts";
import type { StudyStore } from "./study.ts";
import { runClassroomTool } from "./classroomTools.ts";
import type { QuestionStore } from "./questions.ts";
import type { ObservationStore } from "./observations.ts";
import { InvalidPayload } from "./protocol.ts";
import { CommandRejected, newId } from "./store.ts";
import type { EventBus } from "./bus.ts";
import type { Store } from "./store.ts";

interface Live {
  lessonId: string;
  threadId: string | null;
  abort: AbortController;
  idleTimer?: NodeJS.Timeout;
  index: number;
  text: string;
  chunks: Map<number, string>;
  baseline?: Map<string, number>;
}

const errorBody = (err: unknown): BridgeErrorBody =>
  err instanceof AdapterError
    ? err.toBody()
    : { code: "internal", message: err instanceof Error ? err.message : String(err), recoverable: true };

/** Bound on opening a thread, as the old bridge bounded its requests. */
export const OPEN_TIMEOUT_MS = 30_000;
/** How long shutdown waits for turns still opening a thread. */
const CLOSE_GRACE_MS = 2_000;

class Aborted extends Error {}

function deadline<T>(promise: Promise<T>, ms: number, error: () => Error, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(new Aborted());
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(error()), ms);
    timer.unref?.();
    if (signal) {
      onAbort = () => reject(new Aborted());
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  });
}

export class TurnService {
  /** lesson ID → adapter thread ID (this process only). */
  private threads = new Map<string, string>();
  private baselines = new Map<string, Map<string, number>>();
  /** turn ID → streaming state. */
  private live = new Map<string, Live>();
  private tasks = new Set<Promise<void>>();
  private closed = false;
  /** Set by the host so tutor turns can edit the canvas. */
  canvas: CanvasStore | null = null;
  assets: AssetStore | null = null;
  /** Set by the host so tutor turns can ask structured questions. */
  questions: QuestionStore | null = null;
  /** Set by the host so turns get the learner context and can record observations (S12). */
  observations: ObservationStore | null = null;

  constructor(
    private readonly store: Store,
    private readonly bus: EventBus,
    readonly adapter: TutorAdapter,
    private readonly openTimeoutMs = OPEN_TIMEOUT_MS,
    private readonly idleTimeoutMs = 5 * 60_000,
  ) {}

  private settle(turnId: string, events: LessonEvent[]): void {
    const live = this.live.get(turnId);
    clearTimeout(live?.idleTimer);
    live?.abort.abort();
    this.live.delete(turnId);
    this.bus.publish(events);
  }

  private async thread(lessonId: string, turnId: string, signal: AbortSignal): Promise<string> {
    const cached = this.threads.get(lessonId);
    if (cached !== undefined) return cached;
    const opened = await deadline(
      this.adapter.openThread({ lessonId, model: null, history: this.store.history(lessonId, turnId), signal }),
      this.openTimeoutMs,
      () => new AdapterError("tutor_timeout", "The tutor did not open the lesson in time.", true),
      signal,
    );
    // A turn cancelled while opening must not replace a thread a later turn opened meanwhile.
    if (!this.live.has(turnId)) return String(opened.threadId);
    const current = this.threads.get(lessonId);
    if (current !== undefined) return current;
    this.threads.set(lessonId, String(opened.threadId));
    return String(opened.threadId);
  }

  /** Register the turn synchronously before starting so an immediate cancel sees it. */
  study?: StudyStore;

  startTurn(lessonId: string, turnId: string, text: string): void {
    this.live.set(turnId, { lessonId, threadId: null, abort: new AbortController(), index: -1, text: "", chunks: new Map() });
    const task = this.run(lessonId, turnId, text);
    this.tasks.add(task);
    void task.finally(() => this.tasks.delete(task));
  }

  private async run(lessonId: string, turnId: string, text: string): Promise<void> {
    const live = this.live.get(turnId);
    if (!live) return;
    try {
      const threadId = await this.thread(lessonId, turnId, live.abort.signal);
      if (this.closed || !this.live.has(turnId)) return; // cancelled while opening
      live.threadId = threadId;
      live.idleTimer = setTimeout(() => this.guard(() => {
        const error = new AdapterError("tutor_timeout", "The tutor stopped responding.", true, "retry");
        this.settle(turnId, this.store.failTurn(turnId, error.toBody()));
        this.stopAdapterTurn(threadId, turnId);
      }), this.idleTimeoutMs).unref();
      // The sink owns streaming completion. A pending send acknowledgement must
      // not retain a shutdown task or hide a later rejection.
      const context = this.canvasContext(live, turnId, threadId);
      // What the tutor builds on this turn (S12): retrieved after the learner's message committed.
      const learner = this.learnerContext(lessonId);
      const study = this.study?.turnContext(lessonId, this.store.learnerMessage(turnId).id);
      void Promise.resolve(this.adapter.send({ threadId, turnId, text, ...(context ? { context } : {}), learner, study }, this.sinkFor(turnId)))
        .catch((err: unknown) => this.guard(() => {
          if (this.live.has(turnId)) this.settle(turnId, this.store.failTurn(turnId, errorBody(err)));
        }));
    } catch (err) {
      if (this.closed || err instanceof Aborted) return;
      if (!(err instanceof AdapterError)) console.error(`[learnt] turn ${turnId} crashed`, err);
      else console.warn(`[learnt] turn ${turnId} failed: ${err.message}`);
      // Never leave a turn streaming because of an adapter or host bug.
      this.guard(() => this.settle(turnId, this.store.failTurn(turnId, errorBody(err))));
    }
  }

  /** The turn is already interrupted in the store; drop live state now and stop the adapter if started. */
  cancelTurn(turnId: string): void {
    const live = this.live.get(turnId);
    this.live.delete(turnId);
    clearTimeout(live?.idleTimer);
    live?.abort.abort();
    if (live?.threadId != null) this.stopAdapterTurn(live.threadId, turnId);
  }

  private stopAdapterTurn(threadId: string, turnId: string): void {
    try {
      this.adapter.cancel({ threadId, turnId });
    } catch (err) {
      console.info(`[learnt] adapter cancel for ${turnId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Adapter output for one turn. Output after the turn settled (or after Stop) is ignored. */
  sinkFor(turnId: string): TurnSink {
    return {
      delta: (index, text) => this.guard(() => this.onDelta(turnId, index, text)),
      completed: (text, model) => this.guard(() => {
        const live = this.live.get(turnId);
        const events = this.store.completeTurn(turnId, text, model);
        if (events.length && live?.threadId && live.baseline) this.baselines.set(live.threadId, live.baseline);
        this.settle(turnId, events);
      }),
      cancelled: () => this.guard(() => this.settle(turnId, this.store.interruptTurn(turnId, "cancelled"))),
      error: (error) => this.guard(() => this.settle(turnId, this.store.failTurn(turnId, error))),
      tool: (call) => this.classroomTool(turnId, call),
      canvas: (command) => this.tutorEdit(turnId, command),
      question: (command) => this.tutorQuestion(turnId, command),
    };
  }

  /** The learner context for a turn (S12); null (and logged) if it can't be read, so a turn never fails on it. */
  learnerContext(lessonId: string): TutorLearnerContext | null {
    if (!this.observations) return null;
    try {
      return this.observations.context(lessonId);
    } catch (err) {
      console.error(`[learnt] learner context for ${lessonId} failed`, err);
      return null;
    }
  }

  private canvasContext(live: Live, turnId: string, threadId: string): TutorCanvasContext | undefined {
    if (!this.canvas) return;
    const selection = this.store.learnerMessage(turnId).selection;
    const resolved = selection ? resolveSelection(this.store, live.lessonId, selection) : null;
    const baseline = this.baselines.get(threadId);
    const current = this.canvas.objects(live.lessonId, true);
    const changes = current.filter((o: CanvasObject) =>
      (baseline?.has(o.id) || !o.deleted) && baseline?.get(o.id) !== o.revision
      && !(o.id === resolved?.selectedObject?.id && o.revision === resolved.selectedObject.revision),
    );
    live.baseline = new Map(current.filter((o) => !o.deleted || baseline?.has(o.id)).map((o) => [o.id, o.revision]));
    const exercise = this.questions?.tutorExercise(live.lessonId);
    if (!resolved && !changes.length && !exercise) return;
    return {
      ...(exercise ? { exercise } : {}),
      selection: resolved?.attachment ?? null,
      selectedObject: resolved?.selectedObject ?? null,
      ...(resolved?.passage ? { passage: resolved.passage } : {}),
      changes,
    };
  }

  private classroomTool(turnId: string, call: TutorToolCall): TutorToolOutcome {
    const live = this.live.get(turnId);
    if (this.closed || !live || !this.canvas) return { ok: false, code: "turn_ended", message: "This turn has ended." };
    try {
      const { result, events } = runClassroomTool(this.canvas, live.lessonId, turnId, call, this.questions, this.observations, this.study);
      this.bus.publish(events);
      live.idleTimer?.refresh();
      if (call.name === "read_photo" && result.ok && this.assets && this.adapter.name !== "demo") {
        const asset = this.assets.get((result.value as { assetHash: string }).assetHash);
        const image = this.assets.preview(asset);
        return { ok: true, value: "Selected photo", image };
      }
      return result;
    } catch (error) {
      if (error instanceof CommandRejected) return { ok: false, code: error.code, message: error.message };
      throw error;
    }
  }

  /** A tutor canvas edit: the learner's command handler with the author derived from this turn. */
  private tutorEdit(turnId: string, command: TutorCanvasCommand): TutorCanvasOutcome {
    const live = this.live.get(turnId);
    if (this.closed || !live || !this.canvas) return { ok: false, code: "turn_ended", message: "This turn can no longer edit the canvas." };
    try {
      const cmd = { ...command, commandId: command.commandId ?? newId("tcmd") } as ObjectCommand;
      const outcome = this.canvas.apply(live.lessonId, cmd, { author: "tutor", turnId });
      this.bus.publish(outcome.events); // after commit
      live.idleTimer?.refresh();
      return { ok: true, object: (outcome.receipt.result as unknown as ObjectCommandResult).object };
    } catch (err) {
      if (err instanceof CommandRejected) return { ok: false, code: err.code, message: err.message };
      if (err instanceof InvalidPayload) return { ok: false, code: "bad_request", message: err.message };
      throw err;
    }
  }

  /** A tutor question: the same handler and checks as any lesson command, authored by this turn. */
  private tutorQuestion(turnId: string, command: TutorQuestionCommand): TutorQuestionOutcome {
    const live = this.live.get(turnId);
    if (this.closed || !live || !this.questions) return { ok: false, code: "turn_ended", message: "This turn can no longer ask a question." };
    try {
      const cmd: OpenQuestionCommand = { ...command, kind: "question.open", commandId: command.commandId ?? newId("tcmd") };
      const outcome = this.questions.apply(live.lessonId, cmd, { author: "tutor", turnId });
      this.bus.publish(outcome.events); // after commit
      live.idleTimer?.refresh();
      return { ok: true, question: (outcome.receipt.result as unknown as OpenQuestionResult).question };
    } catch (err) {
      if (err instanceof CommandRejected) return { ok: false, code: err.code, message: err.message };
      if (err instanceof InvalidPayload) return { ok: false, code: "bad_request", message: err.message };
      throw err;
    }
  }

  /** Adapter callbacks run on the adapter's timers: a host error must be logged, not crash the process. */
  private guard(fn: () => void): void {
    if (this.closed) return;
    try {
      fn();
    } catch (err) {
      console.error("[learnt] handling tutor output failed", err);
    }
  }

  private onDelta(turnId: string, index: number, text: string): void {
    const live = this.live.get(turnId);
    if (!live) return; // cancelled or settled: block later output from that turn
    if (live.chunks.has(index)) return;
    live.idleTimer?.refresh();
    live.chunks.set(index, String(text));
    // Only extend the preview over a contiguous prefix of chunks.
    const prev = live.index;
    while (live.chunks.has(live.index + 1)) {
      live.index += 1;
      live.text += live.chunks.get(live.index);
    }
    if (live.index > prev) {
      this.bus.publishFrame(live.lessonId, {
        kind: "delta",
        lessonId: live.lessonId,
        turnId,
        index: live.index,
        text: live.text,
      });
    }
  }

  /** Current previews, so a client that subscribes mid-stream catches up. */
  provisionalFrames(lessonId: string): ServerFrame[] {
    const frames: ServerFrame[] = [];
    for (const [turnId, live] of this.live) {
      if (live.lessonId === lessonId && live.index >= 0) {
        frames.push({ kind: "delta", lessonId, turnId, index: live.index, text: live.text });
      }
    }
    return frames;
  }

  /**
   * Host shutdown: stop in-flight adapter turns and ignore their output. The
   * turns stay streaming in the library and are marked interrupted on the next start.
   */
  async close(): Promise<void> {
    this.closed = true;
    for (const [turnId, live] of this.live) {
      clearTimeout(live.idleTimer);
      live.abort.abort();
      if (live.threadId != null) this.stopAdapterTurn(live.threadId, turnId);
    }
    this.live.clear();
    await deadline(Promise.allSettled([...this.tasks]), CLOSE_GRACE_MS, () => new Error("close")).catch(() => {});
  }
}
