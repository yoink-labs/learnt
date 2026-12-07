import { readFile } from "node:fs/promises";
import { expect, type Locator } from "@playwright/test";
import { STUDY_DAYS, studyDate, type SharedFocusBundle, type SharedStudyPlan } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test.use({ deviceScaleFactor: 2 });

test("keeps known source dates with activity citations across reopening and sharing", async ({ page, host }, testInfo) => {
  const title = "Backend interview practice";
  const activity = "Safe retries and idempotency";
  const dates = "Published 2024-02-29 · Updated 2025-03-04 · Accessed 2025-03-12";
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  if (proof) test.setTimeout(120_000);
  const scheduled = page.locator("section").filter({ has: page.getByRole("heading", { name: "Scheduled sessions" }) });
  const retryRow = scheduled.locator(".study-row").filter({ hasText: activity });

  async function checkCitations(row: Locator) {
    const dated = row.getByRole("link", { name: "Safe retry guide", exact: true });
    await expect(dated).toHaveAttribute("href", "https://example.com/retries");
    await expect(dated.locator("..")).toContainText(dates);
    const undated = row.getByRole("link", { name: "Idempotency example", exact: true });
    await expect(undated).toHaveAttribute("href", "https://example.com/idempotency");
    await expect(undated.locator("..")).toHaveText("Idempotency example");
  }

  await page.goto(host.signIn);
  await page.getByRole("link", { name: "Study plan", exact: true }).click();
  await page.getByRole("textbox", { name: "Goal", exact: true }).fill(title);
  await page.getByRole("textbox", { name: "Role or interview details" }).fill("Practice payment APIs before an interview.");
  await page.getByLabel("Deadline").fill(studyDate("UTC", new Date(Date.now() + 7 * 86_400_000)));
  const today = new Date().getUTCDay();
  await page.getByRole("spinbutton", { name: `${STUDY_DAYS[today]} minutes` }).fill("90");
  await page.getByRole("button", { name: "Research and build plan" }).click();
  await host.finishResearch(1, "dated");
  await checkCitations(retryRow);
  const paging = scheduled.locator(".study-row").filter({ hasText: "Cursor pagination" });
  await expect(paging.getByRole("link", { name: "Pagination reference" }).locator(".."))
    .toHaveText("Pagination reference · Accessed 2025-03-12");
  const savedUrl = page.url();
  const authorId = new URL(savedUrl).hash.split("/").at(-1)!;
  if (proof) {
    await retryRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1800);
  }

  await host.restart();
  await page.goto(savedUrl);
  await checkCitations(retryRow);
  if (proof) {
    await retryRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1800);
  }

  const sharedPlanResponse = await page.request.get(`${host.origin}/api/v1/study/${authorId}/export`);
  expect(sharedPlanResponse.ok()).toBe(true);
  const sharedPlan: SharedStudyPlan = await sharedPlanResponse.json();
  expect(sharedPlan.proposal.sources[1]).toMatchObject({
    publishedOn: "2024-02-29", updatedOn: "2025-03-04", accessedOn: "2025-03-12",
  });

  await page.getByRole("button", { name: "Export bundle", exact: true }).click();
  const exportPanel = page.getByRole("region", { name: "Export focus bundle" });
  await exportPanel.getByLabel("Schedule").selectOption("fixed");
  await exportPanel.getByRole("checkbox", { name: "Cursor pagination", exact: true }).uncheck();
  const preview = exportPanel.getByRole("region", { name: "Export preview" });
  await expect(preview.getByRole("listitem")).toHaveCount(1);
  await checkCitations(preview.getByRole("listitem").filter({ hasText: activity }));
  await expect(preview).not.toContainText("Pagination reference");
  if (proof) {
    await exportPanel.screenshot({ path: testInfo.outputPath("dated-citations-preview.png"), animations: "disabled" });
    await page.waitForTimeout(2100);
  }
  const downloaded = page.waitForEvent("download");
  await exportPanel.getByRole("button", { name: "Download bundle" }).click();
  const file = testInfo.outputPath("dated-focus-bundle.json");
  await (await downloaded).saveAs(file);
  const bundle: SharedFocusBundle = JSON.parse(await readFile(file, "utf8"));
  expect(bundle.proposal.sources).toEqual(sharedPlan.proposal.sources.slice(1));
  expect(bundle.proposal.activities[0]?.sourceIndexes).toEqual([0, 1]);

  const recipient = await host.startFreshLibrary();
  await page.goto(recipient.signIn);
  await page.getByRole("link", { name: "Study plan", exact: true }).click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Import bundle", exact: true }).click();
  const importForm = page.getByRole("form", { name: "Import focus bundle" });
  await importForm.getByLabel("Bundle or study plan file").setInputFiles(file);
  await checkCitations(importForm.getByRole("listitem").filter({ hasText: activity }));
  if (proof) {
    await importForm.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1800);
  }
  await importForm.getByRole("button", { name: "Import into my library" }).click();
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  expect(page.url()).not.toBe(savedUrl);
  await checkCitations(retryRow);
  if (proof) {
    await retryRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2000);
  }
});
