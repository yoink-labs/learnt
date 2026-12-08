import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures.ts";

test("restores separate question selections and seeds a fresh classroom", async ({ page: first, context, browser, host }, info) => {
  await first.goto(host.signIn);
  await first.getByRole("textbox", { name: "Your question", exact: true }).fill("Give me a short Python quiz");
  await first.getByRole("button", { name: "Start lesson", exact: true }).click();

  const card = (page: Page) => page.getByTestId("question-card");
  const step = (page: Page, index: number) => card(page).getByTestId("question-step").nth(index);
  await expect(step(first, 0)).toHaveAttribute("aria-current", "step");
  const url = first.url();
  const lessonPath = `${host.origin}/api/v1${new URL(url).hash.slice(1)}`;
  const select = async (page: Page, index: number) => {
    const saved = page.waitForResponse((response) => response.ok() && response.url().startsWith(`${lessonPath}/views/`) &&
      response.request().method() === "PUT" && typeof response.request().postDataJSON()?.selectedQuestionId === "string");
    await step(page, index).click();
    await expect(step(page, index)).toHaveAttribute("aria-current", "step");
    return saved;
  };

  const second = await context.newPage();
  await second.goto(url);
  const firstSave = await select(first, 1);
  const secondSave = await select(second, 3);
  expect(firstSave.url()).not.toBe(secondSave.url());

  await Promise.all([first.reload(), second.reload()]);
  await expect(step(first, 1)).toHaveAttribute("aria-current", "step");
  await expect(step(second, 3)).toHaveAttribute("aria-current", "step");

  if (process.env.LEARNT_E2E_PROOF === "1") {
    await card(first).screenshot({ path: info.outputPath("first-tab-question.png"), animations: "disabled" });
    await card(second).screenshot({ path: info.outputPath("second-tab-question.png"), animations: "disabled" });
  }

  const fresh = await browser.newContext({ storageState: { cookies: await context.cookies(), origins: [] } });
  try {
    const client = await fresh.newPage();
    await client.goto(url);
    await expect(step(client, 3)).toHaveAttribute("aria-current", "step");

    const windowId = "macview_6aaa2664-a77e-4563-aab6-f67f6a420d21";
    const embedded = await fresh.newPage();
    await embedded.addInitScript((id) => Object.assign(window, { learntMacViewId: id }), windowId);
    await embedded.goto(`${host.origin}/?mac=1${new URL(url).hash}`);
    await expect(step(embedded, 3)).toHaveAttribute("aria-current", "step");
    const macSave = await select(embedded, 4);
    const macViewUrl = `${lessonPath}/views/${windowId}`;
    expect(macSave.url()).toBe(macViewUrl);
    const { view } = await macSave.json();

    const reloadFromHost = async () => {
      await embedded.evaluate(() => {
        for (const key of Object.keys(localStorage)) if (key.startsWith("learnt:view:")) localStorage.removeItem(key);
      });
      const restored = embedded.waitForResponse((response) => response.ok() &&
        response.request().method() === "GET" && response.url().startsWith(`${macViewUrl}?`));
      await embedded.reload();
      return (await (await restored).json()).view.selectedQuestionId;
    };
    // A later selection from another window does not replace this Mac window's host record.
    await select(second, 2);
    expect(await reloadFromHost()).toBe(view.selectedQuestionId);
    await expect(step(embedded, 4)).toHaveAttribute("aria-current", "step");

    // A saved ID may refer to a card that is no longer available.
    const stale = await embedded.request.put(macViewUrl, {
      headers: { Origin: host.origin },
      data: { viewport: view.viewport, selectedObjectId: view.selectedObjectId, selectedQuestionId: "unavailable", split: view.split },
    });
    expect(stale.ok(), await stale.text()).toBe(true);
    expect(await reloadFromHost()).toBe("unavailable");
    await expect(step(embedded, 0)).toHaveAttribute("aria-current", "step");
  } finally {
    await fresh.close();
  }

  const response = await first.request.get(`${lessonPath}/questions`);
  expect(response.ok()).toBe(true);
  const { questions } = await response.json();
  expect(questions.map(({ attempts }: { attempts: unknown[] }) => attempts)).toEqual([[], [], [], [], []]);
});

test("answers five classroom formats and reopens the submitted code", async ({ page, browser, host }, testInfo) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Give me a short Python quiz");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();

  const card = page.getByRole("region", { name: "Question", exact: true });
  const next = (index: number) => card.getByTestId("question-step").nth(index).click();
  const submit = () => card.getByTestId("check-answer").click();
  const feedback = card.getByTestId("answer-result");

  await card.getByRole("radio", { name: "False", exact: true }).check();
  await expect(feedback).toHaveCount(0);
  await submit();
  await expect(feedback).toContainText("Correct");

  await next(1);
  await card.getByRole("radio", { name: "Dictionary" }).check();
  await submit();
  await expect(feedback).toContainText("Correct");

  await next(2);
  await card.getByRole("checkbox", { name: "list()", exact: true }).check();
  await submit();
  await expect(feedback).toContainText("Not yet");
  await card.getByRole("checkbox", { name: "[]", exact: true }).check();
  await card.getByRole("checkbox", { name: "list()", exact: true }).check();
  await submit();
  await expect(feedback).toContainText("Correct");

  await next(3);
  await card.getByRole("textbox", { name: "Your answer" }).fill("Use a tuple for a fixed sequence of values.");
  await submit();
  await expect(feedback).toContainText("Submitted for review");
  await expect(card.getByRole("button", { name: "Show answer", exact: true })).toHaveCount(0);

  await next(4);
  const code = "def square(number):\n    return number * number\n";
  const saved = page.waitForResponse((res) => res.url().endsWith("/code/answer-draft") && res.ok());
  await card.getByRole("textbox", { name: "Your code" }).fill(code);
  await saved;
  const other = await browser.newContext({ storageState: await page.context().storageState() });
  try {
    const second = await other.newPage();
    await second.goto(page.url());
    const secondCard = second.getByRole("region", { name: "Question", exact: true });
    await secondCard.getByTestId("question-step").nth(4).click();
    await expect(secondCard.getByRole("textbox", { name: "Your code" })).toHaveValue(code);
    await expect(secondCard.getByTestId("answer-result")).toHaveCount(0);
    await submit();
    await expect(secondCard.getByRole("textbox", { name: "Your code" })).toHaveValue("");
    await expect(secondCard.getByTestId("answer-result")).toContainText("Submitted for review");
  } finally {
    await other.close();
  }
  await expect(feedback).toContainText("Submitted for review");
  await card.getByRole("button", { name: "Open attempt 1 as submitted" }).click();
  await expect(card.getByRole("textbox", { name: "Your code" })).toHaveValue(code);
  await expect(card.getByRole("textbox", { name: "Your code" })).toHaveAttribute("readonly", "");
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await card.screenshot({ path: testInfo.outputPath("classroom-code-attempt.png"), animations: "disabled" });
  }
});

test("pausing restores all five versioned classroom answer formats", async ({ page, host }) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Give me a short Python quiz");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  await expect(page.getByTestId("tutor-message")).toHaveCount(1);

  const card = page.getByTestId("question-card");
  const step = (index: number) => card.getByTestId("question-step").nth(index);
  const drafts = [
    { role: "radio", choices: ["False"] },
    { role: "radio", choices: ["Dictionary"] },
    { role: "checkbox", choices: ["[]", "list()"] },
    { role: "textbox", name: "Your answer", text: "Use a tuple for fixed values." },
    { role: "textbox", name: "Your code", text: "def square(value):\n    return value * value\n" },
  ] as const;
  let rejectCodeSave = true;
  await page.route("**/questions/code/answer-draft", (route) => rejectCodeSave ? route.abort() : route.continue());
  for (const [index, draft] of drafts.entries()) {
    rejectCodeSave = index === 4;
    await step(index).click();
    if (draft.role === "textbox") await card.getByRole(draft.role, { name: draft.name }).fill(draft.text);
    else for (const name of draft.choices) await card.getByRole(draft.role, { name, exact: true }).check();

    const draftWrite = index === 4
      ? page.waitForEvent("requestfailed", { predicate: (request) => request.url().endsWith("/code/answer-draft") })
      : page.waitForResponse((response) => response.url().endsWith("/answer-draft") && response.ok());
    await card.getByTestId("practice-freeform").click();
    await draftWrite;
    await page.reload();
    rejectCodeSave = false;
    await page.getByRole("button", { name: "Return to question", exact: true }).click();
    await expect(step(index)).toHaveAttribute("aria-current", "step");
    if (draft.role === "textbox") await expect(card.getByRole(draft.role, { name: draft.name })).toHaveValue(draft.text);
    else for (const name of draft.choices) await expect(card.getByRole(draft.role, { name, exact: true })).toBeChecked();
    await expect(card.getByTestId("answer-result")).toHaveCount(0);
  }
});
