import { expect } from "@playwright/test";
import type { LessonAsset, SearchResponse } from "@learnt/protocol";
import { referencedPack } from "../../host/test/fixtures/referencedPack.ts";
import { test } from "./fixtures.ts";

const proof = process.env.LEARNT_E2E_PROOF === "1";
if (proof) test.use({ deviceScaleFactor: 2 });

test("finds edited photo captions in the right lesson before and after restart", async ({ page, host }, testInfo) => {
  await page.goto(host.signIn);
  const api = host.origin + "/api/v1";
  const headers = { Origin: host.origin };
  const { shared } = await referencedPack();
  const upload = await page.request.post(api + "/assets", {
    headers: { ...headers, "Content-Type": "image/png" }, data: Buffer.from(shared.data, "base64"),
  });
  expect(upload.ok(), await upload.text()).toBe(true);
  const { hash } = await upload.json();

  async function post(path: string, data: object) {
    const response = await page.request.post(api + path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }

  async function addPhoto(command: string, title: string) {
    const { lessonId } = await post("/lessons", { commandId: command, title });
    const { result: { messageId } } = await post(`/lessons/${lessonId}/commands`, {
      commandId: `${command}-attach`, kind: "message.send", text: "Here is my sketch.",
      attachments: [{ hash, name: "Lever sketch.png", source: "web" }],
    });
    return { lessonId, messageId, path: `/lessons/${lessonId}` };
  }

  async function search(query: string): Promise<SearchResponse["results"]> {
    const response = await page.request.get(api + "/search", { params: { q: query } });
    expect(response.ok()).toBe(true);
    return (await response.json()).results;
  }

  const first = await addPhoto("fulcrum-lesson", "Lever lab");
  const second = await addPhoto("moment-lesson", "Turning forces");
  const firstCommand = (data: object) => post(first.path + "/commands", data);
  const { result: { object } } = await firstCommand({
    commandId: "place-lever", kind: "asset.place", hash, x: 60, y: 80,
  });

  const dialog = page.getByRole("dialog", { name: "Lesson assets" });
  async function openAssets(path: string) {
    await page.goto(`${host.origin}/#${path}`);
    await page.getByRole("button", { name: "Assets", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Lever sketch.png" })).toBeVisible();
  }
  async function saveCaption(button: string, caption: string) {
    await dialog.getByRole("button", { name: button }).click();
    await dialog.getByRole("textbox", { name: "Caption", exact: true }).fill(caption);
    await dialog.getByRole("button", { name: "Save caption" }).click();
    if (caption) await expect(dialog.getByText(caption, { exact: true })).toBeVisible();
    else await expect(dialog.getByRole("button", { name: "Add caption" })).toBeVisible();
  }

  await openAssets(first.path);
  await saveCaption("Add caption", "Pivot under the beam");
  expect(await search("pivot")).toMatchObject([
    { kind: "asset", lessonId: first.lessonId, location: { kind: "object", objectId: object.id } },
  ]);
  const revised = "Counterweight at the short end during calibration";
  await saveCaption("Edit caption", revised);
  expect(await search("pivot")).toEqual([]);
  expect(await search("counterweight")).toMatchObject([{ kind: "asset", lessonId: first.lessonId }]);
  if (proof) await dialog.screenshot({ path: testInfo.outputPath("saved-lesson-caption.png") });

  const secondCaption = "Torque from the longer arm during calibration";
  await openAssets(second.path);
  await saveCaption("Add caption", secondCaption);
  expect(await search("torque")).toMatchObject([
    { kind: "asset", lessonId: second.lessonId, location: { kind: "message", messageId: second.messageId, attachment: { hash, page: 0 } } },
  ]);

  await host.restart();
  for (const [lesson, caption] of [[first, revised], [second, secondCaption]] as const) {
    const response = await page.request.get(api + lesson.path + "/assets");
    expect(response.ok()).toBe(true);
    const { assets }: { assets: LessonAsset[] } = await response.json();
    expect(assets).toMatchObject([{ hash, caption, name: "Lever sketch.png" }]);
  }
  expect(await search("torque")).toMatchObject([{ lessonId: second.lessonId }]);

  async function openResult(query: string, label: string, screenshot?: string) {
    await page.goto(`${host.origin}/#/library?q=${query}`);
    const hits = page.getByTestId("search-hit");
    await expect(hits).toHaveCount(1);
    const open = page.getByRole("link", { name: label });
    await expect(open).toBeVisible();
    if (proof && screenshot) {
      const result = page.getByTestId("search-preview");
      await expect(result.getByRole("img")).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(screenshot), clip: { x: 215, y: 43, width: 1160, height: 552 } });
    }
    await open.click();
  }

  await openResult("counterweight", "Go to photo on canvas", "caption-search-result.png");
  await expect(page.locator(`[data-object-id="${object.id}"]`)).toBeFocused();
  expect(new URLSearchParams(new URL(page.url()).hash.split("?")[1]).has("rev")).toBe(false);

  const passage = "Use a known weight for calibration.";
  await firstCommand({
    commandId: "save-lever-notes", kind: "notebook.compose", pageId: "lever-notes", title: "Lever notes",
    blocks: [
      { id: "setup", kind: "passage", text: "Start by checking the measurement setup." },
      { id: "reference", kind: "passage", text: passage },
    ],
  });
  expect(await search("calibration")).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "asset", location: expect.objectContaining({ kind: "object" }) }),
    expect.objectContaining({ kind: "asset", location: expect.objectContaining({ kind: "message" }) }),
    expect.objectContaining({ kind: "notebook", location: expect.objectContaining({ blockId: "reference", passageRevision: 1 }) }),
  ]));
  await page.goto(`${host.origin}/#${first.path}?notebook=lever-notes&block=setup`);
  await page.locator('[data-notebook-block="setup"]').getByRole("button", { name: "Connect", exact: true }).click();
  const picker = page.getByRole("complementary", { name: "Lesson connections" });
  await picker.getByRole("searchbox").fill("calibration");
  const hits = picker.getByTestId("search-hit");
  await expect(hits).toHaveCount(1);
  await expect(hits).toContainText(passage);
  await hits.getByRole("button").click();
  await expect(picker.getByRole("button", { name: "Use this passage" })).toBeVisible();

  await firstCommand({ commandId: "delete-placement", kind: "object.delete", objectId: object.id, expectedRevision: object.revision });
  await openResult("counterweight", "Go to attachment in chat");
  await expect(page.locator(`[data-message-id="${first.messageId}"]`).getByRole("link", { name: "Lever sketch.png" })).toBeFocused();

  await openAssets(first.path);
  await saveCaption("Edit caption", "");
  expect(await search("counterweight")).toEqual([]);
  expect(await search("torque")).toMatchObject([{ lessonId: second.lessonId }]);
});
