import { expect } from "@playwright/test";
import type { AssessmentResult, LessonSnapshot, SaveCardResult } from "@learnt/protocol";
import { test } from "./fixtures.ts";

const proof = process.env.LEARNT_E2E_PROOF === "1";

test("opens a saved glossary term and follows its exact exchange in the lesson and assessment", async ({ page, host }, testInfo) => {
  expect((await page.request.get(host.signIn)).ok()).toBe(true);
  const post = async <T>(path: string, data: object): Promise<T> => {
    const response = await page.request.post(`${host.origin}/api/v1${path}`, {
      headers: { Origin: host.origin },
      data: { commandId: crypto.randomUUID(), ...data },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const { lessonId } = await post<{ lessonId: string }>("/lessons", { title: "Reliable retries" });
  await page.goto(`${host.origin}/#/lessons/${lessonId}`);
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("What is idempotency?");
  await message.press("Enter");
  const original = page.getByTestId("tutor-message").filter({ hasText: "Idempotency" });
  await expect(original).toBeVisible();
  const sourceId = await original.getAttribute("data-message-id");
  expect(sourceId).toBeTruthy();
  const glossaryButton = page.getByRole("button", { name: "Glossary", exact: true });
  await expect(glossaryButton).toBeVisible();
  await host.restart();
  await page.reload();
  await glossaryButton.click();
  const glossary = page.getByRole("dialog", { name: "Lesson glossary" });
  await expect(glossary).toContainText("Repeating an operation has the same effect as doing it once.");
  await expect(glossary).toContainText("Setting a light switch to off twice leaves the light off.");
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("lesson-glossary.png") });
    await page.waitForTimeout(1900);
  }
  await glossary.getByRole("button", { name: "Original exchange" }).click();
  await expect(original).toBeFocused();
  if (proof) await page.waitForTimeout(1200);

  const res = await page.request.get(`${host.origin}/api/v1/lessons/${lessonId}/snapshot`);
  expect(res.ok()).toBe(true);
  const snapshot: LessonSnapshot = await res.json();
  expect(snapshot.messages.find(({ id }) => id === sourceId)?.glossary).toHaveLength(1);
  const { result: { card } } = await post<{ result: SaveCardResult }>(`/lessons/${lessonId}/commands`, {
    kind: "card.save", questionId: "retry-charge-count",
  });
  const saved = await post<AssessmentResult>("/assessments/commands", {
    kind: "save", questionnaire: { title: "Practice safe retries", objective: "Explain how to retry a request safely.", format: "pair",
      goalId: null, items: [{ kind: "bank", cardId: card.id }] },
  });
  if (saved.kind !== "save") throw new Error("Expected a saved questionnaire");
  const run = await post<AssessmentResult>("/assessments/commands", { kind: "start", id: saved.id, version: saved.version });
  await page.goto(`${host.origin}/#/assessments/runs/${run.id}`);
  await expect(page.getByRole("heading", { name: "Practice safe retries" })).toBeVisible();
  await expect(page.getByText("Source glossary", { exact: true })).toHaveCount(0);
  await page.getByText("Ask the interviewer", { exact: true }).click();
  await page.getByRole("button", { name: "Reveal solution" }).click();
  const sourceGlossary = page.getByText("Source glossary", { exact: true });
  await sourceGlossary.click();
  await expect(page.getByText("Repeating an operation has the same effect as doing it once.")).toBeVisible();
  if (proof) await page.waitForTimeout(2100);
  await page.getByRole("link", { name: "Original exchange", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`\\?message=${sourceId}$`));
  await expect(original).toBeFocused();
  if (proof) {
    await page.waitForTimeout(1400);
    await page.close();
  }
});
