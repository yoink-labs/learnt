import { expect } from "@playwright/test";
import type { LessonQuestions, SearchResponse } from "@learnt/protocol";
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

test("opens the searched question through the authenticated Mac classroom handoff", async ({ page, host }, info) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  await page.goto(host.signIn);
  await page.getByRole("textbox", { name: "Your question", exact: true }).fill("Give me a short Python quiz");
  await page.getByRole("button", { name: "Start lesson", exact: true }).click();

  const card = page.getByRole("region", { name: "Question", exact: true });
  const steps = card.getByTestId("question-step");
  await expect(steps).toHaveCount(5);
  const lessonPath = new URL(page.url()).hash.slice(1);
  const questionsUrl = `/api/v1${lessonPath}/questions`;
  const find = async (query: string) => {
    const response = await page.request.get(`${host.origin}/api/v1/search`, { params: { q: query } });
    expect(response.ok()).toBe(true);
    const hits = (await response.json() as SearchResponse).results;
    const target = hits.find(({ location }) => location.kind === "question")?.location;
    if (target?.kind !== "question") throw new Error("Expected a question hit");
    return target;
  };
  const first = await find("changed in place");
  const second = await find("key-value pairs");
  expect(first).toMatchObject({ questionId: "boolean", version: 1 });
  expect(second).toMatchObject({ questionId: "single", version: 1, messageId: first.messageId });
  expect(first.messageId).toBeTruthy();

  const native = await page.request.post(`${host.origin}/api/v1/auth/native`, {
    headers: { authorization: `Bearer ${host.nativeLaunch}` },
  });
  expect(native.ok()).toBe(true);
  const { token } = await native.json() as { token: string };
  const windowId = "macview_746458a2-d772-4f60-8be0-cd28c619c1ca";
  await page.addInitScript((id) => Object.assign(window, { learntMacViewId: id }), windowId);
  const embed = async (target?: typeof second) => {
    const response = await page.request.get(`${host.origin}/auth/embedded`, {
      headers: { authorization: `Bearer ${token}` },
      params: { lesson: second.lessonId, ...(target && { question: target.questionId, version: target.version }) },
      maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    const location = new URL(response.headers().location!, host.origin);
    expect(location.search).toBe("?mac=1");
    if (target) {
      const params = new URLSearchParams(location.hash.split("?")[1]);
      expect(params.get("question")).toBe(target.questionId);
      expect(params.get("version")).toBe(String(target.version));
    }
    await page.goto(location.href);
  };

  await embed();
  const saved = page.waitForResponse((response) => response.ok() &&
    response.url().startsWith(`${host.origin}/api/v1${lessonPath}/views/${windowId}`) &&
    response.request().method() === "PUT" && response.request().postDataJSON()?.selectedQuestionId === first.questionId);
  await steps.nth(0).click();
  await saved;
  await expect(steps.nth(0)).toHaveAttribute("aria-current", "step");
  if (proof) await page.waitForTimeout(1200);

  await embed(second);
  await expect(card).toContainText("Which type stores key-value pairs?");
  await expect(steps.nth(1)).toHaveAttribute("aria-current", "step");
  const response = await page.request.get(host.origin + questionsUrl);
  expect(response.ok()).toBe(true);
  expect((await response.json() as LessonQuestions).questions.flatMap(({ attempts }) => attempts)).toEqual([]);
  if (proof) {
    await page.screenshot({ path: info.outputPath("mac-embedded-question.png"), animations: "disabled" });
    await page.waitForTimeout(1800);
  }
});
