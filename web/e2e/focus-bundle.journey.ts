import { expect } from "@playwright/test";
import { newCommandId, studyDate } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("downloads a selected focus bundle and imports it after a fixed-calendar preview", async ({ page, host }, testInfo) => {
  await page.goto(host.signIn);
  async function post(path: string, input: Record<string, unknown>) {
    const res = await page.request.post(`${host.origin}/api/v1${path}`, {
      headers: { Origin: host.origin }, data: { ...input, commandId: newCommandId() },
    });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  }
  const deadline = studyDate("UTC", new Date(Date.now() + 7 * 86_400_000));
  const { result: { goalId } } = await post("/study/commands", {
    kind: "study.create",
    target: { title: "Backend interview", description: "Practice payment APIs", deadline, timezone: "UTC", availability: Array(7).fill(90) },
  });
  await host.finishResearch(1, "succeed");
  for (const [expectedSequence, id, title, text] of [
    [0, "coach", "Design coach", "Ask me for a trade-off."],
    [1, "review", "Review coach", "Start with a quick recall question."],
  ] as const) {
    await post("/settings/commands", { kind: "prompt.save", expectedSequence, id, title, text });
  }
  await post("/settings/commands", { kind: "focus.set", expectedSequence: 2, id: `study:${goalId}`, promptId: "coach", override: "Use payment API examples." });
  await page.goto(`${host.origin}/#/study/${goalId}`);
  await page.getByRole("button", { name: "Export bundle" }).click();
  const exportPanel = page.getByRole("region", { name: "Export focus bundle" });
  await expect(exportPanel.getByLabel("Schedule")).toHaveValue("flexible");
  await exportPanel.getByLabel("Schedule").selectOption("fixed");
  await exportPanel.getByRole("checkbox", { name: "Cursor pagination", exact: true }).uncheck();
  await exportPanel.getByRole("checkbox", { name: "API integration drill", exact: true }).uncheck();
  await exportPanel.getByRole("checkbox", { name: "Milestone for Rate-limit budgeting" }).check();
  await exportPanel.getByRole("checkbox", { name: /Design coach/ }).check();
  await exportPanel.getByRole("checkbox", { name: "Review coach" }).check();
  await exportPanel.getByRole("checkbox", { name: "Include focus guidance" }).check();
  const preview = exportPanel.getByRole("region", { name: "Export preview" });
  await expect(preview.getByRole("listitem")).toHaveCount(2);
  await expect(preview).toContainText("Milestone");
  await expect(preview).toContainText("Design coach · Active prompt");
  await expect(preview).toContainText("Review coach · Library prompt");
  const downloaded = page.waitForEvent("download");
  await exportPanel.getByRole("button", { name: "Download bundle" }).click();
  const file = testInfo.outputPath("focus-bundle.json");
  await (await downloaded).saveAs(file);

  await page.getByRole("button", { name: "Import bundle" }).click();
  const form = page.getByRole("form", { name: "Import focus bundle" });
  await expect(form.getByRole("button", { name: "Import into my library" })).toBeDisabled();
  await form.getByLabel("Bundle or study plan file").setInputFiles(file);
  await expect(form).toContainText("Fixed calendar");
  await expect(form).toContainText("Milestone");
  await expect(form).toContainText("Review coach · Library prompt");
  await expect(form.getByLabel("Target date")).toHaveCount(0);
  await form.getByRole("button", { name: "Import into my library" }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Backend interview" })).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(goalId));
  await expect(page.getByText(/35 min · Milestone/)).toBeVisible();
});
