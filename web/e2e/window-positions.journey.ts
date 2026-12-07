import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures.ts";

const title = "How does a seesaw balance?";
const chat = (page: Page) => page.getByRole("region", { name: "Conversation" });
const composer = (page: Page) => chat(page).getByRole("textbox", { name: "Message", exact: true });
const canvas = (page: Page) => page.getByRole("region", { name: "Canvas", exact: true });
const selected = (page: Page) => canvas(page).locator(".cobj--selected");
const relativeTop = (node: Element) => node.getBoundingClientRect().top - node.closest(".chat__scroll")!.getBoundingClientRect().top;
const marker = (page: Page, turn: number) => chat(page).getByTestId("learner-message").nth(turn);
const position = (page: Page, turn: number) => marker(page, turn).evaluate(relativeTop);

async function scrollToTurn(page: Page, turn: number) {
  const message = marker(page, turn);
  const id = await message.getAttribute("data-message-id");
  const saved = page.waitForResponse((response) => {
    const request = response.request();
    return response.ok() && request.method() === "PUT" && response.url().endsWith("/reading") &&
      request.postDataJSON()?.anchor?.messageId === id;
  });
  await message.evaluate((node) => {
    const scroller = node.closest<HTMLElement>(".chat__scroll")!;
    scroller.scrollTop += node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 8;
  });
  await saved;
  await expect.poll(() => position(page, turn)).toBeCloseTo(-8, 0);
}

test("two tabs keep their transcript spots and canvas selections while a turn commits in both", async ({ page: first, context, host }, info) => {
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
  await expect(selected(first)).toHaveAttribute("data-object-id", near);
  await expect(selected(second)).toHaveAttribute("data-object-id", far);
  await expect.poll(() => position(first, 0)).toBeCloseTo(-8, 0);
  await expect.poll(() => position(second, 2)).toBeCloseTo(-8, 0);

  if (process.env.LEARNT_E2E_PROOF === "1") {
    await first.screenshot({ path: info.outputPath("first-tab.png") });
    await second.screenshot({ path: info.outputPath("second-tab.png") });
    console.log("First tab video", await first.video()?.path());
    console.log("Second tab video", await second.video()?.path());
  }
});
