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
