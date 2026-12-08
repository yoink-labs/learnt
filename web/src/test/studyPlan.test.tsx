// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { HttpError, studyDate, type StudyItem, type StudyPlan } from "@learnt/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StudyPage } from "../components/StudyPlan.tsx";

const api = vi.hoisted(() => ({
  studyLibrary: vi.fn(), studyPlan: vi.fn(), studyCommand: vi.fn(), command: vi.fn(), settings: vi.fn(),
}));
vi.mock("../api.ts", () => ({ api }));

let mount: HTMLElement;
let root: Root;
const goalId = "saved-goal";
const today = studyDate("UTC");
const savedPlan: StudyPlan = {
  id: goalId, title: "Backend interview", description: "API integration round", deadline: today,
  timezone: "UTC", availability: Array(7).fill(30), archivedAt: null, revision: 1, today,
  research: "retry", researchError: "Sign in to your provider on this Mac.", researchRecovery: "sign_in",
  proposal: null, items: [], diagnosticLessonId: null, availableMinutes: 30, activeStudyMs: 0,
  reviewIntervals: [], reviews: [],
};

function button(label: string): HTMLButtonElement {
  const element = [...mount.querySelectorAll("button")].find(({ textContent }) => textContent === label);
  expect(element, label).toBeDefined();
  return element!;
}

async function fill(name: string, value: string) {
  const input = mount.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
  const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const click = (element: HTMLElement) => act(async () => { element.click(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.studyLibrary.mockResolvedValue({ active: null, goals: [] });
  api.settings.mockResolvedValue(undefined);
  history.replaceState(null, "", "#/study");
  mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
});

afterEach(async () => {
  await act(async () => root.unmount());
  mount.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("explains missing input and protects a slow create while keeping the same command ID after a lost receipt", async () => {
  const slow = deferred<never>();
  api.studyCommand.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ result: { goalId, revision: 1 } });
  await act(async () => root.render(<StudyPage demo />));
  await fill("title", "Backend interview");
  await fill("description", "API integration round");
  await click(button("Research and build plan"));

  const deadline = mount.querySelector('[name="deadline"]');
  expect(document.activeElement).toBe(deadline);
  expect(deadline?.getAttribute("aria-invalid")).toBe("true");
  expect(mount.querySelector('[role="alert"]')?.textContent).toBe("Choose a deadline today or later.");
  expect(api.studyCommand).not.toHaveBeenCalled();

  await fill("deadline", studyDate(Intl.DateTimeFormat().resolvedOptions().timeZone));
  const submit = button("Research and build plan");
  await act(async () => { submit.click(); submit.click(); });
  expect(api.studyCommand).toHaveBeenCalledTimes(1);
  expect(button("Starting research…").disabled).toBe(true);
  expect(mount.querySelector('[role="status"]')?.textContent).toContain("Saving your goal");

  await act(async () => slow.reject({ code: "network", status: 0 }));
  expect(mount.querySelector('[role="alert"]')?.textContent).toContain("Couldn't reach learnt");
  expect(mount.querySelector<HTMLInputElement>('[name="title"]')?.value).toBe("Backend interview");
  await click(button("Retry starting research"));
  expect(api.studyCommand.mock.calls[1]?.[0]).toEqual(api.studyCommand.mock.calls[0]?.[0]);
  expect(location.hash).toBe(`#/study/${goalId}`);
});

it("shows the provider failure on return, retries once, and announces the saved plan after polling", async () => {
  vi.useFakeTimers();
  history.replaceState(null, "", `#/study/${goalId}`);
  const request = deferred<{ result: { goalId: string; revision: number } }>();
  const working: StudyPlan = { ...savedPlan, research: "working", revision: 2, researchTurnId: "turn2", researchError: null };
  const ready: StudyPlan = {
    ...working, research: "ready", revision: 3, researchTurnId: undefined,
    proposal: { summary: "Practice API retries.", sources: [], activities: [] },
  };
  api.studyPlan.mockResolvedValueOnce(savedPlan).mockResolvedValueOnce(working).mockResolvedValue(ready);
  api.studyCommand.mockReturnValueOnce(request.promise);
  await act(async () => root.render(<StudyPage demo goalId={goalId} />));

  expect(mount.querySelector('[role="alert"]')?.textContent).toBe(savedPlan.researchError);
  expect(mount.querySelector('a[href="#/settings/models"]')).toBeTruthy();
  await click(button("Retry research"));
  expect(mount.querySelector('[role="status"]')?.textContent).toBe("Starting research…");
  expect(api.studyCommand).toHaveBeenCalledTimes(1);
  expect(api.studyCommand).toHaveBeenCalledWith(expect.objectContaining({
    kind: "study.research", goalId, expectedRevision: 1,
  }));

  await act(async () => request.resolve({ result: { goalId, revision: 2 } }));
  expect(mount.querySelector('[role="status"]')?.textContent).toContain("preparing a sourced plan");
  expect(button("Stop research").disabled).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(700));
  expect(mount.querySelector('[role="status"]')?.textContent).toBe("Your study plan is ready.");
  expect(mount.textContent).toContain("Practice API retries.");
  expect(mount.textContent).toContain("Start diagnostic");
  expect(mount.textContent).not.toContain("Stop research");
});

it("uses the saved stop outcome when the stop receipt is lost", async () => {
  history.replaceState(null, "", `#/study/${goalId}`);
  const request = deferred<never>();
  const working: StudyPlan = { ...savedPlan, research: "working", researchTurnId: "turn1", researchError: null };
  const stopped: StudyPlan = { ...savedPlan, researchError: "This research attempt was stopped.", researchRecovery: undefined };
  api.studyPlan.mockResolvedValueOnce(working).mockResolvedValue(stopped);
  api.command.mockReturnValueOnce(request.promise);
  await act(async () => root.render(<StudyPage demo goalId={goalId} />));
  await click(button("Stop research"));

  expect(button("Stop research").disabled).toBe(true);
  expect(api.command).toHaveBeenCalledWith(goalId, expect.objectContaining({ kind: "turn.cancel", turnId: "turn1" }));
  await act(async () => request.reject({ code: "network", status: 0 }));

  expect(mount.querySelector('[role="alert"]')?.textContent).toBe("This research attempt was stopped.");
  expect(mount.textContent).not.toContain("Couldn't reach learnt");
  expect(button("Retry research").disabled).toBe(false);
});

const missedItem: StudyItem = {
  id: "retries", title: "Practice retries", description: "Choose a retry policy.", minutes: 25,
  skillId: "retries", conceptId: "retry policy", sourceIndexes: [], date: "2026-03-08", suggestedDate: "2026-03-10",
  lessonId: null, completed: false, evidence: { status: "unknown", lessonId: null, attemptId: null },
};
const missedPlan: StudyPlan = {
  ...savedPlan, today: "2026-03-09", deadline: "2026-03-14", research: "ready",
  researchError: null, researchRecovery: undefined,
  proposal: { summary: "Practice API retries.", sources: [], activities: [missedItem] }, items: [missedItem],
};

it("blocks repeat acceptance after success through a delayed refresh and read-only retry", async () => {
  const refresh = deferred<StudyPlan>();
  const saved = { ...missedPlan, revision: 2, items: [{ ...missedItem, date: "2026-03-10", suggestedDate: undefined }] };
  api.studyPlan.mockResolvedValueOnce(missedPlan).mockReturnValueOnce(refresh.promise).mockResolvedValue(saved);
  api.studyCommand.mockResolvedValue({ result: { goalId, revision: 2 } });
  await act(async () => root.render(<StudyPage demo goalId={goalId} />));

  await click(button("Accept new date"));
  expect(api.studyPlan).toHaveBeenCalledTimes(2);
  expect(mount.textContent).toContain("Date saved. Waiting for the updated plan.");
  expect(mount.textContent).toContain("Overdue");
  expect(button("Accept new date").disabled).toBe(true);
  expect(mount.querySelector('a[href="#/concepts/retry%20policy"]')?.textContent).toBe("View concept evidence");
  expect(button("Edit duration").disabled).toBe(false);
  await click(button("Accept new date"));
  expect(api.studyCommand).toHaveBeenCalledTimes(1);

  await act(async () => refresh.reject(new Error("Plan unavailable")));
  expect(mount.querySelector('[role="alert"]')?.textContent).toContain("Plan unavailable");
  expect(button("Accept new date").disabled).toBe(true);
  await click(button("Retry"));
  expect(mount.textContent).not.toContain("Overdue");
  expect(mount.textContent).not.toContain("Date saved");
  expect(mount.textContent).not.toContain("Accept new date");
  expect(api.studyCommand).toHaveBeenCalledTimes(1);
});

it("refreshes a stale 409 proposal and waits for explicit acceptance of the revised slot", async () => {
  const refresh = deferred<StudyPlan>();
  const newDate = "2026-03-12";
  const revised = { ...missedPlan, items: [{ ...missedItem, suggestedDate: newDate }] };
  const saved = { ...revised, revision: 2, items: [{ ...missedItem, date: newDate, suggestedDate: undefined }] };
  api.studyPlan.mockResolvedValueOnce(missedPlan).mockReturnValueOnce(refresh.promise).mockResolvedValue(saved);
  api.studyCommand
    .mockRejectedValueOnce(new HttpError(409, "study_slot_unavailable", "Review the current plan."))
    .mockResolvedValueOnce({ result: { goalId, revision: 2 } });
  await act(async () => root.render(<StudyPage demo goalId={goalId} />));

  await click(button("Accept new date"));
  expect(mount.querySelector('[role="alert"]')?.textContent).toBe("Review the current plan.");
  expect(button("Accept new date").disabled).toBe(true);
  await act(async () => refresh.resolve(revised));
  expect(mount.textContent).toContain("Proposed date Mar 12");
  expect(api.studyCommand).toHaveBeenCalledTimes(1);
  await click(button("Accept new date"));
  expect(api.studyCommand).toHaveBeenCalledTimes(2);
  expect(api.studyCommand).toHaveBeenLastCalledWith(expect.objectContaining({
    kind: "study.reschedule", goalId, expectedRevision: missedPlan.revision, activityId: missedItem.id, date: newDate,
  }));
  expect(api.studyCommand.mock.calls[1]?.[0].commandId).not.toBe(api.studyCommand.mock.calls[0]?.[0].commandId);
  expect(mount.textContent).not.toContain("Overdue");
});

it("reconciles a lost reschedule receipt before allowing an explicit same-ID retry", async () => {
  const refresh = deferred<StudyPlan>();
  api.studyPlan.mockResolvedValueOnce(missedPlan).mockReturnValueOnce(refresh.promise)
    .mockResolvedValue({ ...missedPlan, revision: 2, items: [] });
  api.studyCommand.mockRejectedValueOnce(new HttpError(0, "network", "Response lost"))
    .mockResolvedValueOnce({ result: { goalId, revision: 2 } });
  await act(async () => root.render(<StudyPage demo goalId={goalId} />));
  await click(button("Accept new date"));
  expect(button("Accept new date").disabled).toBe(true);
  expect(mount.textContent).not.toContain("Date saved");
  await act(async () => refresh.resolve({ ...missedPlan }));
  expect(api.studyCommand).toHaveBeenCalledTimes(1);
  await click(button("Accept new date"));
  expect(api.studyCommand.mock.calls[1]).toEqual(api.studyCommand.mock.calls[0]);
  expect(mount.textContent).not.toContain("Accept new date");
});
