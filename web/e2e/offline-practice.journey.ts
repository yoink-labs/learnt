import { expect } from "@playwright/test";
import type { LessonQuestions, PracticeUpload } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("downloads an open response, retries its sync and gets feedback on the frozen attempt", async ({ page, context, host }, testInfo) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Prepare payment practice");
  await page.getByRole("button", { name: "Start lesson" }).click();
  await expect(page.getByTestId("tutor-message")).toContainText("The payment exercises are ready.");
  const lesson = host.origin + "/api/v1" + new URL(page.url()).hash.slice(1).split("?")[0];
  const readQuestions = async (): Promise<LessonQuestions> => {
    const response = await context.request.get(lesson + "/questions");
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const command = async (data: Record<string, unknown>) => {
    const response = await page.request.post(lesson + "/commands", { headers: { Origin: host.origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
  };
  for (const { question } of (await readQuestions()).questions) {
    await command({ commandId: "save-" + question.id, kind: "card.save", questionId: question.id });
  }

  const practiceUrl = host.origin + "/#/practice";
  await page.goto(practiceUrl);
  await page.getByRole("textbox", { name: "Practice goal" }).fill("Payment retries");
  await page.getByRole("button", { name: "Prepare questions" }).click();
  const chosen = page.getByRole("checkbox", { name: /Why is it safe to retry a payment/ });
  const alternate = page.getByRole("checkbox", { name: /Why might a new payment key/ });
  await expect(chosen).toBeChecked();
  await expect(alternate).not.toBeChecked();
  await alternate.check();
  await expect(page.getByText("2 selected", { exact: false })).toBeVisible();
  await alternate.uncheck();
  await page.getByRole("button", { name: "Download selected questions" }).click();
  await expect(page.getByText("Why is it safe to retry a payment after losing the reply?")).toBeVisible();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await command({ commandId: "revise-payment", kind: "message.send", text: "Revise payment practice" });
  await expect.poll(async () => (await readQuestions()).questions.find(({ question }) => question.id === "lost-reply")?.question.version).toBe(2);

  await host.stop();
  await page.close();
  const offline = await context.newPage();
  await offline.goto(practiceUrl);
  await expect(offline.getByText("Mac unreachable. Answers stay on this device.")).toBeVisible();
  await offline.getByRole("button", { name: "Open practice" }).click();
  const answer = "Reuse the same key.\nThe first result may already exist.";
  await offline.getByRole("textbox", { name: "Your answer" }).fill(answer);
  await offline.getByRole("button", { name: "Save answer" }).click();
  await offline.getByRole("button", { name: "Reveal explanation" }).click();
  await expect(offline.getByText("Reuse the original key so the service can return the first outcome.")).toBeVisible();
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await offline.locator(".practice-content").screenshot({ path: testInfo.outputPath("open-response-offline.png") });
  }
  await offline.getByRole("button", { name: "Finish practice" }).click();
  await expect(offline.getByText(/Answers are waiting to sync/)).toBeVisible();
  await offline.getByRole("button", { name: "All downloads" }).click();
  await expect(offline.getByRole("button", { name: "Remove" })).toBeDisabled();
  await offline.getByRole("button", { name: "Review" }).click();

  const uploads: PracticeUpload[] = [];
  await offline.route("**/api/v1/practice/attempts", async (route) => {
    uploads.push(route.request().postDataJSON());
    if (uploads.length > 1) return route.continue();
    const response = await route.fetch({ maxRetries: 0 });
    expect(response.ok(), await response.text()).toBe(true);
    await route.abort();
  });
  await host.restart();
  await expect(offline.getByText(/All answers synced/)).toBeVisible({ timeout: 12000 });
  expect(uploads).toHaveLength(2);
  expect(uploads[0]).toEqual(uploads[1]);
  expect(uploads[0]).toMatchObject({ questionVersion: 1, answer: { text: answer }, revealOrder: "after" });

  let dropFeedback = true;
  await offline.route("**/api/v1/practice/attempts/*/feedback", async (route) => {
    if (!dropFeedback) return route.continue();
    dropFeedback = false;
    const response = await route.fetch({ maxRetries: 0 });
    expect(response.ok(), await response.text()).toBe(true);
    await route.abort();
  });
  const feedback = offline.getByRole("button", { name: "Get tutor feedback" });
  await feedback.click();
  await expect(offline.getByRole("alert")).toBeVisible();
  await host.restart();
  await feedback.click();
  const review = offline.getByRole("region", { name: "Tutor feedback" });
  await expect(review).toContainText("You kept the original key.");
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await offline.locator(".practice-content").screenshot({ path: testInfo.outputPath("open-response-feedback.png") });
  }

  await offline.reload();
  await offline.getByRole("button", { name: "Review" }).click();
  await expect(review).toContainText("You kept the original key.");
  await offline.getByRole("button", { name: "All downloads" }).click();
  await offline.getByRole("button", { name: "Remove" }).click();
  await expect(offline.getByText("No downloads yet.")).toBeVisible();

  const original = (await readQuestions()).questions.find(({ question }) => question.id === "lost-reply")!;
  expect(original.attempts).toHaveLength(1);
  const [saved] = original.attempts;
  expect(saved).toMatchObject({
    id: uploads[0]!.attemptId, questionVersion: 1, answer, assistance: [],
    offline: { revealOrder: "after", feedback: expect.stringContaining("You kept the original key.") },
    result: { kind: "open_text", status: "ungraded" },
  });
  const reveal = original.evidence.find((item) => item.kind === "reveal")!;
  expect(reveal.sequence).toBeGreaterThan(saved!.sequence);
  expect(reveal.questionVersion).toBe(1);

  const lessonHash = lesson.slice((host.origin + "/api/v1").length);
  await offline.goto(`${host.origin}/#${lessonHash}?attempt=${saved!.id}`);
  const historical = offline.getByRole("region", { name: "Question", exact: true });
  await expect(historical).toContainText("Why is it safe to retry a payment after losing the reply?");
  await expect(historical.getByRole("textbox", { name: "Your answer" })).toHaveValue(answer);
  await expect(historical.getByTestId("answer-result")).toContainText("You kept the original key.");
});
