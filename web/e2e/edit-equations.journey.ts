import { expect } from "@playwright/test";
import type { CanvasObject, CommandReceipt, CreateLessonResult } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("edits the selected rendered equation in a notebook passage and canvas note", async ({ page, host, context }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: host.origin });
  await page.goto(host.signIn);
  const post = async <Result>(path: string, data: object) => {
    const response = await page.request.post(`${host.origin}/api/v1${path}`, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...data },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json() as CommandReceipt<Result>).result;
  };
  const { lesson: { id } } = await post<CreateLessonResult>("/lessons", { title: "Comparing two expressions" });
  const lesson = `/lessons/${id}`;
  const commands = `${lesson}/commands`;
  const originalPassage = "**First** $x^2$, then $x^2$. Keep the `literal $x^2$`.";
  const savedPassage = "**First** $x^2$, then $x^3$. Keep the `literal $x^2$`.";
  const originalNote = "First $y^2$, then $$y^2$$. Keep this text.";
  const savedNote = "First $y^2$, then $$y^4$$. Keep this text.";
  await post(commands, {
    kind: "notebook.compose", pageId: "comparison", title: "Two expressions",
    blocks: [{ id: "comparison-passage", kind: "passage", text: originalPassage }],
  });
  await post(commands, {
    kind: "object.create", objectId: "comparison-note",
    object: { kind: "text", x: 110, y: 130, width: 360, height: 126, text: originalNote },
  });
  await post(commands, { kind: "message.send", text: "How does $x^2$ grow?" });

  await page.goto(`${host.origin}/#${lesson}?notebook=comparison`);
  const notebook = page.getByRole("region", { name: "Lesson notebook" });
  const passage = notebook.getByRole("region", { name: "Notebook passage" });
  const passageEdits = passage.getByRole("button", { name: "Edit equation: x^2", exact: true });
  const dialog = page.getByRole("dialog", { name: "Equation editor" });
  const latex = dialog.getByRole("textbox", { name: "LaTeX", exact: true });
  const block = dialog.getByRole("checkbox", { name: "Block" });
  const save = dialog.getByRole("button", { name: "Save equation", exact: true });

  await expect(passageEdits).toHaveCount(2);
  await expect(passageEdits.nth(1).locator("math")).toBeVisible();
  await passageEdits.nth(0).focus();
  await page.keyboard.press("Tab");
  await expect(passageEdits.nth(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(latex).toBeFocused();
  await expect(latex).toHaveValue("x^2");
  await expect(block).not.toBeChecked();
  if (proof) await page.waitForTimeout(550);
  await latex.fill("x^9");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(passageEdits.nth(1)).toBeFocused();
  await expect(passageEdits).toHaveCount(2);

  await passageEdits.nth(1).locator("math").click();
  await expect(latex).toHaveValue("x^2");
  await latex.fill("x^3");
  if (proof) {
    await expect(dialog.locator("math")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("notebook-equation-editor.png") });
    await page.waitForTimeout(800);
  }
  await save.click();
  const reopenedPassage = passage.getByRole("button", { name: "Edit equation: x^3", exact: true });
  await expect(reopenedPassage).toBeFocused();
  await expect(passageEdits).toHaveCount(1);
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
  const noteEdits = note.getByRole("button", { name: "Edit equation: y^2", exact: true });
  await expect(noteEdits).toHaveCount(2);
  await noteEdits.nth(0).focus();
  await page.keyboard.press("Tab");
  await expect(noteEdits.nth(1)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(latex).toBeFocused();
  await expect(latex).toHaveValue("y^2");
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
  await expect(noteEdits).toHaveCount(1);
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
