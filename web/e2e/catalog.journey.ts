import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect } from "@playwright/test";
import type { CatalogManifest, LessonPackManifest, SettingsSnapshot } from "@learnt/protocol";
import catalogFeed from "../../catalog/index.json" with { type: "json" };
import gridPack from "../../host/src/catalog/grid-pack.json" with { type: "json" };
import { test as base } from "./fixtures.ts";

const test = base.extend<{ publisher: { url: string; release(): void; publish(manifest: CatalogManifest): void; disconnect(): void } }>({
  publisher: async ({}, use) => {
    const release = await readFile(new URL("../../catalog/index.json", import.meta.url));
    let body: string | Buffer = JSON.stringify({ schemaVersion: 1, packages: [] });
    let status = 200;
    const publisher = createServer((_request, response) => {
      response.writeHead(status, { "content-type": "application/json" }).end(body);
    }).listen(0, "127.0.0.1");
    await once(publisher, "listening");
    const address = publisher.address();
    if (!address || typeof address === "string") throw new Error("No catalog publisher port");
    try {
      await use({
        url: `http://127.0.0.1:${address.port}/index.json`,
        release() { body = release; },
        publish(manifest) {
          body = JSON.stringify(manifest.kind === "prompt-collection"
            ? { schemaVersion: 1, packages: [], promptCollections: [manifest] }
            : { schemaVersion: 1, packages: [manifest] });
        },
        disconnect() { status = 503; },
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        publisher.close((error) => error ? reject(error) : resolve()));
    }
  },
  catalogUrl: async ({ publisher }, use) => use(publisher.url),
});

test("previews a curated prompt collection, downloads it, and uses the prompt library import", async ({ page, host, publisher }, testInfo) => {
  const collection = catalogFeed.promptCollections[0]!;
  publisher.release();
  await page.goto(host.signIn);
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  await page.getByRole("button", { name: /Prompt collection.*Coach the Reasoning/ }).click();
  const preview = page.getByRole("article", { name: "Coach the Reasoning preview" });
  await expect(preview).toContainText("By learnt examples");
  await expect(preview).toContainText("v1.0.0");
  await expect(preview).toContainText("Suggested activities");
  await expect(preview).toContainText("Distance Between Two Grid Points · v1.1.0");
  await expect(preview.getByRole("button", { name: /Install/ })).toHaveCount(0);
  await preview.getByText(collection.prompts[0]!.title, { exact: true }).click();
  await expect(preview.getByText(collection.prompts[0]!.text, { exact: true })).toBeVisible();
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.screenshot({ path: testInfo.outputPath("collection-preview.png") });
    await page.waitForTimeout(1200);
  }

  const downloadEvent = page.waitForEvent("download");
  await preview.getByRole("button", { name: "Download prompts" }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe("coach-the-reasoning-1.0.0.json");
  const path = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(path);
  expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ prompts: collection.prompts });

  await preview.getByRole("link", { name: "Open prompt library" }).click();
  const defaultPrompt = page.getByRole("combobox", { name: "Default library prompt" });
  const initialDefault = await defaultPrompt.inputValue();
  await expect(page.getByRole("button", { name: /Think aloud before solving/ })).toHaveCount(0);
  if (process.env.LEARNT_E2E_PROOF === "1") await page.waitForTimeout(750);
  const fileChooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await (await fileChooser).setFiles(path);
  await expect(page.getByRole("button", { name: /Think aloud before solving/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Debrief my attempt/ })).toBeVisible();
  await expect(defaultPrompt).toHaveValue(initialDefault);
  const snapshot = await (await page.request.get(host.origin + "/api/v1/settings")).json() as SettingsSnapshot;
  expect(snapshot.prompts.map(({ current }) => current)).toEqual(expect.arrayContaining(
    collection.prompts.map((prompt) => expect.objectContaining({ ...prompt, setBy: "learner" })),
  ));
  const packages = await page.request.get(host.origin + "/api/v1/library/packages");
  expect(await packages.json()).toEqual({ latestSequence: 0, packages: [] });
  if (process.env.LEARNT_E2E_PROOF === "1") await page.waitForTimeout(1600);
});

test("blocks download when a curated prompt collection fails release verification", async ({ page, host, publisher }) => {
  publisher.publish({
    ...(catalogFeed.promptCollections[0]! as CatalogManifest),
    version: "1.0.1",
    compatibleHost: { minimum: "99.0.0", before: "100.0.0" },
  });
  await page.goto(host.signIn);
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  await page.getByRole("button", { name: /Prompt collection.*Coach the Reasoning/ }).click();
  const preview = page.getByRole("article", { name: "Coach the Reasoning preview" });
  await expect(preview.getByRole("alert")).toContainText("Download is blocked");
  await expect(preview.getByRole("alert")).toContainText("requires host 99.0.0");
  await expect(preview.getByRole("alert")).toContainText("failed content verification");
  await expect(preview.getByRole("button", { name: "Download prompts" })).toHaveCount(0);
});

test("blocks a catalog update whose content hash fails and keeps the installed pack usable", async ({ page, host, publisher }) => {
  publisher.publish({
    ...(gridPack as LessonPackManifest),
    version: "1.1.0",
    contentHash: "0".repeat(64),
  });
  await page.goto(host.signIn);
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  const preview = page.getByRole("article", { name: `${gridPack.title} preview` });
  await page.getByRole("button", { name: /Distance on a Coordinate Grid.*v1\.0\.0/ }).click();
  await preview.getByRole("button", { name: "Install pack and required tools" }).click();
  await expect(preview).toContainText("Installed in your library");
  await page.getByRole("button", { name: /Distance on a Coordinate Grid.*v1\.1\.0/ }).click();
  await expect(preview).toContainText("Installation is blocked");
  await expect(preview).toContainText("failed content verification");
  await expect(preview).toContainText("In your library · v1.0.0");
  await expect(preview.getByRole("button", { name: "Install pack", exact: true })).toBeDisabled();
  await page.getByRole("navigation", { name: "Library" }).getByRole("link", { name: "Installed packages" }).click();
  await page.getByRole("button", { name: /Distance on a Coordinate Grid.*v1\.0\.0/ }).click();
  await preview.getByRole("button", { name: "Open lesson: Measure the diagonal" }).click();
  await expect(page.getByText(gridPack.activities[0]!.prompt, { exact: true })).toBeVisible();
});

test("discovers and installs a pack and its tool from a separate catalog release", async ({ page, host, publisher }) => {
  const pack = "Distance Between Two Grid Points";
  const release = page.getByRole("button", { name: new RegExp(pack) });
  const tool = page.getByRole("button", { name: /Grid Distance.*v1\.1\.0/ });
  await page.goto(host.signIn);
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  await expect(page.getByRole("button", { name: /Distance on a Coordinate Grid/ })).toBeVisible();
  await expect(release).toHaveCount(0);

  publisher.release();
  await page.reload();
  await expect(release).toContainText("v1.1.0");
  await release.click();
  const preview = page.getByRole("article", { name: `${pack} preview` });
  await expect(preview).toContainText("By learnt examples");
  await expect(preview).toContainText("Grid Distance");
  await expect(preview).toContainText("Requires v1.1.0");
  await expect(preview).toContainText("Ready to install");
  await expect(preview).toContainText("Read the activity’s position and content");
  const downloaded = await page.request.get(new URL((await preview.getByRole("link", { name: "Download pack" }).getAttribute("href"))!, host.origin).href);
  expect(await downloaded.json()).toMatchObject({ kind: "lesson-pack", id: "coordinate-grid", version: "1.1.0" });
  await preview.getByRole("button", { name: "Install pack and required tools" }).click();
  await expect(preview).toContainText("Installed in your library");
  await preview.getByRole("link", { name: "Open installed library" }).click();
  await expect(page.getByRole("button", { name: /Grid Distance.*v1\.0\.0/ })).toHaveCount(0);
  await expect(tool).toBeVisible();

  publisher.disconnect();
  const restarted = await host.restart();
  await page.goto(restarted.signIn);
  await page.getByRole("link", { name: "Catalog", exact: true }).click();
  await expect(page.getByRole("button", { name: /Distance on a Coordinate Grid/ })).toBeVisible();
  await page.getByRole("navigation", { name: "Library" }).getByRole("link", { name: "Installed packages" }).click();
  await tool.click();
  await expect(page.getByRole("article", { name: "Grid Distance preview" })).toContainText("Executable capability · v1.1.0");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await release.click();
  await preview.getByRole("button", { name: "Open lesson: Measure across the origin" }).click();
  await expect(page.getByText("A is at (-1, -2) and B is at (2, 2). How far apart are they?", { exact: true })).toBeVisible();
});
