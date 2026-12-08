import { expect } from "@playwright/test";
import type { AssessmentDraft, AssessmentResult, AssessmentRun, CommandReceipt, LessonQuestions, SaveCardResult } from "@learnt/protocol";
import { test } from "./fixtures.ts";

const proof = process.env.LEARNT_E2E_PROOF === "1";
test.use({ deviceScaleFactor: proof ? 2 : 1 });

test("a numeric assessment preserves the exact equation across draft and graded submission", async ({ page, host }, testInfo) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("How do I add fractions?");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  const card = page.getByRole("region", { name: "Question", exact: true });
  await card.getByTestId("question-step").nth(1).click();
  await expect(card).toContainText(/Step 2 —/);

  const api = `${host.origin}/api/v1`;
  const lessonPath = new URL(page.url()).hash.slice(1).split("?")[0];
  async function post<T>(path: string, fields: Record<string, unknown>): Promise<T> {
    const response = await page.request.post(api + path, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...fields },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const questions = await page.request.get(`${api}${lessonPath}/questions`);
  expect(questions.ok()).toBe(true);
  const state: LessonQuestions = await questions.json();
  const { id: questionId, version: questionVersion } = state.questions[1]!.question;
  await post(`${lessonPath}/commands`, { kind: "question.submit", questionId, questionVersion, answer: "11/12" });
  const { result: { card: savedCard } } = await post<CommandReceipt<SaveCardResult>>(`${lessonPath}/commands`, { kind: "card.save", questionId });
  const questionnaire: AssessmentDraft = {
    title: "Adding fractions", objective: "Add fractions with different denominators.", format: "pair", goalId: null,
    items: [{ kind: "bank", cardId: savedCard.id }],
  };
  const saved = await post<Extract<AssessmentResult, { kind: "save" }>>("/assessments/commands", { kind: "save", questionnaire });
  const { id: runId } = await post<AssessmentResult>("/assessments/commands", { kind: "start", id: saved.id, version: saved.version });
  async function readRun(): Promise<AssessmentRun> {
    const response = await page.request.get(`${api}/assessments/runs/${runId}`);
    expect(response.ok()).toBe(true);
    return response.json();
  }

  const round = await page.context().newPage();
  await round.goto(`${host.origin}/#/assessments/runs/${runId}`);
  const answer = round.getByRole("textbox", { name: "Your answer", exact: true });
  const edit = round.getByRole("button", { name: "Equation editor", exact: true });
  const editor = round.getByRole("dialog", { name: "Equation editor", exact: true });
  const source = editor.getByRole("textbox", { name: "LaTeX", exact: true });
  const useEquation = editor.getByRole("button", { name: "Use equation", exact: true });
  const saveDraft = round.getByRole("button", { name: "Save draft", exact: true });

  await edit.click();
  const keys = editor.getByRole("group", { name: "On-screen math keyboard" });
  await keys.getByRole("button", { name: "Fraction", exact: true }).click();
  await expect(source).toHaveValue("\\frac{a}{b}");
  await expect.poll(() => source.evaluate((field: HTMLTextAreaElement) =>
    field.value.slice(field.selectionStart, field.selectionEnd))).toBe("a");
  if (proof) await round.waitForTimeout(500);
  const latex = " \\frac{22}{24} ";
  await source.fill(latex);
  await expect(source).toHaveValue(latex);
  await expect(editor.locator("mfrac")).toBeVisible();
  if (proof) await round.waitForTimeout(700);
  await useEquation.click();
  await expect(answer).toHaveValue(latex);
  await saveDraft.click();
  await expect(saveDraft).toBeDisabled();
  expect((await readRun()).responses[0]).toMatchObject({ draft: latex, attempts: [] });
  if (proof) await round.waitForTimeout(800);

  await round.reload();
  await expect(answer).toHaveValue(latex);
  await edit.click();
  await expect(source).toHaveValue(latex);
  await expect(editor.locator("mfrac")).toBeVisible();
  if (proof) {
    await editor.screenshot({ path: testInfo.outputPath("reopened-fraction.png"), animations: "disabled" });
    await round.waitForTimeout(1000);
  }
  await useEquation.click();
  await round.getByRole("button", { name: "Submit answer", exact: true }).click();
  const attempt = round.locator(".assessment-attempt");
  expect(await attempt.locator("pre").textContent()).toBe(latex);
  await expect(attempt.locator(".assessment-correct")).toContainText("is correct.");
  expect((await readRun()).responses[0]).toMatchObject({
    draft: null, attempts: [{ answer: latex, grade: { correct: true } }],
  });
  if (proof) {
    await round.waitForTimeout(1500);
    const video = round.video()!;
    await round.close();
    await video.saveAs(testInfo.outputPath("numeric-assessment.webm"));
  }
});
