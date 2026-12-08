import { expect } from "@playwright/test";
import type { CardRevisit, LessonQuestions, LessonSnapshot } from "@learnt/protocol";
import { test } from "./fixtures.ts";

const proof = process.env.LEARNT_E2E_PROOF === "1";
test.use({ deviceScaleFactor: proof ? 2 : 1 });

test("copies exact inline and block LaTeX from Revisit without starting practice", async ({ page, context, host }, testInfo) => {
  await page.goto(host.signIn);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: host.origin });
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Give me a fraction addition question with LaTeX equations.");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();
  await page.getByRole("button", { name: "Save to question bank", exact: true }).click();
  const savedCard = page.getByRole("link", { name: "Open card", exact: true });
  await expect(savedCard).toBeVisible();
  const cardPath = (await savedCard.getAttribute("href"))!.slice(1);
  const cardId = cardPath.split("/").pop()!;
  const lessonPath = new URL(page.url()).hash.slice(1).split("?")[0];

  async function read<T>(path: string): Promise<T> {
    const response = await page.request.get(`${host.origin}/api/v1${lessonPath}${path}`);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }

  const bank = await context.newPage();
  await bank.goto(`${host.origin}/#/bank`);
  await bank.getByRole("list", { name: "Saved cards" }).getByRole("button", { name: "Revisit", exact: true }).click();
  await expect(bank).toHaveURL(`${host.origin}/#${cardPath}`);
  const detail = bank.getByRole("article", { name: "Saved card" });
  const prompt = detail.getByRole("heading", { level: 1 });
  const inline = prompt.locator(".equation:not(.equation--block)");
  const block = prompt.locator(".equation--block");
  await expect(inline.locator("math")).toBeVisible();
  await expect(block.locator("math")).toBeVisible();

  const cardEndpoint = `/cards/${cardId}`;
  const before = await read<CardRevisit>(cardEndpoint);
  const { questions } = await read<LessonQuestions>("/questions");
  const { turns } = await read<LessonSnapshot>("/snapshot");
  const inlineSource = String.raw`\frac{1}{4}`;
  const blockSource = String.raw`\frac{1}{4}  +  \frac{2}{3}`;
  expect(before.question.prompt).toContain(`$${inlineSource}$`);
  expect(before.question.prompt).toContain(`$$${blockSource}$$`);
  expect(before.attempts).toBe(0);
  expect(before.practice).toEqual([]);
  if (proof) {
    await detail.screenshot({ path: testInfo.outputPath("revisit-copy-latex.png"), animations: "disabled" });
    await bank.waitForTimeout(700);
  }

  for (const [equation, source] of [[inline, inlineSource], [block, blockSource]] as const) {
    await equation.getByRole("button", { name: "Copy LaTeX", exact: true }).click();
    await expect(equation.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
    await expect.poll(() => bank.evaluate(() => navigator.clipboard.readText())).toBe(source);
    if (proof) await bank.waitForTimeout(900);
  }

  expect((await read<LessonQuestions>("/questions")).questions).toEqual(questions);
  expect((await read<LessonSnapshot>("/snapshot")).turns).toEqual(turns);
  const after = await read<CardRevisit>(cardEndpoint);
  expect(after.attempts).toBe(before.attempts);
  expect(after.practice).toEqual(before.practice);
  await expect(bank).toHaveURL(`${host.origin}/#${cardPath}`);
  if (proof) {
    const video = bank.video()!;
    await bank.close();
    await video.saveAs(testInfo.outputPath("revisit-copy-latex.webm"));
  }
});
