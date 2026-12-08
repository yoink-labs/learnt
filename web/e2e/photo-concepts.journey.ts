import { expect } from "@playwright/test";
import type { ConceptGraph, LessonSnapshot } from "@learnt/protocol";
import sharp from "sharp";
import { test } from "./fixtures.ts";

const proof = process.env.LEARNT_E2E_PROOF === "1";
if (proof) test.use({ deviceScaleFactor: 2 });

test("links a photographed worksheet from another lesson and reopens its editable transcription after restart", async ({ page, host }, testInfo) => {
  const holdFrame = async () => {
    if (proof) await page.waitForTimeout(850);
  };
  const png = await sharp(Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="420" height="480">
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
  const api = host.origin + "/api/v1";
  const headers = { Origin: host.origin };
  async function post(path: string, data: object) {
    const response = await page.request.post(api + path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const { lessonId: original } = await post("/lessons", { commandId: "worksheet", title: "Handwritten algebra" });
  const { lessonId: other } = await post("/lessons", { commandId: "equations", title: "Balancing equations" });
  const evidence = "Subtract five from both sides to keep the equation balanced.";
  const { result: { messageId } } = await post(`/lessons/${other}/commands`, {
    commandId: "balance-passage", kind: "message.send", text: evidence,
  });
  const upload = await page.request.post(api + "/assets", {
    headers: { ...headers, "Content-Type": "image/png" }, data: png,
  });
  expect(upload.ok(), await upload.text()).toBe(true);
  const { hash } = await upload.json();
  const canvas = page.getByRole("tab", { name: "Canvas", exact: true });
  const lines = page.locator(".cobj__transcription");
  async function place(lessonId: string, caption: string) {
    const { result: { object } } = await post(`/lessons/${lessonId}/commands`, {
      commandId: `place-${lessonId}`, kind: "object.create",
      importSource: { name: "Algebra worksheet.png", source: "web" },
      object: { kind: "image", assetHash: hash, x: 60, y: 80, width: 340, height: 389 },
    });
    await page.goto(`${host.origin}/#/lessons/${lessonId}`);
    await page.getByRole("button", { name: "Assets", exact: true }).click();
    const assets = page.getByRole("dialog", { name: "Lesson assets" });
    await assets.getByRole("button", { name: "Add caption" }).click();
    await assets.getByRole("textbox", { name: "Caption", exact: true }).fill(caption);
    await assets.getByRole("button", { name: "Save caption" }).click();
    await expect(assets.getByText(caption, { exact: true })).toBeVisible();
    await assets.getByRole("button", { name: "Close assets", exact: true }).click();
    return object.id as string;
  }
  // Create the duplicate placement first so a hash-only lookup can pick the wrong lesson.
  const duplicateId = await place(other, "Spare copy for class");
  const photoId = await place(original, "Practice worksheet by hand");
  const photo = page.locator(`[data-object-id="${photoId}"]`);
  await canvas.click();
  await photo.click();
  await page.getByRole("button", { name: "Transcribe", exact: true }).click();
  await expect(lines.locator(".cobj__line-number")).toHaveText(["1", "2", "3", "4"]);

  await page.goto(`${host.origin}/#/lessons/${other}`);
  await page.locator(`[data-message-id="${messageId}"]`).getByRole("button", { name: "Message actions" }).click();
  await page.getByRole("button", { name: "Connect passage" }).click();
  const panel = page.getByRole("complementary", { name: "Lesson connections" });
  const search = panel.getByRole("searchbox", { name: "Search library" });
  await search.fill("worksheet by hand");
  await expect(panel.getByTestId("search-no-match")).toBeVisible();
  await panel.getByRole("button", { name: "Find a photographed page" }).click();
  await search.fill("spare copy for class");
  await expect(panel.getByTestId("search-no-match")).toContainText("spare copy for class");
  await search.fill("$2x=13$");
  await expect(panel.getByTestId("search-hit").filter({ hasText: "Handwritten algebra" })).toHaveCount(1);
  await search.fill("worksheet by hand");
  await panel.getByRole("button", { name: /Handwritten algebra/ }).click();
  await holdFrame();
  await panel.getByRole("button", { name: "Use this photo" }).click();
  await panel.getByRole("button", { name: "Find and save connection" }).click();
  await expect(panel.getByRole("status")).toHaveText("Connection saved");
  await expect(panel.getByRole("link", { name: "Open photo and transcription" })).toBeVisible();
  await holdFrame();

  const connect = (lessonId: string, objectId: string) => page.request.post(api + "/concepts/connect", {
    headers, data: { commandId: crypto.randomUUID(), source: { kind: "message", lessonId: other, messageId },
      target: { kind: "photo", lessonId, objectId } },
  });
  expect((await connect(other, photoId)).status()).toBe(404);
  expect((await connect(other, duplicateId)).status()).toBe(400);

  await host.restart();
  await page.goto(`${host.origin}/#/concepts`);
  await page.getByRole("button", { name: "Isolating a variable, 1 reference" }).click();
  const appearances = page.getByRole("complementary", { name: "Isolating a variable" }).locator("section").filter({
    has: page.getByRole("heading", { name: "Appearances", exact: true }),
  });
  const appearance = appearances.getByRole("link", {
    name: "Open photo and transcription",
  });
  await expect(appearance).toHaveAttribute("href", `#/lessons/${original}?object=${photoId}`);
  await holdFrame();
  await appearance.click();
  await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByText("Handwritten algebra")).toBeVisible();
  await expect(photo).toBeFocused();
  await expect(page.locator(`[data-object-id="${duplicateId}"]`)).toHaveCount(0);
  await expect(lines.locator(".cobj__line-number")).toHaveText(["1", "2", "3", "4"]);
  await expect(lines.nth(1).getByRole("region", { name: "2x=13" })).toBeInViewport();
  await holdFrame();
  const asset = await photo.locator("image").getAttribute("href");
  expect(asset).toBeTruthy();
  expect(await (await page.request.get(new URL(asset!, host.origin).href)).body()).toEqual(png);

  await page.getByRole("button", { name: /^Transcription line 3/ }).click();
  await page.getByRole("button", { name: "Edit line 3", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Transcription text", exact: true });
  await expect(editor).toHaveValue("Divide by two.");
  const corrected = "Divide both sides by two.";
  await editor.fill(corrected);
  await editor.press("Enter");
  await expect(lines.nth(2).getByText(corrected, { exact: true })).toBeVisible();
  const snapshot = await page.request.get(api + `/lessons/${original}/snapshot`);
  const { objects } = await snapshot.json() as LessonSnapshot;
  expect(objects.find((object) => object.transcription?.line === 3)).toMatchObject({
    anchorId: photoId, text: corrected, revision: 2,
  });
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("linked-photo-and-transcription.png") });
    await holdFrame();
    await page.close();
  }

  await post(`/lessons/${original}/commands`, {
    commandId: "remove-photo", kind: "object.delete", objectId: photoId, expectedRevision: 1,
  });
  const graph: ConceptGraph = await (await page.request.get(api + "/concepts")).json();
  expect(graph.connections[0]?.target).toMatchObject({ available: false, quote: "Divide by two." });
});
