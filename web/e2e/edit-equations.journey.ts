import { expect, type Page } from "@playwright/test";
import type { CanvasObject, CommandReceipt, CreateLessonResult, LessonQuestions } from "@learnt/protocol";
import { test } from "./fixtures.ts";

function postCommands(page: Page, origin: string) {
  return async <Result>(path: string, data: object) => {
    const response = await page.request.post(`${origin}/api/v1${path}`, {
      headers: { Origin: origin }, data: { commandId: crypto.randomUUID(), ...data },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json() as CommandReceipt<Result>).result;
  };
}

test("copies inline and block LaTeX from a graded question without submitting the draft", async ({ page, host, context }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: host.origin });
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Give me a fraction addition question with LaTeX equations.");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();

  const card = page.getByTestId("question-card");
  const answer = card.getByRole("textbox", { name: "Your answer", exact: true });
  const check = card.getByRole("button", { name: "Check my answer", exact: true });
  await answer.fill("11/12");
  await check.click();
  await expect(card.getByTestId("answer-result")).toContainText("Correct");

  const lesson = new URL(page.url()).hash.slice(1).split("?")[0];
  const readQuestion = async () => {
    const response = await page.request.get(`${host.origin}/api/v1${lesson}/questions`);
    expect(response.ok()).toBe(true);
    const { questions } = await response.json() as LessonQuestions;
    expect(questions).toHaveLength(1);
    return questions[0]!;
  };
  const { question, attempts } = await readQuestion();
  expect(attempts).toHaveLength(1);
  const inlineSource = String.raw`\frac{1}{4}`;
  const blockSource = String.raw`\frac{1}{4}  +  \frac{2}{3}`;
  expect(question.prompt).toContain(`$${inlineSource}$`);
  expect(question.prompt).toContain(`$$${blockSource}$$`);

  const draft = "3/12 + 8/12";
  await answer.fill(draft);
  const submissions: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/commands")) {
      const body = request.postDataJSON();
      if (body?.kind === "question.submit") submissions.push(body);
    }
  });

  const prompt = card.locator(".question-card__prompt");
  const inline = prompt.locator(".equation:not(.equation--block)");
  const block = prompt.locator(".equation--block");
  await expect(inline.locator("math")).toBeVisible();
  await expect(block.locator("math")).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(block.getByRole("button", { name: "Copy LaTeX", exact: true })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(block.getByRole("region")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(inline.getByRole("button", { name: "Copy LaTeX", exact: true })).toBeFocused();
  if (proof) await page.waitForTimeout(700);

  await page.keyboard.press("Enter");
  await expect(inline.getByRole("button", { name: "Copied", exact: true })).toBeFocused();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(inlineSource);
  await expect(answer).toHaveValue(draft);
  if (proof) await page.waitForTimeout(900);

  await page.keyboard.press("Tab");
  await expect(block.getByRole("region")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(block.getByRole("button", { name: "Copy LaTeX", exact: true })).toBeFocused();
  if (proof) {
    await card.screenshot({ path: testInfo.outputPath("question-copy-latex.png") });
    await page.waitForTimeout(500);
  }
  await page.keyboard.press("Space");
  await expect(block.getByRole("button", { name: "Copied", exact: true })).toBeFocused();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(blockSource);
  await expect(answer).toHaveValue(draft);
  await expect(check).toBeEnabled();
  expect((await readQuestion()).attempts).toEqual(attempts);
  expect(submissions).toEqual([]);
  if (proof) await page.waitForTimeout(1200);
});

test("inserts a step after the selected line of a saved notebook derivation", async ({ page, host }) => {
  await page.goto(host.signIn);
  const post = postCommands(page, host.origin);
  const { lesson: { id } } = await post<CreateLessonResult>("/lessons", { title: "Solving a linear equation" });
  const lesson = `/lessons/${id}`;
  const original = String.raw`3x + 6 = 21\\3x = 15\\x = 5`;
  const step = "3x + 6 - 6 = 21 - 6";
  const updated = String.raw`3x + 6 = 21\\${step}\\3x = 15\\x = 5`;
  await post(`${lesson}/commands`, {
    kind: "notebook.compose", pageId: "derivation", title: "Solving for x",
    blocks: [{ id: "derivation-passage", kind: "passage", text: `$$${original}$$` }],
  });

  await page.goto(`${host.origin}/#${lesson}?notebook=derivation`);
  const passage = page.getByRole("region", { name: "Notebook passage" });
  await passage.getByRole("button", { name: `Edit equation: ${original}`, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Equation editor" });
  await dialog.getByRole("button", { name: /^Line 3 / }).click();
  await dialog.getByRole("button", { name: /^Line 1 / }).click();
  await dialog.getByRole("button", { name: "Insert after line 1", exact: true }).click();
  const line2 = dialog.getByRole("textbox", { name: "LaTeX for line 2", exact: true });
  await expect(line2).toBeFocused();
  await expect(line2).toHaveValue("");
  await line2.fill(step);
  await dialog.getByRole("button", { name: "Save equation", exact: true }).click();

  const equation = passage.getByRole("button", { name: `Edit equation: ${updated}`, exact: true });
  await expect(equation).toBeFocused();
  await page.reload();
  await expect(equation).toHaveAttribute("aria-label", `Edit equation: ${updated}`);
  const equalsSigns = equation.locator("math mtr mo").filter({ hasText: /^=$/ });
  await expect(equalsSigns).toHaveCount(4);
  const positions = await equalsSigns.evaluateAll((signs) => signs.map((sign) => sign.getBoundingClientRect().left));
  expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(1);
});

test("copies and edits the selected saved equation in a notebook passage and canvas note", async ({ page, host, context }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: host.origin });
  await page.goto(host.signIn);
  const post = postCommands(page, host.origin);
  const { lesson: { id } } = await post<CreateLessonResult>("/lessons", { title: "Comparing two expressions" });
  const lesson = `/lessons/${id}`;
  const commands = `${lesson}/commands`;
  const passageSource = String.raw`\frac{1}{2}  + x^2`;
  const noteSource = String.raw`y^2  - \frac{3}{4}`;
  const originalPassage = `**First** $x^2$, then $${passageSource}$. Keep the \`literal $x^2$\`.`;
  const savedPassage = "**First** $x^2$, then $x^3$. Keep the `literal $x^2$`.";
  const originalNote = `First $y^2$, then $$${noteSource}$$. Keep this text.`;
  const savedNote = "First $y^2$, then $$y^4$$. Keep this text.";
  await post(commands, {
    kind: "notebook.compose", pageId: "comparison", title: "Two expressions",
    blocks: [{ id: "comparison-passage", kind: "passage", text: originalPassage }],
  });
  await post(commands, {
    kind: "object.create", objectId: "comparison-note",
    object: { kind: "text", x: 270, y: 130, width: 360, height: 126, text: originalNote },
  });
  await post(commands, { kind: "message.send", text: "How does $x^2$ grow?" });

  await page.goto(`${host.origin}/#${lesson}?notebook=comparison`);
  const notebook = page.getByRole("region", { name: "Lesson notebook" });
  const passage = notebook.getByRole("region", { name: "Notebook passage" });
  const passageEdits = passage.getByRole("button", { name: /^Edit equation:/ });
  const dialog = page.getByRole("dialog", { name: "Equation editor" });
  const latex = dialog.getByRole("textbox", { name: "LaTeX", exact: true });
  const block = dialog.getByRole("checkbox", { name: "Block" });
  const save = dialog.getByRole("button", { name: "Save equation", exact: true });

  await expect(passageEdits).toHaveCount(2);
  await expect(passageEdits.nth(1).locator("math")).toBeVisible();
  const passageCopy = passage.locator(".equation").nth(1).getByRole("button", { name: "Copy LaTeX", exact: true });
  await passageEdits.nth(1).focus();
  await page.keyboard.press("Tab");
  await expect(passageCopy).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(passage.getByRole("button", { name: "Copied", exact: true })).toBeFocused();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(passageSource);
  await expect(dialog).toHaveCount(0);
  if (proof) await page.waitForTimeout(700);
  await page.keyboard.press("Shift+Tab");
  await expect(passageEdits.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(latex).toBeFocused();
  await expect(latex).toHaveValue(passageSource);
  await expect(block).not.toBeChecked();
  if (proof) await page.waitForTimeout(550);
  await latex.fill("x^9");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(passageEdits.nth(1)).toBeFocused();
  await expect(passageEdits).toHaveCount(2);

  await passageEdits.nth(1).locator("math").click();
  await expect(latex).toHaveValue(passageSource);
  await latex.fill("x^3");
  if (proof) {
    await expect(dialog.locator("math")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("notebook-equation-editor.png") });
    await page.waitForTimeout(800);
  }
  await save.click();
  const reopenedPassage = passage.getByRole("button", { name: "Edit equation: x^3", exact: true });
  await expect(reopenedPassage).toBeFocused();
  await expect(passageEdits).toHaveCount(2);
  await expect(passage.getByRole("button", { name: "Copied", exact: true })).toHaveCount(0);
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("denied")); });
  await passage.getByRole("button", { name: "Copy LaTeX", exact: true }).nth(1).click();
  await expect(passage.getByRole("button", { name: "Copy failed", exact: true })).toBeFocused();
  await expect(dialog).toHaveCount(0);
  await expect(reopenedPassage).toBeVisible();
  if (proof) await page.waitForTimeout(700);
  await page.reload();
  await reopenedPassage.click();
  await expect(latex).toHaveValue("x^3");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await passage.getByRole("button", { name: "Edit passage" }).click();
  await expect(notebook.getByRole("textbox", { name: "Passage" })).toHaveValue(savedPassage);
  await notebook.getByRole("button", { name: "Cancel", exact: true }).click();

  const conversation = page.getByRole("region", { name: "Conversation" });
  const learnerMessage = conversation.locator(".msg--learner").filter({ hasText: "How does" });
  await expect(learnerMessage.getByRole("button", { name: /Edit equation/ })).toHaveCount(0);
  const copy = learnerMessage.getByRole("button", { name: "Copy LaTeX" });
  await copy.click();
  await expect(learnerMessage.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("x^2");

  await page.getByRole("tab", { name: "Canvas", exact: true }).click();
  const note = page.locator('[data-object-id="comparison-note"]');
  const noteEdits = note.getByRole("button", { name: /^Edit equation:/ });
  await expect(noteEdits).toHaveCount(2);
  await expect(noteEdits.nth(1).locator("math")).toBeVisible();
  const noteCopy = note.locator(".equation--block").getByRole("button", { name: "Copy LaTeX", exact: true });
  await noteEdits.nth(1).focus();
  await page.keyboard.press("Tab");
  await expect(noteCopy).toBeFocused();
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("canvas-copy-latex.png") });
    await page.waitForTimeout(700);
  }
  await page.keyboard.press("Enter");
  await expect(note.getByRole("button", { name: "Copied", exact: true })).toBeFocused();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(noteSource);
  await expect(dialog).toHaveCount(0);
  if (proof) await page.waitForTimeout(700);
  await page.keyboard.press("Shift+Tab");
  await expect(noteEdits.nth(1)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(latex).toBeFocused();
  await expect(latex).toHaveValue(noteSource);
  await expect(block).toBeChecked();
  await latex.fill("y^9");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(noteEdits.nth(1)).toBeFocused();
  await expect(noteEdits).toHaveCount(2);

  await noteEdits.nth(1).locator("math").click();
  await latex.fill("y^4");
  if (proof) {
    await expect(dialog.locator("math")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("canvas-equation-editor.png") });
    await page.waitForTimeout(800);
  }
  await save.click();
  const reopenedNote = note.getByRole("button", { name: "Edit equation: y^4", exact: true });
  await expect(reopenedNote).toBeFocused();
  await expect(noteEdits).toHaveCount(2);
  await expect(note.getByRole("button", { name: "Copied", exact: true })).toHaveCount(0);
  const noteBox = await note.boundingBox();
  await note.getByRole("button", { name: "Copy LaTeX", exact: true }).nth(0).dblclick();
  await expect(note.getByRole("button", { name: "Copied", exact: true })).toBeFocused();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("y^2");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".canvas__edit-form")).toHaveCount(0);
  expect(await note.boundingBox()).toEqual(noteBox);
  await page.evaluate(() => { navigator.clipboard.writeText = () => Promise.reject(new Error("denied")); });
  await note.getByRole("button", { name: "Copy LaTeX", exact: true }).click();
  await expect(note.getByRole("button", { name: "Copy failed", exact: true })).toBeFocused();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".canvas__edit-form")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("y^2");
  await expect.poll(async () => {
    const response = await page.request.get(`${host.origin}/api/v1${lesson}/objects`);
    expect(response.ok()).toBe(true);
    const { objects } = await response.json() as { objects: CanvasObject[] };
    return objects.find(({ id }) => id === "comparison-note")?.text;
  }).toBe(savedNote);
  await reopenedNote.click();
  await expect(latex).toHaveValue("y^4");
  await expect(block).toBeChecked();
  if (proof) await page.waitForTimeout(650);
  await page.keyboard.press("Escape");
  await expect(reopenedNote).toBeFocused();

  const history = page.getByRole("slider", { name: "History" });
  const preview = page.getByTestId("history-preview");
  await expect(history).toBeEnabled();
  await history.press("Home");
  await expect(preview).toContainText("Step 0 of");
  await history.press("ArrowRight");
  await expect(preview).toContainText("Step 1 of");
  await expect(note.locator("math")).toHaveCount(2);
  await expect(note.getByRole("button", { name: /Edit equation/ })).toHaveCount(0);
  await note.locator("math").nth(1).click();
  await expect(dialog).toHaveCount(0);
  if (proof) {
    await page.waitForTimeout(700);
    await page.close();
  }
});
