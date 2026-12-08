import { expect } from "@playwright/test";
import { conceptPath, type ConceptGraph, type StudyPlan, type StudyShare } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test.use({ deviceScaleFactor: 2 });

test("keeps matched concept evidence through duration edits and recovery, and opens fresh gap practice", async ({ page, host }, info) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const quote = "Clock drift makes physical timestamps disagree across machines.";
  const monday = new Date("2026-01-05T12:00:00Z");
  const tuesday = new Date("2026-01-06T12:00:00Z");
  await host.setClock(monday);
  await page.clock.setFixedTime(monday);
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
  await page.getByLabel("Deadline").fill("2026-01-07");
  await page.getByRole("spinbutton", { name: "Mon minutes" }).fill("15");
  await page.getByRole("spinbutton", { name: "Tue minutes" }).fill("25");
  await page.getByRole("spinbutton", { name: "Wed minutes" }).fill("10");
  await page.getByRole("button", { name: "Research and build plan" }).click();
  await host.finishResearch(1, "concept-match");

  const scheduled = page.locator("section").filter({ has: page.getByRole("heading", { name: "Scheduled sessions" }) });
  const matched = scheduled.locator(".study-row").filter({ hasText: "Diagnose clock drift" });
  const gap = scheduled.locator(".study-row").filter({ hasText: "Rate-limit budgeting" });
  const evidence = matched.getByRole("link", { name: "View concept evidence" });
  expect(concept).toBeDefined();
  const conceptHref = `#${conceptPath(concept!.id)}`;
  await expect(evidence).toHaveAttribute("href", conceptHref);
  await expect(gap.getByRole("link", { name: "View concept evidence" })).toHaveCount(0);
  const goalId = new URL(page.url()).hash.split("/").at(-1)!;
  const goalUrl = `${host.origin}/api/v1/study/${goalId}`;
  const readPlan = async (): Promise<StudyPlan> => {
    const response = await request.get(goalUrl);
    expect(response.ok()).toBe(true);
    return response.json();
  };
  const plan = await readPlan();
  expect(plan.proposal?.activities[0]?.conceptId).toBe(concept?.id);
  expect(plan.items.map(({ date }) => date)).toEqual(["2026-01-05", "2026-01-06"]);
  expect(plan.items.map(({ lessonId }) => lessonId)).toEqual([null, null]);

  const legacy: StudyShare = await (await request.get(`${goalUrl}/export`)).json();
  const bundle: StudyShare = await post(`/study/${goalId}/export`, {
    schedule: "flexible", activityIds: plan.items.map(({ id }) => id), milestoneIds: [], promptIds: [], guidance: false,
  });
  for (const share of [legacy, bundle]) {
    expect(share.proposal.activities).toHaveLength(2);
    expect(share.proposal.activities[0]).not.toHaveProperty("conceptId");
  }

  await host.setClock(tuesday);
  await page.clock.setFixedTime(tuesday);
  await page.reload();
  await expect(matched).toContainText("Overdue · Jan 5 · 15 min");
  await expect(matched).toContainText("No slot fits this session before the target date.");
  await expect(evidence).toHaveAttribute("href", conceptHref);
  const overdue = await readPlan();
  await matched.getByRole("button", { name: "Edit duration", exact: true }).click();
  await matched.getByRole("spinbutton", { name: "Estimated minutes" }).fill("10");
  await matched.getByRole("button", { name: "Save and refit", exact: true }).click();
  await expect(matched).toContainText("Overdue · Jan 5 · 10 min");
  await expect(matched).toContainText("Proposed date Jan 7");
  await expect(evidence).toHaveAttribute("href", conceptHref);
  const shortened = await readPlan();
  expect(shortened.revision).toBe(overdue.revision + 1);
  expect(shortened.proposal).toEqual({
    ...plan.proposal,
    activities: [{ ...plan.proposal?.activities[0], minutes: 10 }, plan.proposal?.activities[1]],
  });
  expect(shortened.items).toEqual([{ ...overdue.items[0], minutes: 10, suggestedDate: "2026-01-07" }, overdue.items[1]]);
  if (proof) {
    await scheduled.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1600);
  }
  await matched.getByRole("button", { name: "Accept new date" }).click();
  await expect(matched).toContainText("Jan 7 · 10 min");
  await expect(matched).not.toContainText("Overdue");
  await expect(gap).toContainText("Due today · 25 min");
  await expect(evidence).toHaveAttribute("href", conceptHref);
  const recovered = await readPlan();
  expect(recovered.revision).toBe(shortened.revision + 1);
  expect(recovered.proposal).toEqual(shortened.proposal);
  expect(recovered.items).toEqual([{ ...plan.items[0], minutes: 10, date: "2026-01-07" }, plan.items[1]]);
  if (proof) await page.waitForTimeout(1200);

  await test.step("Keep concept evidence when applying a duration proposal from the lesson", async () => {
    await page.getByRole("link", { name: "Research conversation" }).click();
    const message = page.getByRole("textbox", { name: "Message", exact: true });
    await message.fill("The exercises feel long. Can we spend 9 minutes on clock drift?");
    await message.press("Enter");
    const preview = page.getByRole("region", { name: "Proposed plan change" });
    await expect(preview).toContainText("Diagnose clock drift · 10 min → 9 min");
    await expect(preview).toContainText("Schedule · 2026-01-07 → 2026-01-06");
    await expect(preview).toContainText("Rate-limit budgeting · 2026-01-06 → Unscheduled");
    await preview.getByRole("button", { name: "Apply change" }).click();
    await page.getByRole("status").filter({ hasText: "Plan change applied." }).getByRole("link", { name: "Open study plan" }).click();
    await expect(matched).toContainText("Due today · 9 min");
    await expect(evidence).toHaveAttribute("href", conceptHref);
    const applied = await readPlan();
    expect(applied.revision).toBe(recovered.revision + 1);
    expect(applied.proposal?.activities).toEqual([{ ...recovered.proposal?.activities[0], minutes: 9 }, recovered.proposal?.activities[1]]);
    expect(applied.items.map(({ date }) => date)).toEqual(["2026-01-06", null]);
  });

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
  const overflowGap = page.getByRole("region", { name: "Beyond capacity" }).locator(".study-row").filter({ hasText: "Rate-limit budgeting" });
  await overflowGap.getByRole("button", { name: "Practice", exact: true }).click();
  await expect(page.getByRole("region", { name: "Question", exact: true })).toContainText("How many requests remain in the shared budget?");
  expect(new URL(page.url()).hash).not.toContain(lessonId);
  if (proof) await page.waitForTimeout(2000);
});
