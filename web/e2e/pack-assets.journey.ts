import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { referencedPack } from "../../host/test/fixtures/referencedPack.ts";
import { test } from "./fixtures.ts";
import { cachedLessonSummary } from "./recent-lesson-cache.ts";

test("reviews files, omits one, and imports the exact export into a fresh library", async ({ page, host }, testInfo) => {
  const { pack, shared, practice, missing, extra } = await referencedPack();
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const importPack = () => page.getByLabel("Private lesson pack file");
  const file = { name: "lever-lab.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(pack)) };

  await page.goto(host.signIn);
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  await importPack().setInputFiles(file);
  const card = page.getByRole("article", { name: "Lever lab preview" });
  await card.getByRole("button", { name: "Install pack", exact: true }).click();
  await card.getByRole("link", { name: "Open installed library" }).click();
  await page.getByRole("button", { name: /Lever lab/ }).click();
  await rm(join(host.dataDir, "assets", missing.hash));

  await card.getByText("Export lesson pack", { exact: true }).click();
  await card.getByLabel("Design a lever", { exact: true }).uncheck();
  await card.getByRole("button", { name: "Preview export" }).click();
  const review = card.getByRole("region", { name: "Export preview" });
  await expect(review.getByText("Worksheet page · Missing file · Excluded")).toBeVisible();
  await expect(review.getByText("Used by Find the fulcrum, Compare two loads")).toBeVisible();
  await expect(review.getByText(extra.title)).toHaveCount(0);
  const omission = review.getByRole("checkbox", { name: `Include ${practice.title}` });
  await omission.uncheck();
  await expect(omission).not.toBeChecked();
  await expect(review.getByRole("img", { name: shared.title })).toBeVisible();
  await expect(review.getByText("Shared lever diagram credit")).toBeVisible();
  await expect(review.getByText("Practice sketch credit")).toHaveCount(0);
  const downloadButton = review.getByRole("button", { name: "Download export" });
  await expect(downloadButton).toBeEnabled();

  if (proof) {
    await review.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: testInfo.outputPath("pack-export-review.png") });
    await page.waitForTimeout(1300);
  }
  const downloadEvent = page.waitForEvent("download");
  await downloadButton.click();
  const download = await downloadEvent;
  const path = await download.path();
  if (!path) throw new Error("Missing pack download");
  const bytes = await readFile(path);
  const exported = JSON.parse(bytes.toString());
  expect(exported.assets).toEqual([shared]);
  expect(exported.activities.map(({ assetIds }: { assetIds: string[] }) => assetIds)).toEqual([[shared.id], [shared.id]]);
  expect(exported.sources).toEqual([pack.sources[0], pack.sources[1]]);

  const recipient = await host.startFreshLibrary();
  await page.goto(recipient.signIn);
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  await importPack().setInputFiles({ ...file, name: download.suggestedFilename(), buffer: bytes });
  await card.getByText("Find the fulcrum", { exact: true }).click();
  await expect(card.getByRole("img", { name: shared.title })).toBeVisible();
  await expect(card.getByText(practice.title)).toHaveCount(0);
  await card.getByRole("button", { name: "Install pack", exact: true }).click();
  await card.getByRole("link", { name: "Open installed library" }).click();
  await page.getByRole("button", { name: /Lever lab/ }).click();
  await card.getByRole("button", { name: "Open lesson: Find the fulcrum" }).click();
  const activity = page.locator(".pack-lesson");
  await expect(activity.getByRole("img", { name: shared.title })).toBeVisible();
  await expect(activity.getByRole("listitem").filter({
    hasText: /Shared lever diagram credit.*Fixture Illustrator.*CC BY 4\.0/,
  })).toBeVisible();
  await expect.poll(() => activity.getByRole("img", { name: shared.title })
    .evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  if (proof) await page.waitForTimeout(1100);

  const lessonId = decodeURIComponent(new URL(page.url()).hash.split("/").at(-1)!);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await expect.poll(() => cachedLessonSummary(page, lessonId)).toMatchObject({ images: 1 });
  await host.stop();
  await page.reload();
  await expect(page.getByText("Offline · Saved lesson")).toBeVisible();
  const savedImage = activity.getByRole("img", { name: shared.title });
  await expect(savedImage).toHaveAttribute("src", /^data:image\//);
  await expect.poll(() => savedImage.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
});
