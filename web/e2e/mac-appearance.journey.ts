import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

test("the embedded Mac classroom applies device settings and keeps the lesson's saved split", async ({ page, host }) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Why does a compass point north?");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  const canvas = page.getByRole("region", { name: "Canvas", exact: true });
  await expect(canvas.locator(".cobj--ellipse")).toHaveCount(1);
  const lesson = new URL(page.url()).hash;
  const lessonId = lesson.split("/").at(-1)!;
  const separator = page.getByRole("separator", { name: "Resize chat and canvas" });
  await expect(separator).toHaveAttribute("aria-valuenow", "34");

  await page.goto(`${host.origin}/?mac=1${lesson}`);
  const applyMacAppearance = (split: number, mathKeyboard: boolean) => page.evaluate((appearance) => {
    Object.assign(window, { learntMacAppearance: appearance });
    window.dispatchEvent(new Event("learnt:mac-appearance"));
  }, { split, mathKeyboard });
  const sendMacShortcut = (action: "equation" | "ask") => page.evaluate((action) => {
    window.dispatchEvent(new CustomEvent("learnt:mac-shortcut", { detail: { action } }));
  }, action);

  await expect(separator).toBeVisible();
  await applyMacAppearance(45, false);
  await expect(separator).toHaveAttribute("aria-valuenow", "45");
  const keypad = page.getByRole("group", { name: "On-screen math keyboard" });
  const source = page.getByRole("textbox", { name: "LaTeX", exact: true });
  await expect(page.getByRole("button", { name: "Equation", exact: true })).toBeEnabled();
  await sendMacShortcut("equation");
  await expect(source).toBeVisible();
  await expect(keypad).toHaveCount(0);
  await applyMacAppearance(55, true);
  await expect(separator).toHaveAttribute("aria-valuenow", "55");
  await expect(keypad.getByRole("button", { name: "Fraction" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  const ring = canvas.locator(".cobj--ellipse");
  await ring.click();
  await expect(canvas.getByRole("button", { name: "Ask about this", exact: true })).toBeVisible();
  await sendMacShortcut("ask");
  await expect(page.getByRole("button", { name: "Remove selection" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeFocused();

  const savedSplit = page.waitForResponse((response) =>
    response.ok() && response.request().method() === "PUT" &&
    response.url().startsWith(`${host.origin}/api/v1/lessons/${lessonId}/views/`) &&
    response.request().postDataJSON().split === 0.53);
  await separator.press("ArrowLeft");
  await expect(separator).toHaveAttribute("aria-valuenow", "53");
  await applyMacAppearance(45, false);
  await expect(separator).toHaveAttribute("aria-valuenow", "53");
  await savedSplit;
  await page.evaluate((id) => {
    localStorage.removeItem(`learnt:split:${id}`);
    localStorage.removeItem(`learnt:view:${id}`);
  }, lessonId);
  await page.reload();
  await applyMacAppearance(45, false);
  await expect(separator).toHaveAttribute("aria-valuenow", "53");
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("learnt:appearance")!).split)).toBe(34);
});
