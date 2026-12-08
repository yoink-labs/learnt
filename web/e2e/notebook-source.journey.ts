import { expect } from "@playwright/test";
import type { CanvasAtSequence, CommandReceipt, CreateLessonResult, LessonSnapshot } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("embedded source opens the cited turn and old geometry after the live rings move", async ({ page, host }, info) => {
  const auth = await page.request.get(host.signIn);
  expect(auth.ok()).toBe(true);
  const command = async <T>(path: string, input: object) => {
    const response = await page.request.post(host.origin + "/api/v1" + path, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...input },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json() as CommandReceipt<T>).result;
  };
  const { lesson } = await command<CreateLessonResult>("/lessons", { title: "Distance-ring derivation" });
  const path = "/lessons/" + lesson.id;
  const snapshot = async () => (await (await page.request.get(host.origin + "/api/v1" + path + "/snapshot")).json()) as LessonSnapshot;
  const cite = "Compose a notebook page about where the two distance rings cross.";
  await command(path + "/commands", { kind: "message.send", text: "How does GPS trilateration work?" });
  await expect.poll(async () => (await snapshot()).objects.filter((item) => item.kind === "ring").length).toBeGreaterThan(1);
  await expect.poll(async () => (await snapshot()).turns.at(-1)?.status).toBe("completed");
  await command(path + "/commands", { kind: "message.send", text: cite });
  await expect.poll(async () => (await snapshot()).notebook?.[0]?.blocks[0]?.source?.messageId).toBeTruthy();
  const seeded = await snapshot();
  const source = seeded.notebook![0]!.blocks[0]!.source!;
  const ring = seeded.objects.filter((item) => item.kind === "ring")[1]!;
  await command(path + "/commands", {
    kind: "object.update", objectId: ring.id, expectedRevision: ring.revision, patch: { x: ring.x + 240 },
  });
  expect((await snapshot()).objects.find(({ id }) => ring.id === id)?.x).toBe(ring.x + 240);

  const windowId = "macview_0cc844c4-3527-4d41-bb07-3807a783aed1";
  const endpoint = host.origin + "/api/v1" + path;
  const savedView = { viewport: { x: 0, y: 0, zoom: 1 }, selectedObjectId: null, split: 0.34 };
  const savedAnchor = { messageId: seeded.messages[0]!.id, offset: 0, atEnd: false };
  const headers = { Origin: host.origin };
  expect((await page.request.put(`${endpoint}/views/${windowId}`, { headers, data: savedView })).ok()).toBe(true);
  expect((await page.request.put(endpoint + "/reading", {
    headers, data: { clientId: windowId, anchor: savedAnchor, anchorAt: 1 },
  })).ok()).toBe(true);
  await page.addInitScript((id) => Object.assign(window, { learntMacViewId: id }), windowId);

  const native = await page.request.post(host.origin + "/api/v1/auth/native", { headers: { authorization: "Bearer " + host.nativeLaunch } });
  expect(native.ok()).toBe(true);
  const { token } = await native.json() as { token: string };
  const landing = await page.request.get(host.origin + "/auth/embedded", {
    headers: { authorization: "Bearer " + token }, maxRedirects: 0,
    params: { lesson: lesson.id, message: source.messageId, at: source.canvasSequence },
  });
  expect(landing.status()).toBe(303);
  const historicalUrl = new URL(landing.headers().location!, host.origin);
  const canvasRead = page.waitForResponse((response) =>
    response.ok() && response.url().endsWith(`/canvas?atSequence=${source.canvasSequence}`));
  await page.goto(historicalUrl.href);
  const historical = await (await canvasRead).json() as CanvasAtSequence;
  expect(historical.objects.find(({ id }) => id === ring.id)).toMatchObject({ x: ring.x, revision: ring.revision });
  await expect(page.getByTestId("history-preview")).toContainText("Viewing history");
  await expect(page.locator(`[data-message-id="${source.messageId}"]`)).toContainText(cite);
  await expect(page.locator(`[data-message-id="${source.messageId}"]`)).toBeFocused();
  await expect(page.locator(`[data-object-id="${ring.id}"][role="img"]`)).toBeVisible();
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.screenshot({ path: info.outputPath("classroom.png"), animations: "disabled" });
  }

  // Zoom and scroll in the historical view, then flush any pending position writes.
  await page.getByRole("application", { name: /Canvas history preview/ }).dispatchEvent("wheel", {
    deltaY: -24, ctrlKey: true, clientX: 900, clientY: 360,
  });
  await expect(page.locator(".canvas__zoom")).not.toHaveText("100%");
  const transcript = page.getByRole("region", { name: "Transcript" });
  await transcript.evaluate((node) => { node.scrollTop = 0; node.dispatchEvent(new Event("scroll")); });
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  expect(await page.evaluate((id) => [
    Object.keys(localStorage).some((key) => key.startsWith(`learnt:view:${id}:`)),
    Object.keys(sessionStorage).some((key) => key.startsWith("learnt:anchor:")),
  ], windowId)).toEqual([false, false]);
  const currentView = await page.request.get(`${endpoint}/views/${windowId}`);
  const currentReading = await page.request.get(`${endpoint}/reading?client=${windowId}`);
  expect((await currentView.json()).view).toMatchObject(savedView);
  expect((await currentReading.json()).anchor).toEqual(savedAnchor);

  if (process.env.LEARNT_E2E_PROOF !== "1") return;
  await page.reload();
  await expect(page.getByTestId("history-preview")).toContainText("Viewing history");

  await page.getByRole("button", { name: "Return to live" }).click();
  await expect(page.locator(`[data-object-id="${ring.id}"][role="button"]`)).toBeVisible();
  await page.screenshot({ path: info.outputPath("live.png"), animations: "disabled" });
});
