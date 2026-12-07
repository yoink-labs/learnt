import { expect } from "@playwright/test";
import { STUDY_DAYS, studyDate, type SharedStudyPlan } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test.use({ deviceScaleFactor: 2 });

test("refitting the deadline keeps dependent practice after its prerequisite", async ({ page, host }, testInfo) => {
  const today = studyDate("UTC");
  const nextDay = new Date(Date.parse(today) + 86_400_000);
  const tomorrow = nextDay.toISOString().slice(0, 10);
  const tomorrowLabel = nextDay.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const title = "Backend API interview practice";
  const share: SharedStudyPlan = {
    format: "learnt.study-plan", version: 1,
    target: { title, description: "Practice reliable API requests.", deadline: today, timezone: "UTC" },
    timeline: { kind: "flexible" },
    proposal: {
      summary: "Learn safe retries, then apply them in an integration drill.",
      sources: [{ kind: "official", title: "Stripe API · Idempotent requests", url: "https://docs.stripe.com/api/idempotent_requests" }],
      activities: [
        { id: "integration", title: "API integration drill", description: "Apply safe retries to a payment API.",
          skillId: "backend.integration", minutes: 20, sourceIndexes: [0], prerequisiteIds: ["retries"] },
        { id: "retries", title: "Safe retries and idempotency", description: "Handle a lost response without charging twice.",
          skillId: "backend.idempotency", minutes: 30, sourceIndexes: [0] },
      ],
    },
  };

  await page.goto(host.signIn);
  await page.getByRole("link", { name: "Study plan", exact: true }).click();
  await page.getByRole("button", { name: "Import plan", exact: true }).click();
  await page.getByLabel("Plan file").setInputFiles({
    name: "backend-api-study.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(share)),
  });
  for (const day of new Set([new Date(today).getUTCDay(), nextDay.getUTCDay()])) {
    await page.getByRole("spinbutton", { name: `${STUDY_DAYS[day]} minutes` }).fill("60");
  }
  await page.getByRole("button", { name: "Import into my library" }).click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();

  const scheduled = page.locator("section").filter({ has: page.getByRole("heading", { name: "Scheduled sessions" }) });
  const overflow = page.getByRole("region", { name: "Beyond capacity" });
  await expect(scheduled.getByText("Safe retries and idempotency", { exact: true })).toBeVisible();
  await expect(scheduled.getByText("API integration drill", { exact: true })).toHaveCount(0);
  await expect(overflow).toContainText("Schedule after Safe retries and idempotency");
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.waitForTimeout(1800);
  }

  await page.getByRole("button", { name: "Edit availability" }).click();
  await page.getByLabel("Deadline").fill(tomorrow);
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.waitForTimeout(1500);
  }
  await page.getByRole("button", { name: "Save and refit plan" }).click();
  await expect(overflow).toHaveCount(0);
  const rows = scheduled.locator(".study-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Due today · 30 min");
  await expect(rows.first()).toContainText("Safe retries and idempotency");
  await expect(rows.last()).toContainText(`${tomorrowLabel} · 20 min`);
  await expect(rows.last()).toContainText("API integration drill");
  await expect(rows.last()).toContainText("Schedule after Safe retries and idempotency");
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.screenshot({ path: testInfo.outputPath("refitted-plan.png"), animations: "disabled" });
    await page.waitForTimeout(2200);
  }
});
