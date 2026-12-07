import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures.ts";
import { cachedLessonSummary } from "./recent-lesson-cache.ts";

const title = "How does a seesaw balance?";
const chat = (page: Page) => page.getByRole("region", { name: "Conversation" });
const composer = (page: Page) => chat(page).getByRole("textbox", { name: "Message", exact: true });
const canvas = (page: Page) => page.getByRole("region", { name: "Canvas", exact: true });
const selected = (page: Page) => canvas(page).locator(".cobj--selected");
const split = (page: Page) => page.getByRole("separator", { name: "Resize chat and canvas" });
const relativeTop = (node: Element) => node.getBoundingClientRect().top - node.closest(".chat__scroll")!.getBoundingClientRect().top;
const marker = (page: Page, turn: number) => chat(page).getByTestId("learner-message").nth(turn);
const position = (page: Page, turn: number) => marker(page, turn).evaluate(relativeTop);

async function scrollToTurn(page: Page, turn: number, status = 200) {
  const message = marker(page, turn);
  const id = await message.getAttribute("data-message-id");
  const saved = page.waitForResponse((response) => {
    const request = response.request();
    return response.status() === status && request.method() === "PUT" && response.url().endsWith("/reading") &&
      request.postDataJSON()?.anchor?.messageId === id;
  });
  await message.evaluate((node) => {
    const scroller = node.closest<HTMLElement>(".chat__scroll")!;
    scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 8;
  });
  const response = await saved;
  await expect.poll(() => position(page, turn)).toBeCloseTo(-8, 0);
  return response.request().postDataJSON();
}

test("two tabs keep their places through a shared turn and offline reconnect", async ({ page: first, context, host }, info) => {
  const started = Date.now();
  const second = await context.newPage();
  await first.goto(host.signIn);
  await first.getByRole("textbox", { name: "Your question", exact: true }).fill(title);
  await first.getByRole("button", { name: "Start lesson", exact: true }).click();
  await expect(chat(first).getByTestId("tutor-message")).toHaveCount(1);
  const url = first.url();
  const lessonPath = `${host.origin}/api/v1${new URL(url).hash.slice(1)}`;
  const prompts = [
    "What happens near the pivot?",
    "How does the distance from the pivot affect balance?",
    "Could a lighter person balance a heavier person?",
    "How can I predict which side will go down?",
    "How does adding weight change the result?",
    "Where should I sit to balance a friend?",
  ];
  for (const [index, prompt] of prompts.entries()) {
    await composer(first).fill(prompt);
    await composer(first).press("Enter");
    await expect(chat(first).getByTestId("tutor-message")).toHaveCount(index + 2);
  }

  // Create two real, committed objects and seed a pre-window canvas checkpoint.
  const command = async (data: Record<string, unknown>) => {
    const response = await first.request.post(`${lessonPath}/commands`, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...data },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).result.objectId as string;
  };
  const [near, far] = await Promise.all(["Near the pivot", "Far from the pivot"].map((label, index) =>
    command({ kind: "object.create", object: { kind: "rect", x: 34, y: 52 + index * 94, width: 182, height: 64, text: label } })));
  const profileId = await first.evaluate(() => localStorage.getItem("learnt:clientId"));
  const legacyView = await first.request.put(`${lessonPath}/views/${profileId}`, {
    headers: { Origin: host.origin },
    data: { viewport: { x: -80, y: -60, zoom: 1 }, selectedObjectId: near, split: 0.5 },
  });
  expect(legacyView.ok()).toBe(true);
  await scrollToTurn(first, 0);
  const firstSplit = await split(first).getAttribute("aria-valuenow");
  expect(firstSplit).toBeTruthy();
  if (process.env.LEARNT_E2E_PROOF === "1") console.log("Proof flow begins", (Date.now() - started) / 1000);
  await second.goto(url);
  await expect(selected(second)).toHaveAttribute("data-object-id", near);
  await expect.poll(() => position(second, 0)).toBeCloseTo(-8, 0);

  const select = async (page: Page, id: string) => {
    const saved = page.waitForResponse((response) => response.ok() && response.request().method() === "PUT" &&
      response.url().includes("/views/") && response.request().postDataJSON()?.selectedObjectId === id);
    await canvas(page).locator(`[data-object-id="${id}"]`).focus();
    await expect(selected(page)).toHaveAttribute("data-object-id", id);
    return (await saved).url();
  };
  const firstWriter = await select(first, near);
  const secondWriter = await select(second, far);
  expect(firstWriter).not.toBe(secondWriter);
  const savedSplit = second.waitForResponse((response) => response.ok() && response.url() === secondWriter &&
    response.request().method() === "PUT" && response.request().postDataJSON()?.split > 0.5);
  await split(second).press("ArrowRight");
  await savedSplit;
  const secondSplit = await split(second).getAttribute("aria-valuenow");
  expect(secondSplit).not.toBe(firstSplit);
  await scrollToTurn(second, 2);
  await expect.poll(() => position(first, 0)).toBeCloseTo(-8, 0);

  // Keep a shared draft, commit it from the other tab, and see the same turn on both feeds.
  const followUp = "What if we both sit twice as far from the pivot?";
  await composer(first).fill(followUp);
  await expect(composer(second)).toHaveValue(followUp);
  await composer(second).press("Enter");
  for (const page of [first, second]) {
    await expect(chat(page).getByTestId("learner-message").last()).toContainText(followUp);
    await expect(chat(page).getByTestId("tutor-message")).toHaveCount(prompts.length + 2);
  }

  // Sending intentionally jumps the sending tab to the reply. Move it back to its chosen spot.
  await scrollToTurn(second, 2);
  await command({ kind: "object.label", objectId: near, expectedRevision: 1, text: "Near the pivot · short lever" });
  for (const page of [first, second]) {
    await expect(canvas(page).locator(`[data-object-id="${near}"]`)).toContainText("short lever");
  }
  await first.getByRole("link", { name: "Home", exact: true }).click();
  await first.getByTestId("continue-button").click();
  await second.reload();
  // A busy host can briefly show the cached lesson while the session reconnects.
  await expect(selected(first)).toHaveAttribute("data-object-id", near, { timeout: 15_000 });
  await expect(selected(second)).toHaveAttribute("data-object-id", far, { timeout: 15_000 });
  await expect(split(first)).toHaveAttribute("aria-valuenow", firstSplit!);
  await expect(split(second)).toHaveAttribute("aria-valuenow", secondSplit!);
  await expect.poll(() => position(first, 0)).toBeCloseTo(-8, 0);
  await expect.poll(() => position(second, 2)).toBeCloseTo(-8, 0);


  const reading = `${lessonPath}/reading`;
  await first.route(reading, async (route) => {
    if (route.request().method() === "PUT" && route.request().postDataJSON()?.anchor) {
      await route.fulfill({ status: 503 });
    } else {
      await route.continue();
    }
  });
  const failed = await scrollToTurn(first, 1, 503);
  const later = await scrollToTurn(second, 3);
  expect(later.anchorAt).toBeGreaterThan(failed.anchorAt);
  await first.unroute(reading);
  const retry = first.waitForResponse((response) => response.ok() && response.url() === reading &&
    response.request().method() === "PUT" && response.request().postDataJSON()?.anchorAt === failed.anchorAt);
  await first.reload();
  const retried = (await retry).request().postDataJSON();
  expect(retried.anchor).toEqual(failed.anchor);
  await expect.poll(() => position(first, 1)).toBeCloseTo(-8, 0);
  const latest = await first.request.get(`${reading}?client=fresh_window`);
  expect((await latest.json()).anchor).toEqual(later.anchor);

  const lessonId = new URL(url).hash.split("/").at(-1)!;
  const { fingerprint } = await (await first.request.get(`${host.origin}/api/v1/session`)).json();
  // #84 saved local positions without a pending marker, even when the host save failed.
  const oldProfile = await first.request.put(reading, {
    headers: { Origin: host.origin, "x-learnt-library": fingerprint },
    data: { clientId: profileId, anchor: later.anchor, anchorAt: later.anchorAt },
  });
  expect(oldProfile.ok()).toBe(true);
  const legacy = { anchor: failed.anchor, at: later.anchorAt + 1 };
  await first.evaluate(({ key, checkpoint }) => sessionStorage.setItem(key, JSON.stringify(checkpoint)), {
    key: `learnt:anchor:${fingerprint}:${lessonId}`, checkpoint: legacy,
  });
  const legacyRetry = first.waitForResponse((response) => response.ok() && response.url() === reading &&
    response.request().method() === "PUT" && response.request().postDataJSON()?.anchorAt === legacy.at);
  await first.reload();
  expect((await legacyRetry).request().postDataJSON().anchor).toEqual(legacy.anchor);
  const latestAfterUpgrade = await first.request.get(`${reading}?client=fresh_after_upgrade`);
  expect((await latestAfterUpgrade.json()).anchor).toEqual(legacy.anchor);

  for (const page of [first, second]) await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect.poll(() => cachedLessonSummary(second, lessonId)).toEqual({ messages: 2 * (prompts.length + 2), images: 0 });
  const offlineDraft = "Would that apply to a longer seesaw?";
  const savedSelection = first.waitForResponse((response) => response.ok() && response.url() === reading &&
    response.request().method() === "PUT" && response.request().postDataJSON()?.draftSelection?.start === offlineDraft.length - 1);
  await composer(first).fill(offlineDraft);
  await composer(first).press("Shift+ArrowLeft");
  await savedSelection;
  await host.stop();
  await Promise.all([first.reload(), second.reload()]);
  for (const page of [first, second]) await expect(page.getByText("Offline · Saved lesson")).toBeVisible();
  await host.restart();
  await Promise.all([first, second].map((page) => page.getByRole("button", { name: "Retry connection" }).click()));
  await expect(selected(first)).toHaveAttribute("data-object-id", near);
  await expect(selected(second)).toHaveAttribute("data-object-id", far);
  await expect(split(first)).toHaveAttribute("aria-valuenow", firstSplit!);
  await expect(split(second)).toHaveAttribute("aria-valuenow", secondSplit!);
  await expect.poll(() => position(first, 1)).toBeCloseTo(-8, 0);
  await expect.poll(() => position(second, 3)).toBeCloseTo(-8, 0);
  for (const page of [first, second]) {
    await expect(composer(page)).toHaveValue(offlineDraft);
    await expect.poll(() => composer(page).evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd]))
      .toEqual([offlineDraft.length - 1, offlineDraft.length]);
  }

  if (process.env.LEARNT_E2E_PROOF === "1") {
    await first.screenshot({ path: info.outputPath("first-tab.png") });
    await second.screenshot({ path: info.outputPath("second-tab.png") });
    console.log("First tab video", await first.video()?.path());
    console.log("Second tab video", await second.video()?.path());
  }
});

test("composer reading and draft writes require the verified library", async ({ page, host }) => {
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill(title);
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  await expect(chat(page).getByTestId("tutor-message")).toHaveCount(1);
  const reading = `${host.origin}/api/v1${new URL(page.url()).hash.slice(1)}/reading`;
  const profile = await page.evaluate(() => localStorage.getItem("learnt:clientId"));
  const { fingerprint } = await (await page.request.get(`${host.origin}/api/v1/session`)).json();
  const saveDraft = (text: string, status: number) => page.waitForResponse((response) => response.url() === reading &&
    response.status() === status && response.request().method() === "PUT" && response.request().postDataJSON()?.draft === text);

  const draft = "My notes for this lesson";
  const saved = saveDraft(draft, 200);
  await composer(page).fill(draft);
  expect((await saved).request().headers()["x-learnt-library"]).toBe(fingerprint);

  // Model a library change at the reading boundary while the current lesson stays mounted.
  // Every originating request carries the document's binding, which the replacement host rejects.
  const bound = new Map<string, string | undefined>();
  await page.route((url) => `${url.origin}${url.pathname}` === reading, async (route) => {
    const request = route.request();
    const update = request.method() === "PUT" ? request.postDataJSON() : null;
    const kind = update?.draft ? "draft" : update?.opened ? "opened" :
      request.url() === `${reading}?client=${profile}` ? "profile" : null;
    if (kind) bound.set(kind, request.headers()["x-learnt-library"]);
    await route.continue({ headers: { ...request.headers(), "x-learnt-library": "previous-library" } });
  });
  const deniedRead = page.waitForResponse((response) => response.url() === `${reading}?client=${profile}` &&
    response.request().method() === "GET" && response.status() === 409);
  const deniedOpened = page.waitForResponse((response) => response.url() === reading && response.status() === 409 &&
    response.request().method() === "PUT" && response.request().postDataJSON()?.opened);
  await page.reload();
  await Promise.all([deniedRead, deniedOpened]);
  expect(bound.get("profile")).toBe(fingerprint);
  expect(bound.get("opened")).toBe(fingerprint);
  await expect(composer(page)).toHaveValue(draft);
  const staleDraft = "Must stay with the previous library";
  const deniedDraft = saveDraft(staleDraft, 409);
  await composer(page).fill(staleDraft);
  await deniedDraft;
  expect(bound.get("draft")).toBe(fingerprint);
  const current = await page.request.get(`${reading}?client=${profile}`);
  expect((await current.json()).draft).toBe(draft);
});
