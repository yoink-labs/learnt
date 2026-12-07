import { expect, type Page } from "@playwright/test";
import { newCommandId, STUDY_DAYS, studyDate, type ProfileKey } from "@learnt/protocol";
import { test } from "./fixtures.ts";

const browserTimezone = "America/Los_Angeles";
const profileTimezone = "Asia/Tokyo";
const profileWeek = [45, 0, 20, 0, 35, 60, 15];
const goalWeek = [15, 45, 0, 20, 0, 35, 60];

test.use({ timezoneId: browserTimezone, deviceScaleFactor: 2 });

async function expectSchedule(page: Page, timezone: string, availability: number[]) {
  await expect(page.getByText(`Minutes you can study each day · ${timezone}`, { exact: true })).toBeVisible();
  await expect(page.getByLabel("Deadline")).toHaveAttribute("min", studyDate(timezone));
  for (const [day, label] of STUDY_DAYS.entries()) {
    await expect(page.getByRole("spinbutton", { name: `${label} minutes` })).toHaveValue(String(availability[day]));
  }
}

test("uses the Profile schedule for new goals and saves goal-specific edits", async ({ page, host }, testInfo) => {
  await page.goto(host.signIn);
  async function setProfile(key: ProfileKey, value: string | number[], expectedSequence: number) {
    const response = await page.request.post(`${host.origin}/api/v1/settings/commands`, {
      headers: { Origin: host.origin },
      data: { kind: "profile.set", key, value, expectedSequence, commandId: newCommandId() },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }

  await page.getByRole("link", { name: "Study plan", exact: true }).click();
  await expectSchedule(page, browserTimezone, [0, 30, 30, 30, 30, 30, 0]);

  await setProfile("timezone", profileTimezone, 0);
  await page.getByRole("link", { name: "New goal", exact: true }).click();
  await expectSchedule(page, profileTimezone, [0, 30, 30, 30, 30, 30, 0]);

  await setProfile("availability", profileWeek, 1);
  await page.reload();
  await expectSchedule(page, profileTimezone, goalWeek);

  const title = "Backend interview practice";
  const deadline = studyDate(profileTimezone, new Date(Date.now() + 7 * 86_400_000));
  await page.getByRole("textbox", { name: "Goal", exact: true }).fill(title);
  await page.getByRole("textbox", { name: "Role or interview details" }).fill("Practice designing payment APIs and safe retries.");
  await page.getByLabel("Deadline").fill(deadline);
  if (process.env.LEARNT_E2E_PROOF === "1") {
    await page.getByRole("heading", { name: "Create a study goal" }).locator("..").screenshot({
      path: testInfo.outputPath("profile-schedule-new-goal.png"), animations: "disabled",
    });
  }
  await page.getByRole("button", { name: "Research and build plan" }).click();
  await host.finishResearch(1, "succeed");
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(page.getByText("Your study plan is ready.")).toBeVisible();

  async function savedGoal() {
    const goalId = new URL(page.url()).hash.split("/").at(-1)!;
    const response = await page.request.get(`${host.origin}/api/v1/study/${goalId}`);
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  expect(await savedGoal()).toMatchObject({ title, deadline, timezone: profileTimezone, availability: goalWeek });

  await setProfile("timezone", "Europe/Paris", 2);
  await setProfile("availability", [30, 30, 30, 30, 30, 0, 0], 3);
  await page.getByRole("button", { name: "Edit availability" }).click();
  await expectSchedule(page, profileTimezone, goalWeek);
  await page.getByRole("spinbutton", { name: "Sat minutes" }).fill("75");
  await page.getByRole("button", { name: "Save and refit plan" }).click();
  await expect(page.getByRole("heading", { name: "Edit deadline and availability" })).toBeHidden();
  expect(await savedGoal()).toMatchObject({ timezone: profileTimezone, availability: [...goalWeek.slice(0, 6), 75] });
});
