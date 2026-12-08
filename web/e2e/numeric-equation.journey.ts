import { expect } from "@playwright/test";
import type { LessonQuestions } from "@learnt/protocol";
import { test } from "./fixtures.ts";

const viewport = { width: 393, height: 852 };
const proof = process.env.LEARNT_E2E_PROOF === "1";
test.use({ viewport, isMobile: true, hasTouch: true, video: proof ? { mode: "on", size: viewport } : "off" });

const phoneFractionTest = test.extend({ trace: process.env.CI ? "retain-on-failure" : "off" });

phoneFractionTest("a phone-width question grades and preserves one fraction entered with math keys", async ({ page, host }, testInfo) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("How do I add fractions?");
  await page.getByRole("button", { name: "Start lesson", exact: true }).tap();
  const card = page.getByRole("region", { name: "Question", exact: true });
  await card.getByTestId("question-step").nth(1).tap();
  await expect(card.getByText(/Step 2 —/)).toBeVisible();

  const answer = card.getByRole("textbox", { name: "Your answer", exact: true });
  const check = card.getByRole("button", { name: "Check my answer", exact: true });
  const openEditor = card.getByRole("button", { name: "Equation editor", exact: true });
  const editor = page.getByRole("dialog", { name: "Equation editor", exact: true });
  const source = editor.getByRole("textbox", { name: "LaTeX", exact: true });
  await openEditor.tap();
  await expect(source).toBeFocused();
  await expect(source).toHaveAttribute("inputmode", "none");
  const keys = editor.getByRole("group", { name: "On-screen math keyboard" });
  const key = (name: string) => keys.getByRole("button", { name, exact: true }).tap();
  await key("Fraction");
  await key("1");
  await key("1");
  for (let i = 0; i < 3; i++) await key("Move cursor right");
  await key("Backspace");
  await key("1");
  await key("2");

  const fraction = "\\frac{11}{12}";
  await expect(source).toHaveValue(fraction);
  await key("System keyboard");
  await expect(source).toHaveAttribute("inputmode", "text");
  await source.press("Home");
  await source.press("Space");
  await source.press("End");
  await source.press("Space");
  const latex = ` ${fraction} `;
  await expect(source).toHaveValue(latex);
  await expect(editor.locator("mfrac")).toBeVisible();
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("fraction-editor-393px.png") });
    await page.waitForTimeout(1000);
  }
  await editor.getByRole("button", { name: "Use equation", exact: true }).tap();
  await expect(editor).toHaveCount(0);
  await expect(answer).toHaveValue(latex);
  await expect(card.getByTestId("answer-result")).toHaveCount(0);

  const lessonPath = new URL(page.url()).hash.slice(1).split("?")[0];
  const questionsUrl = `${host.origin}/api/v1${lessonPath}/questions`;
  const responseBeforeSubmit = await page.request.get(questionsUrl);
  expect(responseBeforeSubmit.ok()).toBe(true);
  const beforeSubmit = await responseBeforeSubmit.json() as LessonQuestions;
  expect(beforeSubmit.questions.flatMap(({ attempts }) => attempts)).toHaveLength(0);

  const submission = page.waitForResponse((response) =>
    response.url().endsWith("/commands") && response.request().postDataJSON()?.kind === "question.submit");
  await check.tap();
  const receipt = await submission;
  expect(receipt.ok()).toBe(true);
  expect(receipt.request().postDataJSON()).toMatchObject({ answer: latex });
  await expect(card.getByTestId("answer-result")).toContainText("Correct");
  const openAttempt = card.getByRole("button", { name: "Open attempt 1 as submitted" });
  await expect(openAttempt).toBeVisible();
  const response = await page.request.get(questionsUrl);
  expect(response.ok()).toBe(true);
  const { questions } = await response.json() as LessonQuestions;
  expect(questions.flatMap(({ attempts }) => attempts)).toEqual([
    expect.objectContaining({
      answer: latex,
      number: 1,
      result: expect.objectContaining({ kind: "numeric", status: "correct", given: latex, value: 11 / 12 }),
    }),
  ]);
  if (proof) await page.waitForTimeout(1200);
});

test("pause closes the equation editor, return restores v2, and a revision clears the field", async ({ page, host }) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Can we practice adding fractions?");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  const card = page.getByTestId("question-card");
  await expect(card).toContainText("v2");
  const editor = page.getByRole("dialog", { name: "Equation editor", exact: true });
  const edit = card.getByRole("button", { name: "Equation editor", exact: true });
  const answer = card.getByTestId("typed-answer");
  const equation = "\\frac{11}{12}";
  await edit.click();
  await editor.getByRole("textbox", { name: "LaTeX", exact: true }).fill(equation);
  await editor.getByRole("button", { name: "Use equation", exact: true }).click();
  await expect(answer).toHaveValue(equation);
  await edit.click();
  await expect(editor).toBeVisible();
  // Drive the pause action while the native modal owns pointer focus.
  await card.getByTestId("practice-freeform").dispatchEvent("click");
  await expect(editor).toHaveCount(0);
  await expect(card).toBeHidden();
  await page.reload();
  await page.getByRole("button", { name: "Return to question", exact: true }).click();
  await expect(card).toContainText("v2");
  await expect(answer).toHaveValue(equation);
  await expect(editor).toHaveCount(0);

  await edit.click();
  await expect(editor).toBeVisible();
  const lessonPath = new URL(page.url()).hash.slice(1).split("?")[0];
  const revised = await page.request.post(`${host.origin}/api/v1${lessonPath}/commands`, {
    headers: { Origin: host.origin },
    data: { commandId: crypto.randomUUID(), kind: "message.send", text: "Revise the fraction exercise" },
  });
  expect(revised.ok(), await revised.text()).toBe(true);
  await expect(card).toContainText("v3");
  await expect(editor).toHaveCount(0);
  await expect(answer).toHaveValue("");
  await expect(card.getByTestId("answer-result")).toHaveCount(0);
});
