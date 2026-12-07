import { expect } from "@playwright/test";
import { STUDY_DAYS, studyDate, type ConceptGraph, type StudyPlan, type StudyShare } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test.use({ deviceScaleFactor: 2 });

test("opens existing concept evidence for a matched skill and fresh practice for a gap", async ({ page, host }, info) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const quote = "Clock drift makes physical timestamps disagree across machines.";
  await page.goto(host.signIn);
  const request = page.request;
  const post = async (path: string, data: Record<string, unknown>) => {
    const response = await request.post(`${host.origin}/api/v1${path}`, {
      data, headers: { origin: host.origin },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const commandId = () => crypto.randomUUID();
  const { lessonId } = await post("/lessons", { commandId: commandId(), title: "Clocks across machines" });
  const { result: { messageId } } = await post(`/lessons/${lessonId}/commands`, {
    commandId: commandId(), kind: "message.send", text: quote,
  });
  await post(`/lessons/${lessonId}/commands`, {
    commandId: commandId(), kind: "object.create", objectId: "logical-clocks",
    object: { kind: "text", x: 40, y: 40, width: 260, height: 60, text: "Logical clocks order events without synchronized time." },
  });
  await post("/concepts/connect", {
    commandId: commandId(),
    source: { kind: "message", lessonId, messageId },
    target: { kind: "object", lessonId, objectId: "logical-clocks", revision: 1 },
  });
  const graph: ConceptGraph = await (await request.get(`${host.origin}/api/v1/concepts`)).json();
  const concept = graph.concepts.find(({ name }) => name === "Clock drift");
  expect(concept?.appearances[0]).toMatchObject({ quote, lessonTitle: "Clocks across machines" });

  await page.getByRole("link", { name: "Study plan", exact: true }).click();
  await page.getByRole("textbox", { name: "Goal", exact: true }).fill("Distributed systems interview");
  await page.getByRole("textbox", { name: "Role or interview details" }).fill("Explain clock drift and budget API requests across workers.");
  await page.getByLabel("Deadline").fill(studyDate("UTC"));
  await page.getByRole("spinbutton", { name: `${STUDY_DAYS[new Date().getUTCDay()]} minutes` }).fill("60");
  await page.getByRole("button", { name: "Research and build plan" }).click();
  await host.finishResearch(1, "concept-match");

  const scheduled = page.locator("section").filter({ has: page.getByRole("heading", { name: "Scheduled sessions" }) });
  const matched = scheduled.locator(".study-row").filter({ hasText: "Diagnose clock drift" });
  const gap = scheduled.locator(".study-row").filter({ hasText: "Rate-limit budgeting" });
  const evidence = matched.getByRole("link", { name: "View concept evidence" });
  await expect(evidence).toBeVisible();
  await expect(gap.getByRole("link", { name: "View concept evidence" })).toHaveCount(0);
  const goalId = new URL(page.url()).hash.split("/").at(-1)!;
  const goalUrl = `${host.origin}/api/v1/study/${goalId}`;
  const plan: StudyPlan = await (await request.get(goalUrl)).json();
  expect(plan.proposal?.activities[0]?.conceptId).toBe(concept?.id);
  expect(plan.items.map(({ lessonId }) => lessonId)).toEqual([null, null]);

  const legacy: StudyShare = await (await request.get(`${goalUrl}/export`)).json();
  const bundle: StudyShare = await post(`/study/${goalId}/export`, {
    schedule: "flexible", activityIds: plan.items.map(({ id }) => id), milestoneIds: [], promptIds: [], guidance: false,
  });
  for (const share of [legacy, bundle]) {
    expect(share.proposal.activities).toHaveLength(2);
    expect(share.proposal.activities[0]).not.toHaveProperty("conceptId");
  }
  if (proof) {
    await scheduled.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1600);
  }

  await evidence.click();
  const appearances = page.getByRole("complementary", { name: "Clock drift", exact: true });
  await expect(appearances).toContainText(quote);
  await expect(appearances).toContainText("Clocks across machines");
  const passage = appearances.getByRole("link", { name: "Open passage" });
  await expect(passage).toHaveAttribute("href", `#/lessons/${lessonId}?message=${messageId}&start=0&end=${quote.length}`);
  if (proof) {
    await page.screenshot({ path: info.outputPath("clock-drift-evidence.png"), animations: "disabled" });
    await page.waitForTimeout(1800);
  }
  await passage.click();
  await expect(page).toHaveURL(new RegExp(`#/lessons/${lessonId}\\?message=${messageId}`));
  if (proof) await page.waitForTimeout(1200);

  await page.goBack();
  await expect(appearances).toBeVisible();
  await page.goBack();
  await gap.getByRole("button", { name: "Practice", exact: true }).click();
  await expect(page.getByRole("region", { name: "Question", exact: true })).toContainText("How many requests remain in the shared budget?");
  expect(new URL(page.url()).hash).not.toContain(lessonId);
  if (proof) await page.waitForTimeout(2000);
});
