import { expect } from "@playwright/test";
import type { LessonObservations, LessonQuestions, LessonSnapshot } from "@learnt/protocol";
import { test } from "./fixtures.ts";
import { cachedLessonSummary } from "./recent-lesson-cache.ts";

test("pauses versioned classroom work, retries freeform practice, and restores both drafts", async ({ page, host }, testInfo) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Can we practice adding fractions?");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  await expect(page.getByTestId("tutor-message")).toHaveCount(1);

  const card = page.getByTestId("question-card");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const returnToQuestion = page.getByRole("button", { name: "Return to question", exact: true });
  const writtenDraft = "I rewrote both fractions in twelfths.";
  const precedingDraft = "I can convert both to twelfths.";
  const practice = "Three twelfths and eight twelfths count the same-sized pieces. What is a common denominator?";
  const precedingSaved = Promise.withResolvers<void>();
  const releasePreceding = Promise.withResolvers<void>();
  let rejectDraft = false;
  await page.route("**/questions/fraction-addition/draft", async (route) => {
    if (rejectDraft) return route.abort();
    if (route.request().postDataJSON()?.text !== precedingDraft) return route.continue();
    const response = await route.fetch();
    expect(response.ok(), await response.text()).toBe(true);
    precedingSaved.resolve();
    await releasePreceding.promise;
    await route.fulfill({ response });
  });
  await expect(card).toContainText("v2");
  await card.getByTestId("typed-answer").fill("11/12");
  const working = card.getByTestId("question-say");
  const saved = page.waitForResponse((response) => response.url().endsWith("/fraction-addition/draft") && response.ok());
  await working.fill("I have fourths and thirds.");
  await saved;
  await working.fill(precedingDraft);
  await precedingSaved.promise;
  await page.getByRole("button", { name: "Math answer", exact: true }).click();
  const mathDraft = "3/12 + 8/12";
  await page.getByRole("textbox", { name: "Math answer", exact: true }).fill(mathDraft);
  rejectDraft = true;
  await card.getByTestId("question-say").fill(writtenDraft);
  await card.getByRole("button", { name: "Practice freeform", exact: true }).click();
  await expect(returnToQuestion).toBeVisible();
  await expect(card).toBeHidden();
  await expect(page.getByRole("button", { name: "Math answer", exact: true })).toHaveCount(0);
  await expect(message).toBeFocused();
  await expect(message).toHaveValue("");
  const failedSave = page.waitForEvent("requestfailed", { predicate: (request) => request.url().endsWith("/fraction-addition/draft") });
  releasePreceding.resolve();
  await failedSave;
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
    attempts: [], evidence: [], status: { status: "unknown" }, draft: { text: precedingDraft },
  });

  rejectDraft = false;
  await returnToQuestion.click();
  await expect(card).toContainText("v2");
  await expect(card).toContainText("Write 1/4 and 2/3 as twelfths, then add them.");
  await expect(card.getByTestId("typed-answer")).toHaveValue("11/12");
  await expect(card.getByTestId("question-say")).toHaveValue(writtenDraft);
  await expect.poll(async () => (await load<LessonQuestions>("questions")).questions[0]?.draft?.text).toBe(writtenDraft);
  await expect(page.getByRole("textbox", { name: "Math answer", exact: true })).toHaveValue(mathDraft);
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.screenshot({ path: testInfo.outputPath("resumed-question.png") });
  }
  await card.getByRole("button", { name: "Check my answer", exact: true }).click();
  await expect(card.getByTestId("answer-result")).toContainText("Correct");
  const { questions: graded } = await load<LessonQuestions>("questions");
  expect(graded[0]?.attempts).toHaveLength(1);
  expect(graded[0]?.attempts[0]).toMatchObject({ questionVersion: 2, answer: "11/12" });

  await page.getByRole("button", { name: "Use message", exact: true }).click();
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

test("keeps a staged photo answer and diagram marks through freeform chat and transcription", async ({ page, host }) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("How does GPS find my position?");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  await expect(page.getByTestId("tutor-message")).toHaveCount(1);
  const card = page.getByTestId("question-card");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  const crossings = page.getByRole("button", { name: /^Crossing of Satellite A(?: and Satellite B|, Satellite B and Satellite C) at/ });
  await expect(crossings).toHaveCount(2);
  for (const crossing of await crossings.all()) {
    await crossing.press("Enter");
    await expect(crossing).toHaveAttribute("aria-pressed", "true");
  }
  await expect(card).toContainText("2 candidate marks");
  const lessonPath = new URL(page.url()).hash.slice(1).split("?")[0];
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jbr8AAAAASUVORK5CYII=", "base64");
  const attachment = { name: "GPS answer.png", mimeType: "image/png", buffer: png };
  await page.getByRole("button", { name: "Add photo", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /^Choose file/ }).click();
  await (await chooser).setFiles(attachment);
  const destinations = page.getByRole("combobox", { name: "Send photos to" });
  await destinations.selectOption({ index: 1 });
  const questionId = await destinations.inputValue();
  await message.fill("My two candidate locations");
  await card.getByTestId("practice-freeform").click();
  await expect(message).toHaveValue("");
  await expect(page.getByRole("list", { name: "Attachments" })).toHaveCount(0);
  const lessonId = lessonPath.split("/").at(-1)!;
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect.poll(() => cachedLessonSummary(page, lessonId)).toEqual({ messages: 2, images: 0 });
  await host.stop();
  await page.reload();
  await expect(page.getByText("Offline · Saved lesson")).toBeVisible();
  await host.restart();
  await page.getByRole("button", { name: "Retry connection" }).click();
  await expect(page.getByRole("button", { name: "Return to question", exact: true })).toBeVisible();
  const popup = page.waitForEvent("popup");
  await page.evaluate(() => { window.open(location.href, "_blank"); });
  const copiedTab = await popup;
  await expect(copiedTab.getByRole("button", { name: "Return to question", exact: true })).toBeVisible();
  const toolbar = page.getByRole("toolbar", { name: "Canvas tools" });
  await expect(toolbar.getByRole("button", { name: "Mark", exact: true })).toBeDisabled();
  await expect(toolbar.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
  await expect(crossings).toHaveCount(0);
  const mark = page.getByRole("button", { name: /^Candidate mark P1/ });
  await mark.press("Delete");
  await expect(mark).toBeVisible();

  await message.fill("Talk me through another use for a distance measurement.");
  await message.press("Enter");
  await expect(page.getByTestId("tutor-message")).toHaveCount(2);

  const uploaded = await page.request.post(`${host.origin}/api/v1/assets`, {
    headers: { Origin: host.origin, "Content-Type": "image/png" }, data: png,
  });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  const { hash } = await uploaded.json();
  const placed = await page.request.post(`${host.origin}/api/v1${lessonPath}/commands`, {
    headers: { Origin: host.origin },
    data: { commandId: crypto.randomUUID(), kind: "object.create", objectId: "photo-for-transcription",
      object: { kind: "image", assetHash: hash, x: 30, y: 100, width: 150, height: 150, text: "Working photo" } },
  });
  expect(placed.ok(), await placed.text()).toBe(true);
  await page.locator("[data-object-id='photo-for-transcription']").click();
  await page.getByRole("button", { name: "Transcribe", exact: true }).click();
  await expect(page.getByTestId("tutor-message").last()).toContainText("I added three editable lines");
  const snapshot = await page.request.get(`${host.origin}/api/v1${lessonPath}/snapshot`);
  const { messages } = await snapshot.json() as LessonSnapshot;
  expect(messages.filter(({ author }) => author === "learner").slice(1)).toEqual([
    expect.objectContaining({ text: "Talk me through another use for a distance measurement.", freeformQuestion: { questionId, questionVersion: 1 } }),
    expect.objectContaining({ text: "Transcribe this handwritten work.", freeformQuestion: { questionId, questionVersion: 1 } }),
  ]);
  expect(messages.some(({ attachments }) => attachments?.length)).toBe(false);

  await page.getByRole("button", { name: "Return to question", exact: true }).click();
  await expect(message).toHaveValue("My two candidate locations");
  await expect(destinations).toHaveValue(questionId);
  await expect(page.getByRole("list", { name: "Attachments" })).toContainText(attachment.name);
  await copiedTab.getByRole("button", { name: "Return to question", exact: true }).click();
  await expect(copiedTab.getByRole("textbox", { name: "Message", exact: true })).toHaveValue("My two candidate locations");
  await expect(copiedTab.getByRole("list", { name: "Attachments" })).toContainText(attachment.name);
  await copiedTab.close();
  await card.getByTestId("practice-freeform").click();
  await page.getByRole("button", { name: "Return to question", exact: true }).click();
  await expect(page.getByRole("list", { name: "Attachments" })).toContainText(attachment.name);
  const parkedCopies = await page.evaluate(async () => new Promise<number>((resolve, reject) => {
    const open = indexedDB.open("learnt-attachment-outbox");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("paused-composer");
      const count = tx.objectStore("paused-composer").count();
      tx.oncomplete = () => { db.close(); resolve(count.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }));
  expect(parkedCopies).toBe(1);
  await expect(card).toContainText("2 candidate marks");
  await card.getByRole("button", { name: "Check my answer" }).click();
  await expect(card.getByTestId("answer-result")).toContainText("Correct");
});
