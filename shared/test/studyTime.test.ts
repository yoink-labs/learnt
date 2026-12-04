import { expect, it, vi } from "vitest";
import { STUDY_IDLE_MS, StudyClock, type StudyClockView, type StudyTimeUpdate } from "../src/studyTime.ts";

it("automatically recovers from idle and focus loss while preserving a manual pause", async () => {
  vi.useFakeTimers();
  const actions: string[] = [];
  let manualPaused = false;
  let status: StudyClockView["status"] | undefined;
  const updateStudyTime = async (_: string, { kind }: StudyTimeUpdate) => {
    actions.push(kind);
    if (kind === "pause" || kind === "resume") manualPaused = kind === "pause";
    return { activeMs: 0, goalId: null, manualPaused, recording: kind !== "stop" && !manualPaused, revision: 0 };
  };
  const clock = new StudyClock({ updateStudyTime } as ConstructorParameters<typeof StudyClock>[0], "lesson", true,
    (view) => { status = view.status; });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toBe("active");
    await vi.advanceTimersByTimeAsync(STUDY_IDLE_MS);
    expect(status).toBe("idle");
    expect(actions.at(-1)).toBe("stop");
    clock.activity();
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toBe("active");
    clock.focus(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toBe("unfocused");
    clock.focus(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toBe("active");
    clock.pauseOrResume();
    await vi.advanceTimersByTimeAsync(0);
    clock.focus(false);
    clock.focus(true);
    clock.activity();
    await vi.advanceTimersByTimeAsync(STUDY_IDLE_MS);
    expect(status).toBe("paused");
    clock.pauseOrResume();
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toBe("active");
  } finally {
    clock.close();
    await vi.advanceTimersByTimeAsync(0);
    vi.useRealTimers();
  }
});
