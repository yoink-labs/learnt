import { expect } from "@playwright/test";
import type { CreateObjectCommand, LessonSnapshot } from "@learnt/protocol";
import sharp from "sharp";
import { test } from "./fixtures.ts";
import { cachedLessonSummary } from "./recent-lesson-cache.ts";

test("sends a queued canvas photo once at its original position after leaving offline", async ({ page, host }, info) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const holdFrame = async () => { if (proof) await page.waitForTimeout(850); };
  const png = await sharp(Buffer.from(`
    <svg xmlns="http://www.w3.org/2000/svg" width="480" height="400">
      <rect width="480" height="400" fill="#fcf4dc"/>
      <path d="M0 115H480 M0 165H480 M0 215H480 M0 265H480 M0 315H480 M0 365H480" stroke="#a5bfcb" stroke-width="2"/>
      <path d="M52 0V400" stroke="#db8e84" stroke-width="2"/>
      <g fill="#204367" font-family="serif" font-style="italic" font-size="32">
        <text x="82" y="96">Balancing a lever</text>
        <text x="82" y="309">6 N × 2 m = 4 N × 3 m</text>
        <text x="82" y="358">12 N·m on each side</text>
      </g>
      <path d="M100 187H391 M236 192L203 246H269Z M127 121V184l-9-12m9 12 9-12 M360 143V184l-9-12m9 12 9-12"
        fill="none" stroke="#204367" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`)).png().toBuffer();

  await page.goto(host.signIn);
  const title = "Balancing a lever";
  const headers = { Origin: host.origin };
  const created = await page.request.post(`${host.origin}/api/v1/lessons`, {
    headers, data: { commandId: "canvas-photo-lesson", title },
  });
  expect(created.ok()).toBe(true);
  const { lessonId } = await created.json();
  const lesson = `${host.origin}/api/v1/lessons/${lessonId}`;
  await page.goto(`${host.origin}/#/lessons/${lessonId}`);
  const canvasTab = page.getByRole("tab", { name: "Canvas", exact: true });
  await canvasTab.click();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect.poll(() => cachedLessonSummary(page, lessonId)).toEqual({ messages: 0, images: 0 });

  const viewport = page.locator(".canvas__svg > g[transform]");
  // Choose the file from a panned view to distinguish its world position from the default.
  await page.locator(".canvas__svg").hover({ position: { x: 225, y: 200 } });
  const beforePan = await viewport.getAttribute("transform");
  await page.mouse.wheel(53, 77);
  await expect(viewport).not.toHaveAttribute("transform", beforePan!);
  const position = await viewport.evaluate((group: SVGGElement) => {
    const point = new DOMPoint(36, 112).matrixTransform(group.getCTM()!.inverse());
    return { x: Math.round(point.x), y: Math.round(point.y) };
  });
  expect(position).not.toEqual({ x: 36, y: 112 });

  await host.stop();
  await expect(page.getByTestId("reconnecting")).toBeVisible();
  await page.getByLabel("Attach to canvas", { exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: /^Choose file/ }).click();
  await (await chooser).setFiles({ name: "Lever worksheet.png", mimeType: "image/png", buffer: png });
  await expect(page.getByText("Photo queued. It will send when you reconnect.")).toBeVisible();
  await holdFrame();

  await page.getByRole("link", { name: "Library", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Recent lessons" })).toBeVisible();
  await page.getByRole("link", { name: title }).click();
  await expect(page.getByText("Offline · Saved lesson")).toBeVisible();
  await holdFrame();

  const placements: CreateObjectCommand[] = [];
  await page.route(`${lesson}/commands`, async (route) => {
    const command = route.request().postDataJSON();
    if (command.kind !== "object.create" || command.object.kind !== "image") return route.continue();
    placements.push(command);
    if (placements.length > 1) return route.continue();
    const committed = await route.fetch({ maxRetries: 0 });
    expect(committed.ok(), await committed.text()).toBe(true);
    await route.abort();
  });
  await host.restart();
  await page.getByRole("button", { name: "Retry connection" }).click();
  await canvasTab.click();
  await expect.poll(() => placements.length).toBe(2);
  expect(placements[1]).toEqual(placements[0]);
  expect(placements[0]?.object).toMatchObject(position);
  expect(placements[0]?.importSource?.name).toBe("Lever worksheet.png");
  await expect(page.getByText(/^Photo queued\.|^Sending photo/)).toHaveCount(0);
  const photo = page.locator(".cobj--image");
  await expect(photo).toHaveCount(1);
  await expect(photo).toBeVisible();
  await expect(photo.locator("image")).toHaveAttribute("href", /\/assets\//);

  const snapshot: LessonSnapshot = await (await page.request.get(`${lesson}/snapshot`)).json();
  expect(snapshot.objects).toEqual([expect.objectContaining({ kind: "image", ...position })]);
  const imageResponse = await page.request.get(new URL((await photo.locator("image").getAttribute("href"))!, host.origin).href);
  expect(imageResponse.ok()).toBe(true);
  if (proof) {
    await page.screenshot({ path: info.outputPath("canvas-photo-reconnected.png") });
    await holdFrame();
  }

  await page.reload();
  await canvasTab.click();
  await expect(photo).toHaveCount(1);
  await expect(page.getByText(/^Photo queued\.|^Sending photo/)).toHaveCount(0);
  expect(placements).toHaveLength(2);
});
