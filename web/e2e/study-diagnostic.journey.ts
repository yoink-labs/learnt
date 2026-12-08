import { expect } from "@playwright/test";
import type { LessonQuestions } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("resumes a goal diagnostic and keeps its evidence after finishing early", async ({ page, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  if (proof) test.setTimeout(120_000);
  const title = "Backend API interview";
  await page.goto(host.signIn);
  await page.getByRole("link", { name: "Study plan", exact: true }).click();
  await page.getByRole("textbox", { name: "Goal", exact: true }).fill(title);
  await page.getByRole("textbox", { name: "Role or interview details" }).fill("Practice safe retries and cursor pagination.");
  await page.getByLabel("Deadline").fill(new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10));
  await page.getByRole("spinbutton", { name: "Mon minutes" }).fill("150");
  await page.getByRole("button", { name: "Research and build plan" }).click();
  await host.finishResearch(1, "succeed");

  const start = page.getByRole("button", { name: "Start diagnostic" });
  await expect(start).toBeVisible();
  if (proof) await page.waitForTimeout(1000);
  await start.click();
  await expect(page.getByText(/You submit one charge request/).last()).toBeVisible();
  const card = page.getByRole("region", { name: "Question", exact: true });
  await expect(card).toContainText("Question 1 of 2");
  if (proof) await page.waitForTimeout(1000);
  await card.getByRole("textbox", { name: "Your answer" }).fill("1");
  await card.getByRole("button", { name: "Check my answer" }).click();
  await expect(card).toContainText("Question 2 of 2");

  // A saved selection of the answered question must not override resuming the diagnostic.
  await card.getByTestId("question-step").first().click();
  await expect(card.getByTestId("answer-result")).toContainText("Correct");
  if (proof) await page.waitForTimeout(1000);
  const studyPlan = page.getByRole("link", { name: "Back to study plan" });
  await studyPlan.click();
  await page.getByRole("link", { name: "Resume diagnostic" }).click();
  await expect(card).toContainText("Question 2 of 2");
  await expect(card).toContainText("An API has 53 records");
  await expect(card.getByRole("textbox", { name: "Your answer" })).toHaveValue("");
  if (proof) await page.waitForTimeout(1000);

  await page.getByRole("button", { name: "Finish early" }).click();
  await expect(page.getByText("Unanswered skills stay untested", { exact: false })).toBeVisible();
  if (proof) await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Finish diagnostic" }).click();
  await expect(page.getByRole("region", { name: "Goal diagnostic" })).toContainText("Diagnostic finished");
  await expect(card.getByRole("button", { name: "Check my answer" })).toHaveCount(0);
  await studyPlan.click();
  await expect(page.getByText("Diagnostic finished", { exact: true })).toBeVisible();
  await host.restart();
  await page.reload();

  const first = page.locator(".study-skill").filter({ hasText: "Safe retries and idempotency" });
  const unanswered = page.locator(".study-skill").filter({ hasText: "Cursor pagination" });
  await expect(page.getByText("Diagnostic finished", { exact: true })).toBeVisible();
  await expect(first).toContainText("Solved on your own");
  await expect(unanswered).toContainText("Not tested yet");
  await expect(unanswered.getByRole("link", { name: "View attempt" })).toHaveCount(0);
  if (proof) {
    await page.getByText("Diagnostic finished", { exact: true }).evaluate((label) => label.scrollIntoView({ block: "start" }));
    await expect(first).toBeInViewport();
    await expect(unanswered).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("finished-diagnostic.png"), animations: "disabled" });
    await page.waitForTimeout(2400);
  }
  await first.getByRole("link", { name: "View attempt" }).click();
  await expect(card.getByTestId("answer-result")).toContainText("Correct");
  await expect(card.getByRole("textbox", { name: "Your answer" })).toHaveValue("1");
  await expect(page.getByRole("region", { name: "Goal diagnostic" })).toContainText("Diagnostic finished");

  // An explicit question link still opens an answered question in the finished diagnostic.
  const lessonPath = new URL(page.url()).hash.slice(1).split("?")[0]!;
  const response = await page.request.get(`${host.origin}/api/v1${lessonPath}/questions`);
  expect(response.ok()).toBe(true);
  const { questions } = await response.json() as LessonQuestions;
  const { id, version } = questions[0]!.question;
  const link = new URLSearchParams({ question: id, version: String(version) });
  await page.goto(`${host.origin}/#${lessonPath}?${link}`);
  await expect(card.getByTestId("question-step").first()).toHaveAttribute("aria-current", "step");
  await expect(card.getByTestId("answer-result")).toContainText("Correct");
  await expect(card.getByRole("button", { name: "Check my answer" })).toHaveCount(0);
  await card.getByTestId("question-step").last().click();
  await expect(card).toContainText("An API has 53 records");
});
