import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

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
