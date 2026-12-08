import { expect } from "@playwright/test";
import { newCommandId, studyDate, type SharedFocusBundle, type StudyPlan } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test.use({ deviceScaleFactor: 2 });

test("shortens an unstarted activity and refits the saved plan", async ({ page, host }, testInfo) => {
  const today = studyDate("UTC");
  const tomorrow = studyDate("UTC", new Date(Date.parse(today) + 86_400_000));
  const tomorrowLabel = new Date(tomorrow).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  const timing = { deadline: tomorrow, timezone: "UTC", availability: Array<number>(7).fill(30) };
  const activity = {
    id: "integration", title: "API integration drill", description: "Apply safe retries to a payment API.",
    skillId: "backend.integration", minutes: 45, sourceIndexes: [0], prerequisiteIds: ["retries"],
  };
  const source = { kind: "official", title: "Stripe API · Idempotent requests", url: "https://docs.stripe.com/api/idempotent_requests" } as const;
  const share: SharedFocusBundle = {
    format: "learnt.study-plan", version: 2, prompts: [], milestoneIds: [activity.id], timeline: { kind: "flexible" },
    target: { title: "Backend API interview practice", description: "Practice reliable API requests.", deadline: tomorrow, timezone: "UTC" },
    proposal: {
      summary: "Learn safe retries, then apply them in an integration drill.", sources: [source],
      activities: [
        { id: "retries", title: "Safe retries and idempotency", description: "Handle a lost response without charging twice.",
          skillId: "backend.idempotency", minutes: 30, sourceIndexes: [0] },
        activity,
      ],
    },
  };

  await page.goto(host.signIn);
  const study = `${host.origin}/api/v1/study`;
  const command = (data: object) => page.request.post(`${study}/commands`, {
    headers: { Origin: host.origin }, data: { commandId: newCommandId(), ...data },
  });
  const imported = await command({ kind: "study.import", share, timing });
  expect(imported.ok(), await imported.text()).toBe(true);
  const { result: { goalId } } = await imported.json();
  const readPlan = async (): Promise<StudyPlan> => (await page.request.get(`${study}/${goalId}`)).json();
  const original = await readPlan();
  expect(original.items.map(({ date }) => date)).toEqual([tomorrow, null]);
  await page.goto(`${host.origin}/#/study/${goalId}`);
  const overflow = page.getByRole("region", { name: "Beyond capacity" });
  const scheduled = page.locator("section").filter({ has: page.getByRole("heading", { name: "Scheduled sessions" }) });
  await expect(overflow).toContainText("These sessions need 45 min");
  await expect(scheduled).not.toContainText(activity.title);
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  if (proof) await page.waitForTimeout(2200);

  await overflow.getByRole("button", { name: "Edit duration" }).click();
  const minutes = overflow.getByRole("spinbutton", { name: "Estimated minutes" });
  await expect(minutes).toHaveValue("45");
  await minutes.fill("20");
  if (proof) await page.waitForTimeout(2200);
  await overflow.getByRole("button", { name: "Save and refit" }).click();

  await expect(overflow).toHaveCount(0);
  const row = scheduled.locator(".study-row").filter({ hasText: activity.title });
  await expect(row).toContainText(`${tomorrowLabel} · 20 min · Milestone`);
  await expect(scheduled.locator(".study-row").first()).toContainText("Due today · 30 min");
  await expect(row).toContainText("Schedule after Safe retries and idempotency");
  await expect(row.getByRole("link", { name: source.title })).toHaveAttribute("href", source.url);
  await expect(page.getByText("Planned work left").locator("..")).toContainText("50 min");
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("refitted-duration.png"), animations: "disabled" });
    await page.waitForTimeout(3000);
  }

  const saved = await readPlan();
  expect(saved.proposal).toEqual({ ...share.proposal, activities: [share.proposal.activities[0], { ...activity, minutes: 20 }] });
  expect(saved.items.map(({ date }) => date)).toEqual([today, tomorrow]);
  expect(saved.milestoneIds).toEqual([activity.id]);

  const edit = { kind: "study.edit", goalId, activity: { id: activity.id, minutes: 25 } };
  const stale = await command({ ...edit, expectedRevision: original.revision });
  expect(stale.status()).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { code: "stale_revision" } });
  const invalid = await command({ ...edit, expectedRevision: saved.revision, activity: { id: activity.id, minutes: 0 } });
  expect(invalid.status()).toBe(400);
  expect(await readPlan()).toEqual(saved);

  if (proof) return;
  const started = await command({ kind: "study.start", goalId, activityId: activity.id });
  expect(started.ok(), await started.text()).toBe(true);
  const pending = await readPlan();
  const locked = await command({ ...edit, expectedRevision: pending.revision });
  expect(locked.status()).toBe(409);
  expect(await locked.json()).toMatchObject({ error: { code: "study_activity_unavailable" } });
  await page.reload();
  await expect(row.getByRole("link", { name: "Resume" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Edit duration" })).toHaveCount(0);
});

test("updates an overdue activity’s recovery slot when its estimate changes", async ({ page, host }) => {
  const monday = new Date("2026-01-05T12:00:00Z");
  const tuesday = new Date("2026-01-06T12:00:00Z");
  await host.setClock(monday);
  await page.clock.setFixedTime(monday);
  await page.goto(host.signIn);
  await page.getByRole("link", { name: "Study plan", exact: true }).click();
  await page.getByRole("textbox", { name: "Goal", exact: true }).fill("Backend interview practice");
  await page.getByRole("textbox", { name: "Role or interview details" }).fill("Practice payment APIs before an interview.");
  await page.getByLabel("Deadline").fill("2026-01-07");
  await page.getByRole("spinbutton", { name: "Mon minutes" }).fill("25");
  await page.getByRole("spinbutton", { name: "Tue minutes" }).fill("30");
  await page.getByRole("spinbutton", { name: "Wed minutes" }).fill("20");
  await page.getByRole("button", { name: "Research and build plan" }).click();
  await host.finishResearch(1, "dated");
  const scheduled = page.locator("section").filter({ has: page.getByRole("heading", { name: "Scheduled sessions" }) });
  const missed = scheduled.locator(".study-row").filter({ hasText: "Cursor pagination" });
  await expect(missed).toContainText("Due today · 25 min");

  await host.setClock(tuesday);
  await page.clock.setFixedTime(tuesday);
  await page.reload();
  await expect(missed).toContainText("Overdue · Jan 5 · 25 min");
  await expect(missed).toContainText("No slot fits this session before the target date.");
  await missed.getByRole("button", { name: "Edit duration" }).click();
  await missed.getByRole("spinbutton", { name: "Estimated minutes" }).fill("20");
  await missed.getByRole("button", { name: "Save and refit" }).click();
  await expect(missed).toContainText("Overdue · Jan 5 · 20 min");
  await expect(missed).toContainText("Proposed date Jan 7");
  await expect(scheduled.locator(".study-row").filter({ hasText: "Safe retries and idempotency" })).toContainText("Due today · 30 min");

  const goalId = new URL(page.url()).hash.split("/").at(-1);
  const response = await page.request.get(`${host.origin}/api/v1/study/${goalId}`);
  expect(response.ok()).toBe(true);
  const saved: StudyPlan = await response.json();
  expect(saved.items.find(({ id }) => id === "paging")).toMatchObject({
    date: "2026-01-05", minutes: 20, suggestedDate: "2026-01-07", lessonId: null,
  });
  await missed.getByRole("button", { name: "Accept new date" }).click();
  await expect(missed).toContainText("Jan 7 · 20 min");
  await expect(missed).not.toContainText("Overdue");
});
