import type { TutorErrorPayload, TurnEvent, TurnStream, TurnTerminalEvent } from "./contract.ts";
import { bridgeError, classifyMessage, fromRuntimeErrorEvent, fromSdkError } from "./errors.ts";
import type { SdkEnvelope, SdkThreadLike } from "./sdk.ts";

export type TurnRecorderOptions = {
  thread: Pick<SdkThreadLike, "on" | "interrupt">;
  provider: string | null;
  model: string | null;
  /** After `cancel()`, end the stream as cancelled if the runtime stays silent this long. */
  cancelGraceMs?: number;
  /** After a terminal `status`, wait this long for the matching `done`. */
  doneGraceMs?: number;
};

/**
 * Turns the SDK's per-thread envelope stream into one turn's `TurnEvent`s.
 *
 * Subscribe (construct) BEFORE `thread.send()` so no early event is missed.
 * The runtime sends each event on both the `event` and `status` channels;
 * this listens on `event` only. The first `user_message` / `status: started`
 * with a turn id binds the recorder to that turn; other turns are ignored.
 */
export class TurnRecorder implements TurnStream {
  readonly outcome: Promise<TurnTerminalEvent>;

  private turnId: string | null = null;
  private started = false;
  private text = "";
  private lastError: TutorErrorPayload | null = null;
  private cancelRequested = false;
  private finished = false;
  private queue: TurnEvent[] = [];
  private waiters: Array<(r: IteratorResult<TurnEvent>) => void> = [];
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly unsubscribe: () => void;
  private resolveOutcome!: (e: TurnTerminalEvent) => void;

  constructor(private readonly opts: TurnRecorderOptions) {
    this.outcome = new Promise((resolve) => {
      this.resolveOutcome = resolve;
    });
    this.unsubscribe = opts.thread.on("event", (envelope) => this.handle(envelope));
  }

  get currentTurnId(): string | null {
    return this.turnId;
  }

  /** End the stream because the send itself failed. */
  abort(err: unknown): void {
    this.finish({
      type: "turn.failed",
      turnId: this.turnId,
      partialText: this.text,
      error: fromSdkError(err, this.ctx()).payload,
    });
  }

  async cancel(): Promise<void> {
    if (this.finished || this.cancelRequested) return;
    this.cancelRequested = true;
    const fallback = this.later(this.opts.cancelGraceMs ?? 10_000, () =>
      this.finish({ type: "turn.cancelled", turnId: this.turnId, partialText: this.text }),
    );
    try {
      await this.opts.thread.interrupt();
    } catch (err) {
      const error = fromSdkError(err, this.ctx());
      // The turn may have ended between our check and the interrupt.
      if (error.code === "invalid_request" || error.code === "disposed") return;
      clearTimeout(fallback);
      this.timers.delete(fallback);
      this.cancelRequested = false;
      throw error;
    }
  }

  handle(envelope: SdkEnvelope): void {
    if (this.finished) return;
    const event = envelope.event as Record<string, unknown> & { type: string };
    const eventTurn = typeof event.turnId === "string" ? event.turnId : null;

    if (event.type === "status" && event.synthetic === true && event.turnStatus === "failed") {
      const message = typeof event.message === "string" ? event.message : "The DAEX runtime stopped.";
      this.fail(bridgeError("runtime_disconnected", message, { ...this.ctx(), upstream: "runtime_lost" }).payload);
      return;
    }
    if (event.type === "session_meta_updated" && this.turnId) {
      const limit = event.usageLimitResume as { turnId?: string; resetAt?: string | null } | null;
      if (limit?.turnId === this.turnId) {
        const error = bridgeError("rate_limited", "The provider reached its usage limit.", this.ctx());
        if (limit.resetAt && Number.isFinite(Date.parse(limit.resetAt))) error.payload.resetAt = limit.resetAt;
        this.fail(error.payload);
        // DAEX can leave the limited conversation paused. Once the host has
        // the limit, release that turn rather than letting it resume later.
        void this.opts.thread.interrupt().catch(() => {});
      }
      return;
    }
    if (!eventTurn) return;
    if (this.turnId === null) {
      if (event.type !== "user_message" && !(event.type === "status" && event.turnStatus === "started")) return;
      this.turnId = eventTurn;
    }
    if (eventTurn !== this.turnId) return;

    switch (event.type) {
      case "status":
        if (event.turnStatus === "started") this.markStarted();
        else if (event.turnStatus === "completed" || event.turnStatus === "interrupted" || event.turnStatus === "failed") {
          const status = event.turnStatus;
          // `done` normally follows immediately; do not hang if it never comes.
          this.later(this.opts.doneGraceMs ?? 3_000, () =>
            this.terminal(status, event),
          );
        }
        return;
      case "text": {
        const text = typeof event.text === "string" ? event.text : "";
        if (!text) return;
        this.markStarted();
        this.text += text;
        this.push({
          type: "turn.delta",
          turnId: this.turnId,
          messageId: typeof event.messageId === "string" ? event.messageId : null,
          text,
        });
        return;
      }
      case "error":
        this.lastError = fromRuntimeErrorEvent(event, this.ctx()).payload;
        return;
      case "done": {
        const status = event.status === "completed" || event.status === "interrupted" ? event.status : "failed";
        this.terminal(status, event);
        return;
      }
      default:
        return;
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<TurnEvent> {
    return {
      next: () => {
        const queued = this.queue.shift();
        if (queued) return Promise.resolve({ value: queued, done: false });
        if (this.finished) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
      return: async () => ({ value: undefined, done: true }),
    };
  }

  private terminal(status: "completed" | "interrupted" | "failed", event: Record<string, unknown>): void {
    if (status === "completed") {
      const usage = event.usage as { inputTokens?: number | null; outputTokens?: number | null } | undefined;
      this.finish({
        type: "turn.completed",
        turnId: this.turnId as string,
        text: this.text,
        model: typeof event.modelId === "string" ? event.modelId : (this.opts.model ?? null),
        usage: usage ? { inputTokens: usage.inputTokens ?? null, outputTokens: usage.outputTokens ?? null } : null,
      });
      return;
    }
    const limit = this.lastError?.code === "rate_limited" || this.lastError?.code === "budget_exceeded";
    if (this.cancelRequested || (status === "interrupted" && !limit)) {
      this.finish({ type: "turn.cancelled", turnId: this.turnId, partialText: this.text });
      return;
    }
    this.fail(this.lastError ?? this.inferFailure());
  }

  /** A failed turn with no `error` event: the reason is the turn's own text. */
  private inferFailure(): TutorErrorPayload {
    const message = this.text.trim() || "The provider ended the turn without a reply.";
    return bridgeError(classifyMessage(message) ?? "provider_error", message, {
      ...this.ctx(),
      upstream: "turn_failed",
    }).payload;
  }

  private fail(error: TutorErrorPayload): void {
    this.finish({ type: "turn.failed", turnId: this.turnId, partialText: this.text, error });
  }

  private markStarted(): void {
    if (this.started || !this.turnId) return;
    this.started = true;
    this.push({ type: "turn.started", turnId: this.turnId });
  }

  private push(event: TurnEvent): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: event, done: false });
    else this.queue.push(event);
  }

  private finish(event: TurnTerminalEvent): void {
    if (this.finished) return;
    this.push(event);
    this.finished = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.unsubscribe();
    this.resolveOutcome(event);
    for (const waiter of this.waiters.splice(0)) waiter({ value: undefined, done: true });
  }

  private later(ms: number, fn: () => void): ReturnType<typeof setTimeout> {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
    return t;
  }

  private ctx() {
    return { provider: this.opts.provider, model: this.opts.model };
  }
}
