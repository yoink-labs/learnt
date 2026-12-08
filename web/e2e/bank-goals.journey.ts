import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import {
  studyDate, type CommandReceipt, type LessonQuestions, type QuestionBank,
  type SaveCardResult, type SharedStudyPlan, type StudyCommand, type StudyCommandResult,
} from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("finds the same saved card by either linked study goal and opens Revisit", async ({ page, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const study = host.origin + "/api/v1/study/commands";
  const headers = { Origin: host.origin };
  const deadline = studyDate("UTC");
  const timing = { deadline, timezone: "UTC", availability: Array(7).fill(90) };
  const ownerTitle = "Platform engineering interview";
  const linkedTitle = "Payments certification";
  const retries = {
    id: "retries", title: "Safe retries and idempotency", skillId: "backend.idempotency",
    description: "Trace a retry after a lost response.", minutes: 30, sourceIndexes: [0],
  };
  const paging = {
    id: "paging", title: "Cursor pagination", skillId: "backend.pagination",
    description: "Walk through page boundaries.", minutes: 25, sourceIndexes: [0],
  };
  const studyCommand = async (command: StudyCommand) => {
    const response = await page.request.post(study, { data: command, headers });
    expect(response.ok(), await response.text()).toBe(true);
    const receipt: CommandReceipt<StudyCommandResult> = await response.json();
    return receipt.result;
  };
  const importGoal = async (title: string, activities: SharedStudyPlan["proposal"]["activities"]) => {
    const share: SharedStudyPlan = {
      format: "learnt.study-plan", version: 1, timeline: { kind: "flexible" },
      target: { title, description: "Practice reliable API requests.", deadline, timezone: timing.timezone },
      proposal: {
        summary: "Practice handling API responses.",
        sources: [{ kind: "official", title: "Stripe API", url: "https://docs.stripe.com/api" }],
        activities,
      },
    };
    return (await studyCommand({ kind: "study.import", commandId: randomUUID(), timing, share })).goalId;
  };
  const start = async (goalId: string, activityId: string) =>
    (await studyCommand({ kind: "study.start", commandId: randomUUID(), goalId, activityId })).sessionLessonId!;
  const saveQuestion = async (lessonId: string, answer: string) => {
    const lesson = `${host.origin}/api/v1/lessons/${lessonId}`;
    const command = async (fields: Record<string, unknown>) => {
      const response = await page.request.post(lesson + "/commands", { data: { commandId: randomUUID(), ...fields }, headers });
      expect(response.ok(), await response.text()).toBe(true);
      return response;
    };
    let question: LessonQuestions["questions"][number]["question"] | undefined;
    await expect.poll(async () => {
      const response = await page.request.get(lesson + "/questions");
      expect(response.ok()).toBe(true);
      const state: LessonQuestions = await response.json();
      question = state.questions[0]?.question;
      return question?.id;
    }).toBeTruthy();
    const { id: questionId, version: questionVersion, prompt } = question!;
    await command({ kind: "question.submit", questionId, questionVersion, answer });
    const receipt: CommandReceipt<SaveCardResult> = await (await command({ kind: "card.save", questionId })).json();
    return { cardId: receipt.result.card.id, prompt };
  };

  await page.goto(host.signIn);
  const owner = await importGoal(ownerTitle, [retries, paging]);
  const linked = await importGoal(linkedTitle, [{ ...retries, id: "charge-retries" }]);
  const sharedLesson = await start(linked, "charge-retries");
  expect(await start(owner, "retries")).toBe(sharedLesson);
  const shared = await saveQuestion(sharedLesson, "2");
  const other = await saveQuestion(await start(owner, "paging"), "5");

  const response = await page.request.get(host.origin + "/api/v1/bank");
  expect(response.ok()).toBe(true);
  const bank: QuestionBank = await response.json();
  expect(bank.cards.map(({ card, goalTitles }) => [card.id, goalTitles])).toEqual([
    [other.cardId, [ownerTitle]],
    [shared.cardId, [linkedTitle, ownerTitle]],
  ]);

  await page.getByRole("link", { name: "Question bank" }).click();
  const filter = page.getByRole("textbox", { name: "Filter cards" });
  const cards = page.getByRole("list", { name: "Saved cards" }).getByRole("listitem").filter({ has: page.getByRole("button", { name: "Revisit" }) });
  const detail = page.getByRole("article", { name: "Saved card" });
  await expect(detail).toContainText(other.prompt);
  await filter.fill(ownerTitle);
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: shared.prompt })).toBeVisible();
  if (proof) await page.waitForTimeout(1100);
  await filter.fill(linkedTitle);
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText(shared.prompt);
  if (proof) await page.waitForTimeout(1100);
  await cards.getByRole("button", { name: "Revisit" }).click();
  await expect(page).toHaveURL(`${host.origin}/#/bank/${shared.cardId}`);
  await expect(detail).toContainText(shared.prompt);
  await expect(detail.getByTestId("first-answer").getByText("“2”", { exact: true })).toBeVisible();
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("goal-filter-revisit.png"), animations: "disabled" });
    await page.waitForTimeout(1400);
  }
});
