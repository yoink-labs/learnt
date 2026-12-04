import type { StudyTargetProgress } from "./learningSettings.ts";
import { errorText } from "./chat.ts";
import { newCommandId, type HostApi } from "./client.ts";

export const STUDY_IDLE_MS = 120_000;
export const STUDY_PULSE_MS = 5_000;

export type StudyTimeUpdate = { client: string } & (
  | { kind: "pulse" | "stop" | "pause" | "resume" }
  | { kind: "correct"; minutes: number; expectedRevision: number }
);

export interface StudyTime {
  activeMs: number;
  goalId: string | null;
  manualPaused: boolean;
  recording: boolean;
  revision: number;
  targetProgress?: StudyTargetProgress;
  tracking?: boolean;
  idleSeconds?: number;
  focusLossSeconds?: number;
}

export type StudyClockView = {
  time: StudyTime | null;
  status: "loading" | "active" | "paused" | "idle" | "unfocused" | "other" | "disconnected" | "disabled";
  error: string | null;
  busy: boolean;
};

export function studyDuration(activeMs: number): string {
  const seconds = Math.floor(activeMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The platform supplies actual focus and input events. The host clocks and persists each interval. */
export class StudyClock {
  private readonly client = newCommandId();
  private focusTimer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly timer: ReturnType<typeof setInterval>;
  private tail = Promise.resolve();
  private pending = 0;
  private focused: boolean;
  private idle = false;
  private disposed = false;
  private lastInput = Date.now();
  private time: StudyTime | null = null;
  private error: string | null = null;
  private disconnected = false;
  private busy = false;

  constructor(
    private readonly api: HostApi,
    private readonly lessonId: string,
    focused: boolean,
    private readonly onChange: (view: StudyClockView) => void,
  ) {
    this.focused = focused;
    this.timer = setInterval(() => this.tick(), STUDY_PULSE_MS);
    if (focused) this.checkIdle();
    this.send(focused ? "pulse" : "stop");
  }

  private publish() {
    if (this.disposed) return;
    const status = this.disconnected ? "disconnected"
      : !this.time ? "loading"
      : this.time.tracking === false ? "disabled"
      : this.time.manualPaused ? "paused"
      : !this.focused ? "unfocused"
      : this.idle ? "idle"
      : this.time.recording ? "active" : "other";
    this.onChange({ time: this.time, status, error: this.error, busy: this.busy });
  }

  private enqueue(action: Omit<Extract<StudyTimeUpdate, { kind: "correct" }>, "client"> |
    { kind: Exclude<StudyTimeUpdate["kind"], "correct"> }) {
    const { kind } = action;
    this.pending += 1;
    const result = this.tail.then(async () => {
      try {
        if (!this.disposed || kind === "stop" || kind === "correct" || kind === "pause" || kind === "resume") {
          const idleSeconds = this.time?.idleSeconds;
          this.time = await this.api.updateStudyTime(this.lessonId, { ...action, client: this.client });
          if (idleSeconds !== this.time.idleSeconds && this.focused && !this.disposed) {
            if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
            this.checkIdle();
          }
        }
        this.disconnected = false;
        if (kind === "correct") this.error = null;
        return true;
      } catch (err) {
        this.error = errorText(err);
        this.disconnected = (err as { status?: number }).status === 0;
        if (kind === "correct" && !this.disconnected) {
          // A different client may have corrected the value since the editor opened.
          const state = await this.api.studyTime(this.lessonId, this.client).catch(() => null);
          if (state) this.time = state;
        }
        return false;
      } finally {
        this.pending -= 1;
        if (kind === "correct" || kind === "pause" || kind === "resume") this.busy = false;
        this.publish();
      }
    });
    this.tail = result.then(() => undefined);
    return result;
  }

  private send(kind: "pulse" | "stop") {
    this.enqueue({ kind });
    this.publish();
  }

  private tick() {
    if ((!this.focused && this.focusTimer === undefined) || this.idle || this.pending || Date.now() - this.lastInput >= this.idleMs) return;
    if (this.disconnected) this.error = null;
    this.send("pulse");
  }

  private get idleMs() { return this.time?.idleSeconds === undefined ? STUDY_IDLE_MS : this.time.idleSeconds * 1000; }

  private checkIdle() {
    const remaining = this.idleMs - (Date.now() - this.lastInput);
    if (remaining > 0) {
      this.idleTimer = setTimeout(() => this.checkIdle(), remaining);
    } else {
      this.idle = true;
      this.send("stop");
    }
  }

  focus(focused: boolean) {
    if (this.disposed || this.focused === focused) return;
    this.focused = focused;
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    if (this.focusTimer !== undefined) clearTimeout(this.focusTimer);
    this.focusTimer = undefined;
    if (focused) {
      this.lastInput = Date.now();
      this.idle = false;
      this.checkIdle();
    }
    const grace = (this.time?.focusLossSeconds ?? 0) * 1000;
    if (!focused && grace && !this.idle) {
      this.focusTimer = setTimeout(() => {
        this.focusTimer = undefined;
        this.send("stop");
      }, grace);
      this.publish();
    } else this.send(focused ? "pulse" : "stop");
  }

  activity() {
    if (!this.focused || this.disposed) return;
    this.lastInput = Date.now();
    if (this.idle) {
      this.idle = false;
      this.checkIdle();
      this.send("pulse");
    }
  }

  pauseOrResume() {
    if (!this.time || this.busy || this.disposed) return;
    this.activity();
    this.busy = true;
    this.error = null;
    this.enqueue({ kind: this.time.manualPaused ? "resume" : "pause" });
    this.publish();
  }

  correct(minutes: number, expectedRevision: number) {
    if (this.busy || this.disposed) return Promise.resolve(false);
    this.busy = true;
    this.error = null;
    const result = this.enqueue({ kind: "correct", minutes, expectedRevision });
    this.publish();
    return result;
  }

  close() {
    this.disposed = true;
    clearInterval(this.timer);
    if (this.focusTimer !== undefined) clearTimeout(this.focusTimer);
    if (this.idleTimer !== undefined) clearTimeout(this.idleTimer);
    this.enqueue({ kind: "stop" });
  }
}

export const STUDY_CLOCK_LABEL = {
  loading: "Opening study timer",
  active: "Active study",
  paused: "Manually paused",
  idle: "Idle · interact to resume",
  unfocused: "Out of focus",
  other: "Study timer active in another window",
  disconnected: "Study timer disconnected",
  disabled: "Time tracking is off",
} satisfies Record<StudyClockView["status"], string>;
