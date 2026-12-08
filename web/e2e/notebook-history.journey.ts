import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

test("reads the tutor’s original passage after a correction, rename, move and reload", async ({ page, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const original = "Where two rings cross, both distance measurements agree. A third ring can resolve the ambiguity.";
  const corrected = "Two distance rings can cross twice. A third range can distinguish those two candidate positions.";
  const title = "Checking the two crossings";
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("How do distance rings help locate a receiver?");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  const chat = page.getByRole("region", { name: "Conversation" });
  await expect(chat.getByTestId("tutor-message").last()).toBeVisible();
  await chat.getByRole("textbox", { name: "Message", exact: true }).fill("Create a notebook page for this example.");
  await chat.getByRole("button", { name: "Send", exact: true }).click();
  await expect(chat.getByTestId("tutor-message").last()).toContainText("Open Notebook");

  const notebookTab = page.getByRole("tab", { name: "Notebook", exact: true });
  await notebookTab.click();
  const notebook = page.getByRole("region", { name: "Lesson notebook" });
  const passage = notebook.getByRole("region", { name: "Notebook passage" });
  const pages = notebook.getByRole("navigation", { name: "Notebook pages" });
  await notebook.getByRole("button", { name: "+ Page" }).click();
  await notebook.getByRole("textbox", { name: "Page title" }).fill("More notes");
  await notebook.getByRole("button", { name: "Save title" }).click();
  await pages.getByRole("button", { name: "Distance rings and range" }).click();
  await expect(notebook.getByRole("button", { name: "Review edit" })).toBeVisible();
  await expect(passage.getByText(original)).toBeVisible();

  if (proof) await page.waitForTimeout(1000);
  await passage.getByRole("button", { name: "Edit passage" }).click();
  await notebook.getByRole("textbox", { name: "Passage", exact: true }).fill(corrected);
  await notebook.getByRole("button", { name: "Save passage" }).click();
  await expect(passage.getByText(corrected)).toBeVisible();
  await expect(notebook.getByRole("button", { name: "Review edit" })).toHaveCount(0);
  if (proof) await page.waitForTimeout(800);

  await notebook.getByRole("button", { name: "Rename", exact: true }).click();
  await notebook.getByRole("textbox", { name: "Page title" }).fill(title);
  await notebook.getByRole("button", { name: "Save title" }).click();
  await expect(notebook.getByRole("heading", { name: title })).toBeVisible();
  await notebook.getByRole("button", { name: "Move page down" }).click();
  await expect(notebook.getByText("Page 2 of 2")).toBeVisible();
  await page.reload();
  await notebookTab.click();
  await pages.getByRole("button", { name: title }).click();
  await expect(notebook.getByText("Page 2 of 2")).toBeVisible();
  await expect(passage.getByText(corrected)).toBeVisible();
  await expect(passage.getByText(original)).toHaveCount(0);

  const toggle = passage.getByText("Passage history", { exact: true });
  await toggle.press("Enter");
  const history = passage.getByRole("region", { name: "Earlier passage wording" });
  await expect(history.getByText(original)).toBeVisible();
  await expect(history.getByText("Tutor", { exact: true })).toBeVisible();
  await expect(history.getByText("Revision 1", { exact: true })).toBeVisible();
  await expect(history.getByText(corrected)).toHaveCount(0);
  await expect(passage.getByText(corrected)).toBeVisible();
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("tutor-wording-after-correction.png") });
    await page.waitForTimeout(1700);
  }
  await toggle.press("Enter");
  await expect(history).toHaveCount(0);
  await expect(passage.getByText(corrected)).toBeVisible();
});
