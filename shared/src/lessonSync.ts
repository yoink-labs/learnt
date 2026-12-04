/**
 * One lesson's snapshot + event stream, without React or a socket, so the
 * reconnect rules are testable. openLessonFeed (client.ts) drives it from a WebSocket for web and the Mac client.
 *
 *  - load(snapshot) starts (or restarts) from a consistent snapshot.
 *  - subscribeFrame() asks for everything after the last applied sequence, so
 *    a reconnect replays exactly what was missed.
 *  - receive(frame) applies replayed/live events (already-applied sequences
 *    are ignored) and transient deltas (full text so far, newest index wins).
 *    A gap or a host reset asks for a snapshot reload.
 */
import type { ClientFrame, LessonSnapshot, ServerFrame } from "./host.ts";
import { applyFrame, fromSnapshot, type LessonViewState } from "./reconcile.ts";

export class LessonSync {
  private current: LessonViewState | null = null;

  constructor(readonly lessonId: string) {}

  get state(): LessonViewState | null {
    return this.current;
  }

  load(snapshot: LessonSnapshot): LessonViewState {
    const next = fromSnapshot(snapshot);
    // Keep a preview that is still streaming: the snapshot never carries deltas,
    // and the host resends the latest one after subscribe anyway.
    if (this.current) {
      for (const [turnId, p] of Object.entries(this.current.provisional)) {
        if (next.turns[turnId]?.status === "streaming") next.provisional[turnId] = p;
      }
    }
    this.current = next;
    return next;
  }

  subscribeFrame(): ClientFrame {
    return { kind: "subscribe", lessonId: this.lessonId, afterSequence: this.current?.sequence ?? 0 };
  }

  /** Apply a host frame. `reload` means: fetch the snapshot again, then resubscribe. */
  receive(frame: ServerFrame): { state: LessonViewState | null; changed: boolean; reload: boolean } {
    const prev = this.current;
    if (!prev) return { state: null, changed: false, reload: false };
    const next = applyFrame(prev, frame);
    this.current = next;
    return { state: next, changed: next !== prev, reload: next.needsSnapshot };
  }
}
