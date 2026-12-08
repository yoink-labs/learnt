import { expect } from "@playwright/test";
import { studyDate, type SharedStudyPlan, type StudyPlan } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test.use({ deviceScaleFactor: 2 });

test("starts a due review from Home, resumes it, and hides completed and upcoming reviews", async ({ page, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const today = new Date(`${studyDate("UTC")}T12:00:00Z`);
  const day = (offset: number) => new Date(today.getTime() + offset * 86_400_000);
  const activity = "Safe retries and idempotency";
  const share: SharedStudyPlan = {
    format: "learnt.study-plan", version: 1,
    target: { title: "Backend API interview practice", description: "Practice safe payment retries.",
      deadline: studyDate("UTC", day(14)), timezone: "UTC" },
    timeline: { kind: "fixed", dates: { retries: studyDate("UTC", today) } },
    proposal: {
      summary: "Practice safe retries when a payment response is lost.",
      sources: [{ kind: "official", title: "Stripe API · Idempotent requests", url: "https://docs.stripe.com/api/idempotent_requests" }],
      activities: [{ id: "retries", title: activity, description: "Retry a lost response without charging twice.",
        skillId: "backend.idempotency", minutes: 30, sourceIndexes: [0] }],
    },
  };
  await page.goto(host.signIn);
  await host.setClock(today);
  const api = host.origin + "/api/v1/study";
  const imported = await page.request.post(api + "/commands", {
    headers: { Origin: host.origin },
    data: { kind: "study.import", commandId: crypto.randomUUID(), share },
  });
  expect(imported.ok(), await imported.text()).toBe(true);
  const { result: { goalId } } = await imported.json();

  async function readPlan(): Promise<StudyPlan> {
    const response = await page.request.get(`${api}/${goalId}`);
    expect(response.ok()).toBe(true);
    return response.json();
  }

  const due = page.getByRole("region", { name: "Due for your goal" });
  const nothing = due.getByText("Nothing due today.", { exact: true });
  const reviewRow = due.locator(".study-row").filter({ hasText: "Spaced review" });
  const home = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Home", exact: true });
  const card = page.getByRole("region", { name: "Question", exact: true });
  async function answer(value: string) {
    await card.getByRole("textbox", { name: "Your answer", exact: true }).fill(value);
    await card.getByRole("button", { name: "Check my answer" }).click();
    await expect(card.getByTestId("answer-result")).toBeVisible();
  }

  await page.reload();
  await due.getByRole("button", { name: "Practice", exact: true }).click();
  await expect(card).toContainText("Two customers place one order each.");
  await answer("2");
  await expect(card.getByTestId("answer-result")).toContainText("Correct");
  expect((await readPlan()).items[0]?.completed).toBe(true);
  expect((await readPlan()).reviews.map(({ status }) => status)).toEqual(["upcoming"]);
  if (proof) await page.waitForTimeout(1200);
  await home.click();
  await expect(nothing).toBeVisible();
  await expect(reviewRow).toHaveCount(0);

  await host.setClock(day(1));
  await page.reload();
  await expect(reviewRow).toHaveCount(1);
  await expect(reviewRow).toContainText(activity);
  await expect(reviewRow).toContainText("Spaced review · Due today");
  await expect(due.getByRole("button", { name: "Practice", exact: true })).toHaveCount(0);
  await expect(nothing).toHaveCount(0);
  if (proof) {
    await due.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("home-due-review.png"), animations: "disabled" });
    await page.waitForTimeout(1500);
  }
  await reviewRow.getByRole("button", { name: "Start review" }).click();
  await expect(card).toContainText("A batch contains 8 distinct orders.");
  const reviewUrl = page.url();
  if (proof) await page.waitForTimeout(1500);

  await host.setClock(day(2));
  await home.click();
  await expect(reviewRow).toContainText("Spaced review · Overdue");
  if (proof) await page.waitForTimeout(1200);
  await reviewRow.getByRole("link", { name: "Resume review" }).click();
  await expect(page).toHaveURL(reviewUrl);
  await expect(card).toContainText("A batch contains 8 distinct orders.");
  await answer("7");
  await expect(card.getByTestId("answer-result")).toContainText("Correct");
  expect((await readPlan()).reviews.map(({ status }) => status)).toEqual(["upcoming", "completed"]);
  await home.click();
  await expect(nothing).toBeVisible();
  await expect(reviewRow).toHaveCount(0);
  if (proof) await page.waitForTimeout(1500);
});
