import { expect } from "@playwright/test";
import { gpsIds } from "@learnt/bridge";
import type { AssessmentDraft, AssessmentRun, LessonAsset } from "@learnt/protocol";
import { referencedPack } from "../../host/test/fixtures/referencedPack.ts";
import { test } from "./fixtures.ts";

const proof = process.env.LEARNT_E2E_PROOF === "1";

test("opens the exact assessment submission from Lesson assets and names it before deletion", async ({ page, host }, testInfo) => {
  await page.goto(host.signIn);
  const api = host.origin + "/api/v1";
  const headers = { Origin: host.origin };
  async function post(path: string, data: object) {
    const response = await page.request.post(api + path, { headers, data: { commandId: crypto.randomUUID(), ...data } });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }

  const { lessonId } = await post("/lessons", { title: "GPS positioning" });
  const lesson = `/lessons/${lessonId}`;
  const { shared } = await referencedPack();
  const uploaded = await page.request.post(api + "/assets", {
    headers: { ...headers, "Content-Type": "image/png" }, data: Buffer.from(shared.data, "base64"),
  });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  const { hash } = await uploaded.json();
  const name = "Receiver sketch.pdf";
  const command = (data: object) => post(lesson + "/commands", data);
  await command({ kind: "message.send", text: "Here are the worksheet pages.", attachments: [
    { hash, name, source: "web", page: 1 }, { hash, name, source: "web", page: 2 },
  ] });
  await page.goto(`${host.origin}/#${lesson}`);
  const message = page.getByRole("textbox", { name: "Message" });
  await message.fill("How does GPS find my position?");
  const { result: { object } } = await command({ kind: "asset.place", hash, page: 1, x: 80, y: 400 });
  await message.press("Enter");
  await expect(page.getByText(/I've drawn three rings on the canvas/)).toBeVisible();
  const { result: { card } } = await command({ kind: "card.save", questionId: gpsIds(lessonId).step("ab") });
  const assessment = (data: object) => post("/assessments/commands", data);
  const questionnaire: AssessmentDraft = {
    title: "Satellite ranging", objective: "Find candidate receiver positions from satellite distance rings.",
    format: "independent", goalId: null, items: [{ kind: "bank", cardId: card.id }],
  };
  const saved = await assessment({ kind: "save", questionnaire });
  const { id: runId } = await assessment({ kind: "start", id: saved.id, version: saved.version });
  const runPath = `/assessments/runs/${runId}`;
  async function readRun(): Promise<AssessmentRun> {
    const response = await page.request.get(api + runPath);
    expect(response.ok()).toBe(true);
    return response.json();
  }
  async function assets(): Promise<LessonAsset[]> {
    const response = await page.request.get(api + lesson + "/assets");
    expect(response.ok()).toBe(true);
    return (await response.json()).assets;
  }

  expect((await readRun()).questionnaire.items[0]?.diagram?.objects).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: object.id, revision: 1, assetHash: hash })]),
  );
  const before = (await assets()).find((asset) => asset.page === 1)!;
  expect(before.references.filter(({ kind }) => kind === "assessment")).toEqual([]);

  await page.goto(`${host.origin}/#${runPath}`);
  const diagram = page.getByRole("img", { name: "Frozen assessment diagram" });
  await diagram.click({ position: { x: 180, y: 100 } });
  await page.getByRole("button", { name: "Submit answer" }).click();
  await expect(page.getByRole("button", { name: "Revise answer" })).toBeVisible();
  await page.getByRole("button", { name: "Revise answer" }).click();
  await diagram.click({ position: { x: 310, y: 140 } });
  await page.getByRole("button", { name: "Submit answer" }).click();
  await expect(page.getByRole("button", { name: "Finish and debrief" })).toBeVisible();
  const submitted = await readRun();
  const [first, revised] = submitted.responses[0]!.attempts;
  expect(revised?.revisionOf).toBe(first?.id);
  expect(submitted.state).toBe("active");
  expect(first?.grade).toBeUndefined();

  const dialog = page.getByRole("dialog", { name: "Lesson assets" });
  const file = dialog.getByRole("button", { name: /Receiver sketch\.pdf · page 1/ });
  const firstLabel = "Satellite ranging · Round 1 · Question 1 · Submission 1";
  async function openAssets() {
    await page.goto(`${host.origin}/#${lesson}`);
    await page.getByRole("button", { name: "Assets", exact: true }).click();
    await file.click();
  }
  const current = await assets();
  expect(current.find(({ page }) => page === 1)?.references.filter(({ kind }) => kind === "assessment")).toEqual([
    { kind: "assessment", id: first!.id, runId, label: firstLabel },
    { kind: "assessment", id: revised!.id, runId, label: "Satellite ranging · Round 1 · Question 1 · Submission 2" },
  ]);
  expect(current.find(({ page }) => page === 2)?.references.filter(({ kind }) => kind === "assessment")).toEqual([]);
  const staleDelete = await page.request.delete(api + lesson + "/assets/" + hash, {
    headers, params: { page: 1, confirmation: before.confirmation },
  });
  expect(staleDelete.status()).toBe(409);

  await openAssets();
  await dialog.getByRole("button", { name: firstLabel }).click();
  await expect(page).toHaveURL(`${host.origin}/#${runPath}?attempt=${first!.id}`);
  const target = page.getByRole("group", { name: "Submission 1", exact: true });
  await expect(target).toBeFocused();
  await expect(target.getByText("Answer recorded. Feedback is held for the debrief.")).toBeVisible();
  expect(await readRun()).toEqual(submitted);
  await page.getByRole("link", { name: "Back to round" }).click();
  await page.getByRole("button", { name: "Finish and debrief" }).click();
  await expect(page.getByRole("heading", { name: "Debrief", exact: true })).toBeVisible();

  await openAssets();
  if (proof) await page.waitForTimeout(700);
  await dialog.getByRole("button", { name: firstLabel }).click();
  await expect(target).toBeFocused();
  await expect(target.getByRole("img", { name: "Submitted diagram positions" }).locator("image")).toHaveAttribute("href", new RegExp(hash));
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("exact-assessment-submission.png"), animations: "disabled" });
    await page.waitForTimeout(1000);
  }
  await openAssets();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  const warning = dialog.getByRole("alert");
  await expect(warning).toContainText(firstLabel);
  await expect(warning).toContainText("Satellite ranging · Round 1 · Question 1 · Submission 2");
  if (proof) {
    await dialog.screenshot({ path: testInfo.outputPath("assessment-asset-delete-warning.png"), animations: "disabled" });
    await page.waitForTimeout(1200);
  }
  await warning.getByRole("button", { name: "Cancel" }).click();
  await expect(warning).toBeHidden();
  await expect(file).toBeVisible();
  expect((await assets()).find(({ page }) => page === 1)?.name).toBe(name);
  if (proof) {
    await page.waitForTimeout(800);
    const video = page.video()!;
    await page.close();
    await video.saveAs(testInfo.outputPath("assessment-asset-references.webm"));
  }
});
