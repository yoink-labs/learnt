import { expect } from "@playwright/test";
import type { LessonObservations, LessonQuestions, LessonSnapshot } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("pauses versioned classroom work, retries freeform practice, and restores both drafts", async ({ page, host }, testInfo) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Can we practice adding fractions?");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  await expect(page.getByTestId("tutor-message")).toHaveCount(1);

  const card = page.getByTestId("question-card");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const returnToQuestion = page.getByRole("button", { name: "Return to question", exact: true });
  const writtenDraft = "I rewrote both fractions in twelfths.";
  const practice = "Three twelfths and eight twelfths count the same-sized pieces. What is a common denominator?";
  await expect(card).toContainText("v2");
  await card.getByTestId("typed-answer").fill("11/12");
  await card.getByTestId("question-say").fill(writtenDraft);
  await card.getByRole("button", { name: "Practice freeform", exact: true }).click();
  await expect(returnToQuestion).toBeVisible();
  await expect(card).toBeHidden();
  await expect(page.getByRole("button", { name: "Math answer", exact: true })).toHaveCount(0);
  await expect(message).toBeFocused();
  await message.fill(practice);
  await message.press("Enter");
  await expect(page.getByTestId("turn-status").last()).toContainText("The practice reply timed out");
  await page.getByTestId("retry").click();
  await expect(page.getByTestId("tutor-message").last()).toContainText("A common denominator is a shared unit.");

  const lessonId = page.url().split("/").at(-1)!;
  const load = async <T>(endpoint: string): Promise<T> => {
    const response = await page.request.get(`${host.origin}/api/v1/lessons/${lessonId}/${endpoint}`);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };

  await host.restart();
  await page.reload();
  await expect(returnToQuestion).toBeVisible();
  await expect(card).toBeHidden();
  const { messages } = await load<LessonSnapshot>("snapshot");
  const exchange = messages.filter(({ text }) => text === practice);
  expect(exchange).toHaveLength(1);
  expect(exchange[0]?.freeformQuestion).toEqual({ questionId: "fraction-addition", questionVersion: 2 });
  const reply = messages.find(({ author, text }) => author === "tutor" && text.startsWith("A common denominator"));
  expect(reply?.glossary).toEqual([{
    term: "Common denominator",
    definition: "A common denominator is a shared unit.",
    example: "Twelfths let us count both fractions in equal-sized pieces.",
  }]);
  const { observations } = await load<LessonObservations>("observations");
  expect(observations.map(({ current }) => current)).toContainEqual(expect.objectContaining({
    evidence: [{ kind: "message", id: exchange[0]?.id }],
    interpretation: "The learner explained why the fractional pieces need the same size.",
  }));
  const { questions } = await load<LessonQuestions>("questions");
  expect(questions).toHaveLength(1);
  expect(questions[0]).toMatchObject({
    question: { id: "fraction-addition", version: 2 },
    attempts: [], evidence: [], status: { status: "unknown" }, draft: { text: writtenDraft },
  });

  await returnToQuestion.click();
  await expect(card).toContainText("v2");
  await expect(card).toContainText("Write 1/4 and 2/3 as twelfths, then add them.");
  await expect(card.getByTestId("typed-answer")).toHaveValue("11/12");
  await expect(card.getByTestId("question-say")).toHaveValue(writtenDraft);
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.screenshot({ path: testInfo.outputPath("resumed-question.png") });
  }
  await card.getByRole("button", { name: "Check my answer", exact: true }).click();
  await expect(card.getByTestId("answer-result")).toContainText("Correct");
  const { questions: graded } = await load<LessonQuestions>("questions");
  expect(graded[0]?.attempts).toHaveLength(1);
  expect(graded[0]?.attempts[0]).toMatchObject({ questionVersion: 2, answer: "11/12" });

  await card.getByTestId("typed-answer").fill("12/12");
  await message.fill("Revise the fraction exercise");
  await message.press("Enter");
  await expect(card).toContainText("v3");
  await expect(card.getByTestId("typed-answer")).toHaveValue("");
  await expect(card.getByTestId("typed-answer")).toBeEditable();

  await card.getByTestId("typed-answer").fill("5/12");
  await card.getByTestId("practice-freeform").click();
  const revised = await page.request.post(`${host.origin}/api/v1/lessons/${lessonId}/commands`, {
    headers: { Origin: host.origin },
    data: { commandId: crypto.randomUUID(), kind: "message.send", text: "Revise the fraction exercise again" },
  });
  expect(revised.ok(), await revised.text()).toBe(true);
  await expect.poll(async () => (await load<LessonQuestions>("questions")).questions[0]?.question.version).toBe(4);
  await returnToQuestion.click();
  await expect(card).toContainText("v3");
  await expect(card.getByTestId("typed-answer")).toHaveValue("5/12");
  await expect(card).toHaveAttribute("inert", "");
  await page.getByRole("button", { name: "Open revised question" }).click();
  await expect(card).toContainText("v4");
  await expect(card.getByTestId("typed-answer")).toHaveValue("");
});
