import { expect } from "@playwright/test";
import type { LessonQuestions, PracticeDownload, PracticeUpload } from "@learnt/protocol";
import { test } from "./fixtures.ts";

const offlineFractionTest = test.extend({ trace: process.env.CI ? "retain-on-failure" : "off" });

offlineFractionTest("saves an equation from a downloaded numeric card offline and syncs its exact source", async ({ page, context, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const prompt = "Write 1/4 and 2/3 as twelfths, then add them.";
  const latex = String.raw`\frac{11}{12}`;
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Can we practice adding fractions?");
  await page.getByRole("button", { name: "Start lesson" }).click();
  await expect(page.getByTestId("question-card")).toContainText("v2");
  const lesson = host.origin + "/api/v1" + new URL(page.url()).hash.slice(1).split("?")[0];
  const savedCard = await page.request.post(lesson + "/commands", {
    headers: { Origin: host.origin },
    data: { commandId: "save-fractions", kind: "card.save", questionId: "fraction-addition" },
  });
  expect(savedCard.ok(), await savedCard.text()).toBe(true);

  await page.goto(host.origin + "/#/practice");
  await page.getByRole("textbox", { name: "Practice goal" }).fill("Adding fractions");
  await page.getByRole("button", { name: "Prepare questions" }).click();
  await page.getByRole("checkbox", { name: /Write 1\/4 and 2\/3 as twelfths/ }).check();
  await page.getByRole("button", { name: "Download selected questions" }).click();
  await expect(page.getByRole("article")).toContainText(prompt);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);

  await context.setOffline(true);
  const offline = page.getByText("Mac unreachable. Answers stay on this device.");
  await expect(offline).toBeVisible();
  const answer = page.getByRole("textbox", { name: "Your answer", exact: true });
  const edit = page.getByRole("button", { name: "Equation editor", exact: true });
  const editor = page.getByRole("dialog", { name: "Equation editor", exact: true });
  const source = editor.getByRole("textbox", { name: "LaTeX", exact: true });
  const keys = editor.getByRole("group", { name: "On-screen math keyboard" });
  const key = (name: string) => keys.getByRole("button", { name, exact: true }).click();
  await edit.click();
  await key("Fraction");
  await expect.poll(() => source.evaluate((field: HTMLTextAreaElement) =>
    field.value.slice(field.selectionStart, field.selectionEnd))).toBe("a");
  await key("1");
  await key("1");
  for (let i = 0; i < 3; i++) await key("Move cursor right");
  await key("Backspace");
  await key("1");
  await key("2");
  await expect(source).toHaveValue(latex);
  await expect(editor.locator("mfrac")).toBeVisible();
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("fraction-editor-offline.png") });
    await page.waitForTimeout(1000);
  }
  await editor.getByRole("button", { name: "Use equation" }).click();
  await expect(answer).toHaveValue(latex);
  await page.getByRole("button", { name: "Save answer" }).click();
  await expect(page.getByText(/Answer saved on this device/)).toBeVisible();

  await page.reload();
  await expect(offline).toBeVisible();
  await page.getByRole("button", { name: "Open practice" }).click();
  await expect(answer).toHaveValue(latex);
  await expect(answer).toBeDisabled();
  await expect(edit).toBeDisabled();
  if (proof) await page.waitForTimeout(1000);
  await page.getByRole("button", { name: "Finish practice" }).click();
  await expect(page.getByText(/Answers are waiting to sync/)).toBeVisible();

  const synced = page.waitForResponse("**/api/v1/practice/attempts");
  await context.setOffline(false);
  const receipt = await synced;
  expect(receipt.ok(), await receipt.text()).toBe(true);
  const upload: PracticeUpload = receipt.request().postDataJSON();
  expect(upload).toMatchObject({ answer: { text: latex }, questionVersion: 2 });
  await expect(page.getByText(/All answers synced/)).toBeVisible();

  const response = await page.request.get(lesson + "/questions");
  expect(response.ok(), await response.text()).toBe(true);
  const { questions }: LessonQuestions = await response.json();
  expect(questions.flatMap(({ attempts }) => attempts)).toEqual([
    expect.objectContaining({
      id: upload.attemptId, answer: latex, questionVersion: 2,
      result: expect.objectContaining({ kind: "numeric", status: "correct", given: latex, value: 11 / 12 }),
    }),
  ]);
  if (proof) await page.waitForTimeout(1200);
});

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

test("saves a single-choice answer before reveal and syncs it once after losing the acknowledgement", async ({ page, context, host }, testInfo) => {
  const prompt = "Which Python type stores key-value pairs?";
  const explanation = "A dictionary maps each key to a value.";
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Prepare dictionary practice");
  await page.getByRole("button", { name: "Start lesson" }).click();
  await expect(page.getByTestId("tutor-message")).toContainText("The dictionary question is ready.");
  const lesson = host.origin + "/api/v1" + new URL(page.url()).hash.slice(1).split("?")[0];
  const command = async (data: Record<string, unknown>) => {
    const response = await page.request.post(lesson + "/commands", { headers: { Origin: host.origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
  };
  const readQuestion = async () => {
    const response = await context.request.get(lesson + "/questions");
    expect(response.ok(), await response.text()).toBe(true);
    const result: LessonQuestions = await response.json();
    return result.questions.find(({ question }) => question.id === "dictionary-choice")!;
  };
  await command({ commandId: "save-dictionary", kind: "card.save", questionId: "dictionary-choice" });

  const practiceUrl = host.origin + "/#/practice";
  await page.goto(practiceUrl);
  await page.getByRole("textbox", { name: "Practice goal" }).fill("Python collections");
  await page.getByRole("button", { name: "Prepare questions" }).click();
  const card = page.getByRole("checkbox", { name: /Which Python type stores key-value pairs/ });
  await expect(card).toBeVisible();
  await card.check();
  const downloadRequest = page.waitForResponse("**/api/v1/practice/downloads");
  await page.getByRole("button", { name: "Download selected questions" }).click();
  const download = await (await downloadRequest).json();
  expect(download.questions).toEqual([expect.objectContaining({
    kind: "single_choice", version: 1, prompt, explanation,
    criteria: { kind: "single_choice", options: ["List", "Dictionary", "Tuple"], key: [1] },
  })]);
  const selected = { cardId: download.questions[0].cardId, version: 1 };
  for (const capability of [undefined, "open_text_v1"]) {
    const query = new URLSearchParams({ goal: "Python collections", ...(capability && { capability }) });
    const recommendations = await page.request.get(host.origin + "/api/v1/practice?" + query);
    expect(recommendations.ok()).toBe(true);
    expect(await recommendations.json()).toMatchObject({ cards: [] });
    const legacyDownload = await page.request.post(host.origin + "/api/v1/practice/downloads", {
      headers: { Origin: host.origin }, data: { goal: "Python collections", cards: [selected], capability },
    });
    expect(legacyDownload.status()).toBe(400);
  }
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await command({ commandId: "revise-dictionary", kind: "message.send", text: "Revise dictionary practice" });
  await expect.poll(async () => (await readQuestion()).question.version).toBe(2);

  await host.stop();
  await page.reload();
  await expect(page.getByText("Mac unreachable. Answers stay on this device.")).toBeVisible();
  await page.getByRole("button", { name: "Open practice" }).click();
  const save = page.getByRole("button", { name: "Save answer" });
  await expect(save).toBeDisabled();
  await expect(page.getByText(explanation)).toHaveCount(0);
  await page.getByRole("radio", { name: "List" }).check();
  await page.getByRole("radio", { name: "Dictionary" }).check();
  await expect(page.getByRole("radio", { name: "List" })).not.toBeChecked();
  await save.click();
  await expect(page.getByText(/Answer saved on this device/)).toContainText("Explanation unopened");

  await page.reload();
  await page.getByRole("button", { name: "Open practice" }).click();
  const option = page.getByRole("radio", { name: "Dictionary" });
  await expect(option).toBeChecked();
  await expect(option).toBeDisabled();
  await page.getByRole("button", { name: "Reveal explanation" }).click();
  await expect(page.getByText(explanation)).toBeVisible();
  await expect(page.getByText(/Answer saved on this device/)).toContainText("Explanation opened after answering");
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.screenshot({ path: testInfo.outputPath("single-choice-offline.png") });
  }
  await page.getByRole("button", { name: "Finish practice" }).click();
  await expect(page.getByText(/Answers are waiting to sync/)).toBeVisible();

  const uploads: PracticeUpload[] = [];
  await page.route("**/api/v1/practice/attempts", async (route) => {
    uploads.push(route.request().postDataJSON());
    if (uploads.length > 1) return route.continue();
    const response = await route.fetch({ maxRetries: 0 });
    expect(response.ok(), await response.text()).toBe(true);
    await route.abort();
  });
  await host.restart();
  await expect(page.getByText(/All answers synced/)).toBeVisible({ timeout: 12000 });
  await expect(page.getByText("Dictionary", { exact: true })).toBeVisible();
  expect(uploads).toHaveLength(2);
  expect(uploads[0]).toEqual(uploads[1]);
  expect(uploads[0]).toMatchObject({ questionVersion: 1, answer: { choices: [1] }, revealOrder: "after" });

  const invalidAnswers = [{ choices: [] }, { choices: [1, 2] }, { choices: [3] }, { choices: [1.5] },
    { choices: [1], text: "Dictionary" }, { text: "Dictionary" }, { marks: [] }];
  for (const [index, answer] of invalidAnswers.entries()) {
    const response = await page.request.post(host.origin + "/api/v1/practice/attempts", {
      headers: { Origin: host.origin }, data: { ...uploads[0], attemptId: "invalid-choice-" + index, answer },
    });
    expect(response.status()).toBe(400);
  }
  const original = await readQuestion();
  expect(original.attempts).toHaveLength(1);
  expect(original.attempts[0]).toMatchObject({
    id: uploads[0]!.attemptId, questionVersion: 1, assistance: [],
    result: { kind: "choice", choices: [1], labels: ["Dictionary"], correct: true },
    offline: { revealOrder: "after" },
  });
  const reveals = original.evidence.filter((item) => item.kind === "reveal");
  expect(reveals).toHaveLength(1);
  expect(reveals[0]).toMatchObject({ questionVersion: 1, text: explanation });
  expect(reveals[0]!.sequence).toBeGreaterThan(original.attempts[0]!.sequence);
});

test("keeps multiple selections and reveal order offline and grades the frozen version once", async ({ page, context, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const prompt = "Which of these numbers are prime?";
  const explanation = "7 and 11 each have exactly two positive divisors.";
  const goal = "Prime numbers";
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Prepare prime practice");
  await page.getByRole("button", { name: "Start lesson" }).click();
  await expect(page.getByTestId("tutor-message")).toContainText("The prime question is ready.");
  const api = host.origin + "/api/v1";
  const lesson = api + new URL(page.url()).hash.slice(1).split("?")[0];
  const post = (url: string, data: object) => page.request.post(url, { headers: { Origin: host.origin }, data });
  const readQuestion = async () => {
    const response = await page.request.get(lesson + "/questions");
    expect(response.ok(), await response.text()).toBe(true);
    const { questions }: LessonQuestions = await response.json();
    return questions.find(({ question }) => question.id === "prime-choice")!;
  };
  const savedCard = await post(lesson + "/commands", { commandId: "save-primes", kind: "card.save", questionId: "prime-choice" });
  expect(savedCard.ok(), await savedCard.text()).toBe(true);

  await page.goto(host.origin + "/#/practice");
  await page.getByRole("textbox", { name: "Practice goal" }).fill(goal);
  await page.getByRole("button", { name: "Prepare questions" }).click();
  await page.getByRole("checkbox", { name: prompt }).check();
  const downloadResponse = page.waitForResponse("**/api/v1/practice/downloads");
  await page.getByRole("button", { name: "Download selected questions" }).click();
  const download: PracticeDownload = await (await downloadResponse).json();
  expect(download.questions).toEqual([expect.objectContaining({
    kind: "multiple_choice", version: 1, prompt, explanation,
    criteria: { kind: "multiple_choice", options: ["7", "9", "11", "15"], key: [0, 2] },
  })]);

  const legacyCards = await page.request.get(api + "/practice?" + new URLSearchParams({
    goal, capability: "open_text_v1", singleChoice: "1",
  }));
  expect(legacyCards.ok()).toBe(true);
  expect(await legacyCards.json()).toMatchObject({ cards: [] });
  const cards = [{ cardId: download.questions[0]!.cardId, version: 1 }];
  const legacyDownload = await post(api + "/practice/downloads", {
    goal, cards, capability: "open_text_v1", singleChoice: true,
  });
  expect(legacyDownload.status()).toBe(400);

  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const revise = await post(lesson + "/commands", { commandId: "revise-primes", kind: "message.send", text: "Revise prime practice" });
  expect(revise.ok(), await revise.text()).toBe(true);
  await expect.poll(async () => (await readQuestion()).question.version).toBe(2);

  await context.setOffline(true);
  const offline = page.getByText("Mac unreachable. Answers stay on this device.");
  await expect(offline).toBeVisible();
  const save = page.getByRole("button", { name: "Save answer" });
  const seven = page.getByRole("checkbox", { name: "7", exact: true });
  const nine = page.getByRole("checkbox", { name: "9", exact: true });
  const eleven = page.getByRole("checkbox", { name: "11", exact: true });
  await expect(save).toBeDisabled();
  await expect(page.getByText(explanation)).toHaveCount(0);
  await eleven.check();
  await seven.check();
  await nine.check();
  await nine.uncheck();
  await save.click();
  const saved = page.getByText(/Answer saved on this device/);
  await expect(saved).toContainText("Explanation unopened");
  await page.getByRole("button", { name: "Reveal explanation" }).click();
  await expect(saved).toContainText("Explanation opened after answering");
  await expect(page.getByText(explanation)).toBeVisible();
  if (proof) await page.waitForTimeout(900);

  await page.reload();
  await expect(offline).toBeVisible();
  await page.getByRole("button", { name: "Open practice" }).click();
  await expect(seven).toBeChecked();
  await expect(eleven).toBeChecked();
  await expect(nine).not.toBeChecked();
  await expect(seven).toBeDisabled();
  await expect(eleven).toBeDisabled();
  await expect(saved).toContainText("Explanation opened after answering");
  await expect(page.getByText(explanation)).toBeVisible();
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("multiple-choice-offline.png") });
    await page.waitForTimeout(1200);
  }
  await page.getByRole("button", { name: "Finish practice" }).click();
  await expect(page.getByText(/Answers are waiting to sync/)).toBeVisible();

  const uploads: PracticeUpload[] = [];
  await page.route("**/api/v1/practice/attempts", async (route) => {
    uploads.push(route.request().postDataJSON());
    if (uploads.length > 1) return route.continue();
    const response = await route.fetch({ maxRetries: 0 });
    expect(response.ok(), await response.text()).toBe(true);
    await route.abort();
  });
  await context.setOffline(false);
  await expect(page.getByText(/All answers synced/)).toBeVisible({ timeout: 12000 });
  await expect(page.getByText("7", { exact: true })).toBeVisible();
  await expect(page.getByText("11", { exact: true })).toBeVisible();
  expect(uploads).toHaveLength(2);
  expect(uploads[0]).toEqual(uploads[1]);
  expect(uploads[0]).toMatchObject({ questionVersion: 1, answer: { choices: [0, 2] }, revealOrder: "after" });

  for (const [index, choices] of [[], [0, 0], [0, 4], [-1, 2], [0, 1.5]].entries()) {
    const invalid = await post(api + "/practice/attempts", {
      ...uploads[0], attemptId: "invalid-prime-" + index, answer: { choices },
    });
    expect(invalid.status()).toBe(400);
  }
  const original = await readQuestion();
  expect(original.attempts).toHaveLength(1);
  expect(original.attempts[0]).toMatchObject({
    id: uploads[0]!.attemptId, questionVersion: 1, assistance: [],
    result: { kind: "choice", choices: [0, 2], labels: ["7", "11"], correct: true },
    offline: { revealOrder: "after" },
  });
  const reveals = original.evidence.filter((item) => item.kind === "reveal");
  expect(reveals).toHaveLength(1);
  expect(reveals[0]).toMatchObject({ questionVersion: 1, text: explanation });
  expect(reveals[0]!.sequence).toBeGreaterThan(original.attempts[0]!.sequence);
  if (proof) await page.waitForTimeout(1000);
});
