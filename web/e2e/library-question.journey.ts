import { expect } from "@playwright/test";
import type { LessonQuestions } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("opens the exact question from Library and labels an older indexed version", async ({ page, host }, info) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Give me a short Python quiz");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();

  const card = page.getByRole("region", { name: "Question", exact: true });
  const steps = card.getByTestId("question-step");
  await expect(steps).toHaveCount(5);
  const lessonPath = new URL(page.url()).hash.slice(1);
  const questionsUrl = `${host.origin}/api/v1${lessonPath}/questions`;
  const saved = page.waitForResponse((response) => response.ok() &&
    response.url().startsWith(`${host.origin}/api/v1${lessonPath}/views/`) &&
    response.request().method() === "PUT" && response.request().postDataJSON()?.selectedQuestionId === "boolean");
  await steps.nth(0).click();
  await saved;
  await expect(steps.nth(0)).toHaveAttribute("aria-current", "step");
  if (proof) await page.waitForTimeout(1100);

  await page.getByRole("link", { name: "Library", exact: true }).click();
  await page.getByRole("link", { name: "Open Library search" }).click();
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toContainText("Search");
  const search = page.getByRole("searchbox", { name: "Search library" });
  const open = page.getByRole("link", { name: "Open question", exact: true });
  const showResult = async (query: string) => {
    await search.fill(query);
    const hit = page.getByTestId("search-results").getByRole("button", { name: new RegExp(query) });
    await expect(hit).toBeVisible();
    if (await hit.getAttribute("aria-expanded") !== "true") await hit.click();
    return new URL(await open.getAttribute("href") ?? "", page.url());
  };
  const first = await showResult("changed in place");
  const second = await showResult("key-value pairs");
  const firstParams = new URLSearchParams(first.hash.split("?")[1]);
  const secondParams = new URLSearchParams(second.hash.split("?")[1]);
  expect(firstParams.get("message")).toBeTruthy();
  expect(secondParams.get("message")).toBe(firstParams.get("message"));
  expect(firstParams.get("question")).toBe("boolean");
  expect(secondParams.get("question")).toBe("single");
  expect(secondParams.get("version")).toBe("1");
  if (proof) await page.waitForTimeout(1800);

  await open.click();
  await expect(card).toContainText("Which type stores key-value pairs?");
  await expect(steps.nth(1)).toHaveAttribute("aria-current", "step");
  await expect(card.getByText("This question has changed.", { exact: false })).toHaveCount(0);
  if (proof) {
    await page.screenshot({ path: info.outputPath("library-exact-question.png"), animations: "disabled" });
    await page.waitForTimeout(1800);
  }

  await steps.nth(0).click();
  await expect(steps.nth(0)).toHaveAttribute("aria-current", "step");
  await page.getByTestId("composer").getByRole("textbox").fill("Revise the key-value question");
  await page.getByTestId("composer").getByRole("button", { name: "Send", exact: true }).click();
  const loadQuestions = async (): Promise<LessonQuestions> => {
    const response = await page.request.get(questionsUrl);
    expect(response.ok()).toBe(true);
    return response.json();
  };
  await expect.poll(async () => (await loadQuestions()).questions.find(({ question }) => question.id === "single")?.question.version).toBe(2);

  await page.reload();
  await expect(page).toHaveURL(second.href);
  await expect(card).toContainText("Which Python type maps each key to a value?");
  await expect(card.getByRole("status")).toContainText("Library found version 1. This question has changed. Showing version 2.");
  expect((await loadQuestions()).questions.flatMap(({ attempts }) => attempts)).toEqual([]);
  if (proof) await page.waitForTimeout(1600);
});
