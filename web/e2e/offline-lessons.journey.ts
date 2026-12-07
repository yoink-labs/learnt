import { expect, type Page } from "@playwright/test";
import sharp from "sharp";
import type { RecentLessonData } from "@learnt/protocol";
import { test } from "./fixtures.ts";

async function cached(page: Page, lessonId: string) {
  return page.evaluate((id) => new Promise<{ messages: number; images: number } | null>((resolve, reject) => {
    const request = indexedDB.open("learnt-recent-lessons", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("cache");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction("cache");
      const record = transaction.objectStore("cache").get("recent");
      record.onsuccess = () => {
        const data = JSON.parse(record.result ?? "null") as RecentLessonData | null;
        const entry = data?.lessons.find((item) => item.snapshot.lesson.id === id);
        resolve(entry ? { messages: entry.snapshot.messages.length, images: Object.keys(entry.assets).length } : null);
      };
      transaction.oncomplete = () => db.close();
    };
  }), lessonId);
}

test("reopens a saved lesson and its actual image with the host stopped", async ({ page, context, host }, testInfo) => {
  await page.goto(host.signIn);
  const title = "How does a pulley system work?";
  const create = await page.request.post(`${host.origin}/api/v1/lessons`, {
    headers: { Origin: host.origin }, data: { commandId: "offline-pulley", title },
  });
  expect(create.ok()).toBe(true);
  const { lessonId } = await create.json();
  const lessonUrl = `${host.origin}/#/lessons/${lessonId}`;
  const diagram = Buffer.from('<svg width="480" height="250" xmlns="http://www.w3.org/2000/svg"><rect width="480" height="250" fill="#e7f2f7"/><path d="M110 45H373 M240 45V83 M156 173V128 A84 46 0 0 1 324 128V195" fill="none" stroke="#1e4560" stroke-width="8"/><circle cx="240" cy="130" r="47" fill="#f6c971" stroke="#1e4560" stroke-width="6"/><circle cx="240" cy="130" r="9" fill="#1e4560"/><path d="M118 173h76v34h-76z" fill="#357991"/><path d="M310 185l14 18 14-18" fill="none" stroke="#1e4560" stroke-width="6"/></svg>');
  const image = await sharp(diagram).png().toBuffer();
  const upload = await page.request.post(`${host.origin}/api/v1/assets`, {
    headers: { Origin: host.origin, "Content-Type": "image/png" }, data: image,
  });
  expect(upload.ok()).toBe(true);
  const { hash } = await upload.json();
  const sent = await page.request.post(`${host.origin}/api/v1/lessons/${lessonId}/commands`, {
    headers: { Origin: host.origin }, data: {
      commandId: "offline-photo", kind: "message.send", text: title,
      attachments: [{ hash, name: "Pulley sketch", source: "web" }],
    },
  });
  expect(sent.ok(), await sent.text()).toBe(true);
  const commands = `${host.origin}/api/v1/lessons/${lessonId}/commands`;
  const canvas = await page.request.post(commands, { headers: { Origin: host.origin }, data: {
    commandId: "offline-canvas", kind: "object.create", objectId: "pulley-diagram",
    object: { kind: "image", assetHash: hash, x: 0, y: 0, width: 480, height: 250 },
  } });
  expect(canvas.ok(), await canvas.text()).toBe(true);
  const notebook = await page.request.post(commands, { headers: { Origin: host.origin }, data: {
    commandId: "offline-notebook", kind: "notebook.compose", pageId: "pulley-notes", title: "Pulley notes",
    blocks: [{ id: "diagram", kind: "diagram", objectIds: ["pulley-diagram"] }],
  } });
  expect(notebook.ok(), await notebook.text()).toBe(true);

  await page.goto(lessonUrl);
  await expect(page.getByTestId("tutor-message")).toContainText("A pulley changes the direction");
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect.poll(() => cached(page, lessonId)).toEqual({ messages: 2, images: 1 });
  const draft = "What changes with two moving pulleys?";
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(draft);
  await host.stop();

  // Fresh document in the same browser profile, with the actual origin down.
  const reopened = await context.newPage();
  await reopened.goto(host.origin);
  await expect(reopened.getByRole("heading", { name: "Recent lessons" })).toBeVisible();
  await reopened.getByRole("link", { name: title }).click();
  await expect(reopened.getByText("Offline · Saved lesson")).toBeVisible();
  await expect(reopened.getByText(/A pulley changes the direction/)).toBeVisible();
  const savedImage = reopened.getByRole("img", { name: "Pulley sketch" });
  await expect(savedImage).toBeVisible();
  await expect.poll(() => savedImage.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(480);
  await expect(reopened.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
  await expect(reopened.locator("#offline-canvas image")).toHaveAttribute("href", /^data:image\/png;base64,/);
  await expect(reopened.getByRole("region", { name: "Notebook" }).locator("image")).toHaveAttribute("href", /^data:image\/png;base64,/);
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await reopened.screenshot({
      path: testInfo.outputPath("saved-lesson.png"), clip: { x: 264, y: 0, width: 912, height: 660 },
    });
    await reopened.waitForTimeout(1200);
  }

  await reopened.goto(`${host.origin}/#/lessons/never-opened`);
  await expect(reopened.getByRole("heading", { name: "Lesson unavailable offline" })).toBeVisible();
  await reopened.getByRole("link", { name: "Offline practice" }).click();
  await expect(reopened.getByRole("heading", { name: "Offline practice" })).toBeVisible();

  await reopened.goto(lessonUrl);
  await expect(reopened.getByText("Offline · Saved lesson")).toBeVisible();
  await host.restart();
  await reopened.getByRole("button", { name: "Retry connection" }).click();
  await expect(reopened.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(draft);
  await expect(reopened.getByTestId("tutor-message")).toHaveCount(1);
  if (process.env.LEARNT_E2E_PROOF === "1") await reopened.waitForTimeout(1000);

  // Keep the first tab offline while the reconnected tab learns the lesson was deleted.
  await page.route("**/api/v1/**", (route) => route.abort());
  await expect(page.getByText("Offline · Saved lesson")).toBeVisible({ timeout: 10000 });
  await host.stop();
  host.removeLessonWhileStopped(lessonId);
  await host.restart();
  await reopened.reload();
  await expect(reopened.getByRole("region", { name: "Conversation" }).getByText("Lesson not found", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Lesson unavailable offline" })).toBeVisible();
  await expect(page.getByRole("img", { name: "Pulley sketch" })).toHaveCount(0);
  await expect.poll(() => cached(reopened, lessonId)).toBeNull();
  await host.stop();
  await reopened.reload();
  await expect(reopened.getByRole("heading", { name: "Lesson unavailable offline" })).toBeVisible();

  if (process.env.LEARNT_E2E_PROOF === "1") {
    const video = reopened.video();
    await reopened.close();
    await video?.saveAs(testInfo.outputPath("offline-flow.webm"));
  }
});

test("a different library at the same address cannot open the previous library's saved lessons", async ({ page, host }) => {
  await page.goto(host.signIn);
  const title = "Original library lesson";
  const response = await page.request.post(`${host.origin}/api/v1/lessons`, {
    headers: { Origin: host.origin }, data: { commandId: "original-library", title },
  });
  expect(response.ok()).toBe(true);
  const { lessonId } = await response.json();
  await page.goto(`${host.origin}/#/lessons/${lessonId}`);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect.poll(() => cached(page, lessonId)).toEqual({ messages: 0, images: 0 });

  const oldFingerprint = (await (await page.request.get(`${host.origin}/api/v1/session`)).json()).fingerprint;
  await page.goto(host.origin);
  await page.getByRole("textbox", { name: "Your question" }).fill("Private unsent question");
  const replacement = await host.replaceLibrary();
  await page.goto(replacement.signIn);
  await expect(page.getByRole("textbox", { name: "Your question" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Your question" })).toHaveValue("");
  const stale = await page.request.put(`${host.origin}/api/v1/lessons/${lessonId}/reading`, {
    headers: { Origin: host.origin, "x-learnt-library": oldFingerprint }, data: { clientId: "browser", draft: "stale", draftAt: 1 },
  });
  expect(stale.status()).toBe(409);
  await host.stop();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Recent lessons" })).toBeVisible();
  await expect(page.getByRole("link", { name: title })).toHaveCount(0);
  await page.goto(`${host.origin}/#/lessons/${lessonId}`);
  await expect(page.getByRole("heading", { name: "Lesson unavailable offline" })).toBeVisible();
});

test("an offline tab drops its open lesson when a second tab detects a revoked session", async ({ page, context, host }) => {
  await page.goto(host.signIn);
  const response = await page.request.post(`${host.origin}/api/v1/lessons`, {
    headers: { Origin: host.origin }, data: { commandId: "cross-tab-private", title: "Private offline lesson" },
  });
  const { lessonId } = await response.json();
  await page.goto(`${host.origin}/#/lessons/${lessonId}`);
  await expect.poll(() => cached(page, lessonId)).toEqual({ messages: 0, images: 0 });
  const other = await context.newPage();
  await other.goto(host.origin);
  await expect(other.getByRole("textbox", { name: "Your question" })).toBeVisible();
  await page.route("**/api/v1/session", route => route.abort());
  await expect(page.getByText("Offline · Saved lesson")).toBeVisible({ timeout: 10000 });
  const denied = await other.request.post(`${host.origin}/api/v1/session/sign-out`, { headers: { Origin: host.origin } });
  expect(denied.ok()).toBe(true);
  await other.reload();
  await expect(other.getByRole("heading", { name: "Open learnt from its launcher" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Open learnt from its launcher" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Private offline lesson" })).toHaveCount(0);
  await expect.poll(() => cached(page, lessonId)).toBeNull();
});
