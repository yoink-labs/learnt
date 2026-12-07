import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { expect } from "@playwright/test";
import type { LessonPackManifest } from "@learnt/protocol";
import gridPack from "../../host/src/catalog/grid-pack.json" with { type: "json" };
import { test as base } from "./fixtures.ts";

const test = base.extend<{ publisher: { url: string; release(): void; publish(pack: LessonPackManifest): void; disconnect(): void } }>({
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
        publish(pack) { body = JSON.stringify({ schemaVersion: 1, packages: [pack] }); },
        disconnect() { status = 503; },
      });
    } finally {
      await new Promise<void>((resolve, reject) =>
        publisher.close((error) => error ? reject(error) : resolve()));
    }
  },
  catalogUrl: async ({ publisher }, use) => use(publisher.url),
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
