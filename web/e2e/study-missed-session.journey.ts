import { expect } from "@playwright/test";
import type { StudyPlan } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test.use({ deviceScaleFactor: 2 });

for (const hasSlot of [true, false]) {
  test(hasSlot ? "recover only the missed session from Study Plan" : "keep a missed session pending when no slot fits",
    async ({ page, host }, testInfo) => {
      const proof = process.env.LEARNT_E2E_PROOF === "1";
      const monday = new Date("2026-01-05T12:00:00Z");
      const tuesday = new Date("2026-01-06T12:00:00Z");
      const scheduled = page.locator("section").filter({ has: page.getByRole("heading", { name: "Scheduled sessions" }) });
      const missed = scheduled.locator(".study-row").filter({ hasText: "Cursor pagination" });
      const other = scheduled.locator(".study-row").filter({ hasText: "Safe retries and idempotency" });
      await host.setClock(monday);
      await page.clock.setFixedTime(monday);
      await page.goto(host.signIn);
      await page.getByRole("link", { name: "Study plan", exact: true }).click();
      await page.getByRole("textbox", { name: "Goal", exact: true }).fill("Backend interview practice");
      await page.getByRole("textbox", { name: "Role or interview details" }).fill("Practice payment APIs before an interview.");
      await page.getByLabel("Deadline").fill("2026-01-07");
      await page.getByRole("spinbutton", { name: "Mon minutes" }).fill("25");
      await page.getByRole("spinbutton", { name: "Tue minutes" }).fill("30");
      await page.getByRole("spinbutton", { name: "Wed minutes" }).fill(hasSlot ? "25" : "0");
      await page.getByRole("button", { name: "Research and build plan" }).click();
      await host.finishResearch(1, "dated");
      await expect(missed).toContainText("Due today · 25 min");
      await expect(other).toContainText("Jan 6 · 30 min");
      await expect(missed.getByRole("button", { name: "Accept new date" })).toHaveCount(0);
      const planUrl = page.url();
      const goalId = planUrl.split("/").at(-1);
      const readPlan = async (): Promise<StudyPlan> => {
        const response = await page.request.get(`${host.origin}/api/v1/study/${goalId}`);
        expect(response.ok()).toBe(true);
        return response.json();
      };

      await host.setClock(tuesday);
      await page.clock.setFixedTime(tuesday);
      await page.reload();
      await expect(missed).toContainText("Overdue · Jan 5 · 25 min");
      await expect(missed).toContainText("still pending and counts toward the work left");
      await expect(other).toContainText("Due today · 30 min");
      const before = await readPlan();
      expect(before.items.map(({ lessonId }) => lessonId)).toEqual([null, null]);

      if (!hasSlot) {
        await expect(missed).toContainText("No slot fits this session before the target date.");
        await expect(missed.getByRole("button", { name: "Accept new date" })).toHaveCount(0);
        expect(before.items[0]).toMatchObject({ date: "2026-01-05", suggestedDate: null, completed: false });
        return;
      }

      await expect(missed).toContainText("Proposed date Jan 7");
      if (proof) {
        await scheduled.scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath("missed-session-proposal.png"), animations: "disabled" });
        await page.waitForTimeout(1800);
      }
      await missed.getByRole("button", { name: "Dismiss", exact: true }).click();
      await expect(missed).toContainText("Overdue · Jan 5 · 25 min");
      await expect(missed).not.toContainText("Proposed date");
      expect(await readPlan()).toEqual(before);
      if (proof) await page.waitForTimeout(1400);

      await missed.getByRole("button", { name: "Review new date" }).click();
      await expect(missed).toContainText("Proposed date Jan 7");
      if (proof) await page.waitForTimeout(1200);
      await missed.getByRole("button", { name: "Accept new date" }).click();
      await expect(missed).toContainText("Jan 7 · 25 min");
      await expect(missed).not.toContainText("Overdue");
      await expect(other).toContainText("Due today · 30 min");
      await expect(page).toHaveURL(planUrl);
      const after = await readPlan();
      expect(after.revision).toBe(before.revision + 1);
      expect(after.items).toEqual([{ ...before.items[0], date: "2026-01-07", suggestedDate: undefined }, before.items[1]]);
      if (proof) await page.waitForTimeout(2000);
    });
}
