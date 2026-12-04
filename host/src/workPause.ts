export const WORK_PAUSE_MS = 2_500;

export interface WorkClock {
  now(): number;
  /** Schedule a callback and return its cancellation function. */
  schedule(callback: () => void, delay: number): () => void;
}

export const systemWorkClock: WorkClock = {
  now: () => Date.now(),
  schedule(callback, delay) {
    const timer = setTimeout(callback, delay).unref();
    return () => clearTimeout(timer);
  },
};

/** Each new draft save restarts the quiet interval. A late timer can only review its own revision. */
export class WorkPause {
  private pending = new Map<string, { cancel: () => void }>();

  constructor(private readonly clock: WorkClock) {}

  observe(lessonId: string, onPause: () => void): void {
    this.cancel(lessonId);
    const due = this.clock.now() + WORK_PAUSE_MS;
    const entry = { cancel: () => {} };
    const fire = () => {
      if (this.pending.get(lessonId) !== entry) return;
      const remaining = due - this.clock.now();
      if (remaining > 0) {
        entry.cancel = this.clock.schedule(fire, remaining);
        return;
      }
      this.pending.delete(lessonId);
      onPause();
    };
    this.pending.set(lessonId, entry);
    entry.cancel = this.clock.schedule(fire, WORK_PAUSE_MS);
  }

  has(lessonId: string): boolean {
    return this.pending.has(lessonId);
  }

  cancel(lessonId: string): void {
    this.pending.get(lessonId)?.cancel();
    this.pending.delete(lessonId);
  }

  close(): void {
    for (const lessonId of this.pending.keys()) this.cancel(lessonId);
  }
}
