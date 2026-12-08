import { expect } from "@playwright/test";
import { STUDY_DAYS, studyDate, type SharedStudyPlan } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test.use({ deviceScaleFactor: 2 });

test("refits prerequisite practice and previews what each bundle selection carries", async ({ page, host }, testInfo) => {
  const today = studyDate("UTC");
  const nextDay = new Date(Date.parse(today) + 86_400_000);
  const tomorrow = nextDay.toISOString().slice(0, 10);
  const tomorrowLabel = nextDay.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const title = "Backend API interview practice";
  const proof = process.env.LEARNT_E2E_PROOF === "1";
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
  await page.getByRole("button", { name: "Import bundle", exact: true }).click();
  await page.getByLabel("Bundle or study plan file").setInputFiles({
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
  if (proof) {
    await page.waitForTimeout(1800);
  }

  await page.getByRole("button", { name: "Edit availability" }).click();
  await page.getByLabel("Deadline").fill(tomorrow);
  if (proof) {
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
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("refitted-plan.png"), animations: "disabled" });
    await page.waitForTimeout(2200);
  }

  for (const retained of [true, false]) {
    await page.getByRole("button", { name: "Export bundle", exact: true }).click();
    const exportPanel = page.getByRole("region", { name: "Export focus bundle" });
    if (!retained) {
      await exportPanel.getByRole("checkbox", { name: "Safe retries and idempotency", exact: true }).uncheck();
    }
    const preview = exportPanel.getByRole("region", { name: "Export preview" });
    await expect(preview.getByRole("listitem")).toHaveCount(retained ? 2 : 1);
    await expect(preview).toContainText(retained ? "Schedule after Safe retries and idempotency"
      : "Prerequisites omitted from bundle: Safe retries and idempotency");
    if (proof) {
      if (!retained) await exportPanel.screenshot({ path: testInfo.outputPath("bundle-omission.png"), animations: "disabled" });
      await page.waitForTimeout(1700);
    }

    const downloaded = page.waitForEvent("download");
    await exportPanel.getByRole("button", { name: "Download bundle" }).click();
    const file = testInfo.outputPath(retained ? "with-prerequisite.json" : "without-prerequisite.json");
    await (await downloaded).saveAs(file);

    await page.getByRole("button", { name: "Import bundle", exact: true }).click();
    const recipient = page.getByRole("form", { name: "Import focus bundle" });
    await recipient.getByLabel("Bundle or study plan file").setInputFiles(file);
    await expect(recipient.getByRole("listitem")).toHaveCount(retained ? 2 : 1);
    await expect(recipient.getByText("Schedule after Safe retries and idempotency")).toHaveCount(retained ? 1 : 0);
    await expect(recipient.getByText("Prerequisites omitted from bundle", { exact: false })).toHaveCount(0);
    if (proof) await page.waitForTimeout(1500);
    await recipient.getByRole("button", { name: "Cancel" }).click();
  }
});
