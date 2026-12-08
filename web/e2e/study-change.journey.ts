import { expect } from "@playwright/test";
import { newCommandId, type LessonSnapshot, type SharedStudyPlan, type StudyPlan } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test.use({ deviceScaleFactor: 2 });

test("previews, dismisses, and revision-checks a plan change from a practice conversation", async ({ page, host }, testInfo) => {
  const today = "2026-01-05";
  const tomorrow = "2026-01-06";
  const extendedDeadline = "2026-01-07";
  await host.setClock(new Date(`${today}T12:00:00Z`));
  const title = "Backend API interview practice";
  const timing = { deadline: tomorrow, timezone: "UTC", availability: Array<number>(7).fill(30) };
  const share: SharedStudyPlan = {
    format: "learnt.study-plan", version: 1, timeline: { kind: "flexible" },
    target: { title, description: "Practice reliable API requests.", deadline: tomorrow, timezone: "UTC" },
    proposal: {
      summary: "Learn safe retries, then apply them in an integration drill.",
      sources: [{ kind: "official", title: "Stripe API · Idempotent requests", url: "https://docs.stripe.com/api/idempotent_requests" }],
      activities: [
        { id: "retries", title: "Safe retries and idempotency", description: "Handle a lost response without charging twice.",
          skillId: "backend.idempotency", minutes: 30, sourceIndexes: [0] },
        { id: "integration", title: "API integration drill", description: "Apply safe retries to a payment API.",
          skillId: "backend.integration", minutes: 45, sourceIndexes: [0], prerequisiteIds: ["retries"] },
      ],
    },
  };
  await page.goto(host.signIn);
  const root = `${host.origin}/api/v1`;
  async function command(path: string, data: object) {
    const response = await page.request.post(`${root}${path}/commands`, {
      headers: { Origin: host.origin }, data: { commandId: newCommandId(), ...data },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).result;
  }
  const { goalId } = await command("/study", { kind: "study.import", share, timing });
  const { sessionLessonId } = await command("/study", { kind: "study.start", goalId, activityId: "retries" });
  const lessonPath = `/lessons/${sessionLessonId}`;
  async function readPlan() {
    const { revision, items, proposal }: StudyPlan = await (await page.request.get(`${root}/study/${goalId}`)).json();
    return { revision, items, proposal };
  }
  const initial = await readPlan();
  expect(initial.items[1]).toMatchObject({ minutes: 45, date: null, lessonId: null });
  await page.goto(`${host.origin}/#${lessonPath}`);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await page.getByRole("button", { name: "Practice freeform", exact: true }).click();
  const preview = page.getByRole("region", { name: "Proposed plan change" });
  const feedback = "The practice examples feel too long. Please limit the API integration drill to 20 minutes.";
  async function suggest(date = tomorrow) {
    await message.fill(feedback);
    await message.press("Enter");
    await expect(preview).toContainText(title);
    await expect(preview).toContainText("API integration drill · 45 min → 20 min");
    await expect(preview.getByRole("list", { name: "Schedule impact" })).toContainText(`Unscheduled → ${date}`);
  }
  const proof = process.env.LEARNT_E2E_PROOF === "1";

  await test.step("Preview the goal, activity, and schedule without editing the plan", async () => {
    await suggest();
    await expect(preview).toContainText(`Safe retries and idempotency · ${tomorrow} → ${today}`);
    expect(await readPlan()).toEqual(initial);
    await page.reload();
    await expect(preview).toBeVisible();
  });

  await test.step("Dismiss and reload with the original plan intact", async () => {
    await preview.getByRole("button", { name: "Dismiss", exact: true }).click();
    await expect(preview).toHaveCount(0);
    expect(await readPlan()).toEqual(initial);
    await page.reload();
    await expect(page.getByTestId("tutor-message")).toHaveCount(2);
    await expect(preview).toHaveCount(0);
  });

  await test.step("Decline a stale edit and direct the learner to the current plan", async () => {
    await suggest();
    await command("/study", { kind: "study.edit", goalId, expectedRevision: initial.revision,
      timing: { ...timing, deadline: extendedDeadline } });
    const current = await readPlan();
    await preview.getByRole("button", { name: "Apply change" }).click();
    const review = page.getByRole("link", { name: "Review current plan" });
    await expect(review).toHaveAttribute("href", `#/study/${goalId}`);
    expect(await readPlan()).toEqual(current);
    if (proof) await review.locator("../..").screenshot({ path: testInfo.outputPath("stale-plan-preview.png"), animations: "disabled" });
  });

  await test.step("Apply the reviewed duration exactly once and open the refitted plan", async () => {
    await suggest(extendedDeadline);
    await expect(preview).toContainText(`Safe retries and idempotency · ${extendedDeadline} → ${tomorrow}`);
    if (proof) await preview.locator("..").screenshot({ path: testInfo.outputPath("lesson-plan-preview.png"), animations: "disabled" });
    const current = await readPlan();
    await preview.getByRole("button", { name: "Apply change" }).click();
    const applied = page.getByRole("status").filter({ hasText: "Plan change applied." });
    await expect(applied).toBeVisible();
    const saved = await readPlan();
    expect(saved.revision).toBe(current.revision + 1);
    expect(saved.items).toEqual([{ ...current.items[0], date: tomorrow }, { ...current.items[1], minutes: 20, date: extendedDeadline }]);
    const snapshot: LessonSnapshot = await (await page.request.get(`${root}${lessonPath}/snapshot`)).json();
    const proposal = snapshot.studyChanges?.at(-1);
    expect(snapshot.studyChanges?.map(({ status }) => status)).toEqual(["dismissed", "stale", "applied"]);
    expect(await command(lessonPath, { kind: "study.change_decide", proposalId: proposal?.id, decision: "accept" })).toEqual({ status: "applied" });
    expect(await readPlan()).toEqual(saved);
    await applied.getByRole("link", { name: "Open study plan" }).click();
    const scheduled = page.locator("section").filter({ has: page.getByRole("heading", { name: "Scheduled sessions" }) });
    await expect(scheduled.locator(".study-row").filter({ hasText: "API integration drill" })).toContainText("Jan 7 · 20 min");
    if (proof) await scheduled.screenshot({
      path: testInfo.outputPath("applied-plan-change.png"), animations: "disabled",
    });
  });
});
