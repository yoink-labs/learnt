import { expect } from "@playwright/test";
import type { LessonSnapshot } from "@learnt/protocol";
import sharp from "sharp";
import { test } from "./fixtures.ts";

test("edits handwritten words beside equations and reopens them with the original photo", async ({ page, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const holdFrame = async () => {
    if (proof) await page.waitForTimeout(800);
  };
  const png = await sharp(Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="420" height="480" viewBox="0 0 420 480">
      <rect width="420" height="480" fill="#f5efdc"/>
      <path d="M0 110H420 M0 172H420 M0 234H420 M0 296H420 M0 358H420 M0 420H420" stroke="#9fbacb"/>
      <path d="M42 0V480" stroke="#d49489"/>
      <g font-family="cursive" font-style="italic" font-size="30" fill="#173752">
        <text x="62" y="101" transform="rotate(-2 62 101)">2x + 5 = 17</text>
        <text x="64" y="164" transform="rotate(1 64 164)">2x = 13</text>
        <text x="61" y="225" transform="rotate(-2 61 225)">Divide both sides by two.</text>
        <text x="65" y="288">x = 6</text>
      </g>
    </svg>`)).png().toBuffer();
  await page.goto(host.signIn);
  const created = await page.request.post(`${host.origin}/api/v1/lessons`, {
    headers: { Origin: host.origin },
    data: { commandId: crypto.randomUUID(), title: "Handwritten algebra" },
  });
  expect(created.ok()).toBe(true);
  const { lessonId } = await created.json();
  const url = `${host.origin}/#/lessons/${lessonId}`;
  await page.goto(url);
  const canvasTab = page.getByRole("tab", { name: "Canvas", exact: true });
  await canvasTab.click();
  await page.getByLabel("Attach to canvas", { exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /^Choose file/ }).click();
  await (await chooser).setFiles({ name: "Algebra worksheet.png", mimeType: "image/png", buffer: png });
  const photo = page.locator(".cobj--image");
  await expect(photo).toBeVisible();
  await photo.click();
  await holdFrame();
  await page.getByRole("button", { name: "Transcribe", exact: true }).click();
  const lines = page.locator(".cobj__transcription");
  await expect(lines.locator(".cobj__line-number")).toHaveText(["1", "2", "3", "4"]);
  const equation = lines.nth(1);
  const prose = lines.nth(2);
  await expect(equation.getByRole("region", { name: "2x=13" })).toBeVisible();
  await expect(prose).toHaveText("3Divide by two.Check this reading");
  await holdFrame();

  await page.getByRole("button", { name: /^Transcription line 3/ }).click();
  await page.getByRole("button", { name: "Edit line 3", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Transcription text", exact: true });
  await expect(editor).toHaveValue("Divide by two.");
  const corrected = "Divide both sides by two.";
  await editor.fill(corrected);
  await holdFrame();
  const saved = page.waitForResponse((response) =>
    response.url().endsWith("/commands") && response.request().postDataJSON()?.patch?.text === corrected && response.ok());
  await editor.press("Enter");
  await saved;
  await expect(prose).toHaveText("3" + corrected);
  await holdFrame();

  const asset = await photo.locator("image").getAttribute("href");
  expect(asset).toBeTruthy();
  await host.restart();
  await page.reload();
  await canvasTab.click();
  await expect(lines.locator(".cobj__line-number")).toHaveText(["1", "2", "3", "4"]);
  await expect(prose.getByText(corrected, { exact: true })).toBeVisible();
  await expect(prose.locator(".equation")).toHaveCount(0);
  await expect(equation.getByRole("region", { name: "2x=13" })).toBeVisible();
  await expect(equation.getByText("Check this reading")).toBeVisible();
  await expect(photo.locator("image")).toHaveAttribute("href", asset!);
  const original = await page.request.get(new URL(asset!, host.origin).href);
  expect(original.ok()).toBe(true);
  expect(await original.body()).toEqual(png);
  const snapshot = await page.request.get(`${host.origin}/api/v1/lessons/${lessonId}/snapshot`);
  const { objects } = await snapshot.json() as LessonSnapshot;
  const source = objects.find((object) => object.kind === "image");
  expect(objects.find((object) => object.transcription?.line === 3)).toMatchObject({
    anchorId: source?.id, revision: 2, text: corrected, transcription: { format: "text", line: 3, photoRevision: 1 },
  });
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("transcription-after-restart.png") });
    await holdFrame();
    await page.close();
  }
});
