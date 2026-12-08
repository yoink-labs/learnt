import type { CommandReceipt, CreateLessonResult } from "@learnt/protocol";
import { expect } from "@playwright/test";
import { test } from "./fixtures.ts";

const proof = process.env.LEARNT_E2E_PROOF === "1";
if (proof) test.use({ deviceScaleFactor: 2 });

test("connects saved notebook passages and opens the exact appearance after rename and reorder", async ({ page, host }, testInfo) => {
  const signIn = await page.request.get(host.signIn);
  expect(signIn.ok()).toBe(true);
  const save = async <Result>(path: string, data: object) => {
    const response = await page.request.post(`${host.origin}/api/v1${path}`, {
      headers: { Origin: host.origin },
      data: { commandId: crypto.randomUUID(), ...data },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json() as CommandReceipt<Result>).result;
  };
  const { lesson: { id: systems } } = await save<CreateLessonResult>("/lessons", { title: "Distributed systems" });
  const { lesson: { id: gps } } = await save<CreateLessonResult>("/lessons", { title: "GPS measurements" });
  const source = "Clock drift makes physical timestamps disagree across machines.";
  const target = "The signal's travel time determines the measured distance.";
  const compose = (lessonId: string, data: object) => save(`/lessons/${lessonId}/commands`, { kind: "notebook.compose", ...data });
  await compose(systems, {
    pageId: "clock-notes", title: "Clock lab notes",
    blocks: [
      { id: "intro", kind: "passage", text: "Each machine has a physical clock." },
      { id: "drift", kind: "passage", text: source },
    ],
  });
  await compose(systems, { pageId: "summary", title: "Lab summary" });
  await compose(gps, {
    pageId: "receiver", title: "Signal travel time",
    blocks: [{ id: "timing", kind: "passage", text: target }],
  });

  const lessonUrl = `${host.origin}/#/lessons/${systems}`;
  await page.goto(`${lessonUrl}?notebook=clock-notes`);
  const notebook = page.getByRole("region", { name: "Lesson notebook" });
  const original = notebook.getByRole("region", { name: "Notebook passage" }).filter({ hasText: source });
  const connections = page.getByRole("complementary", { name: "Lesson connections" });
  await expect(original).toBeVisible();
  if (proof) await page.waitForTimeout(1200);
  await original.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(connections.getByText(source, { exact: true })).toBeVisible();
  const search = connections.getByRole("searchbox");
  await search.fill("travel time");
  const hits = connections.getByTestId("search-hit");
  await expect(hits).toHaveCount(1);
  await hits.getByRole("button").click();
  await expect(connections.getByTestId("search-preview")).toContainText(target);
  if (proof) await page.waitForTimeout(1600);
  await connections.getByRole("button", { name: "Use this passage" }).click();
  await connections.getByRole("button", { name: "Find and save connection" }).click();
  await expect(connections.getByRole("status")).toHaveText("Connection saved");
  await expect(connections.getByText("Suggested by demo-tutor")).toBeVisible();
  if (proof) await page.waitForTimeout(1600);
  await connections.getByRole("button", { name: "Close" }).click();

  await notebook.getByRole("button", { name: "Rename", exact: true }).click();
  await notebook.getByRole("textbox", { name: "Page title" }).fill("Receiver clock drift");
  await notebook.getByRole("button", { name: "Save title" }).click();
  await expect(notebook.getByRole("heading", { name: "Receiver clock drift" })).toBeVisible();
  await notebook.getByRole("button", { name: "Move page down" }).click();
  await expect(notebook.getByText("Page 2 of 2")).toBeVisible();
  if (proof) await page.waitForTimeout(1300);
  await notebook.getByRole("button", { name: "Lab summary", exact: true }).click();
  await expect(notebook.getByRole("heading", { name: "Lab summary" })).toBeVisible();

  await page.getByRole("button", { name: "Connections", exact: true }).click();
  await connections.getByRole("link", { name: "Open concept map" }).click();
  await page.getByRole("button", { name: "Clock drift, 1 reference" }).click();
  const appearance = page.getByRole("complementary", { name: "Clock drift" })
    .locator("section").filter({ has: page.getByRole("heading", { name: "Appearances", exact: true }) });
  await expect(appearance.getByText(source, { exact: true })).toBeVisible();
  if (proof) await page.waitForTimeout(1600);
  await appearance.getByRole("link", { name: "Open in notebook" }).click();
  await expect(page).toHaveURL(`${lessonUrl}?notebook=clock-notes&block=drift`);
  await expect(notebook.getByRole("heading", { name: "Receiver clock drift" })).toBeVisible();
  await expect(notebook.getByText("Page 2 of 2")).toBeVisible();
  await expect(original).toBeFocused();
  await expect(original).toBeInViewport();

  if (proof) {
    await page.screenshot({
      path: testInfo.outputPath("notebook-concept-backlink.png"),
      clip: { x: 0, y: 0, width: 1100, height: 545 },
    });
    await page.waitForTimeout(2000);
  }
});
