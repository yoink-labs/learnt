import { expect, type Locator } from "@playwright/test";
import type { AssessmentDraft, AssessmentResult, AssessmentRun } from "@learnt/protocol";
import { test } from "./fixtures.ts";

const proof = process.env.LEARNT_E2E_PROOF === "1";
test.use({ deviceScaleFactor: proof ? 2 : 1 });

test("copies exact LaTeX from the assessment prompt during the round and debrief", async ({ page, context, host }, testInfo) => {
  await page.goto(host.signIn);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: host.origin });
  const api = `${host.origin}/api/v1/assessments`;
  async function send<T extends AssessmentResult>(command: Record<string, unknown>): Promise<T> {
    const response = await page.request.post(`${api}/commands`, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...command },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }

  const inline = String.raw`\frac{1}{4}`;
  const block = `\n${String.raw`\frac{1}{4} +  \frac{1}{2}`}\n`;
  const prompt = `Start with $${inline}$ and explain how to add one half.\n\n$$${block}$$`;
  const questionnaire: AssessmentDraft = {
    title: "Adding fractions", objective: "Explain how to add fractions with different denominators.", format: "independent", goalId: null,
    items: [{ kind: "text", prompt, skill: { id: "fractions", label: "Adding fractions" }, rubric: "Use a common denominator." }],
  };
  const saved = await send<Extract<AssessmentResult, { kind: "save" }>>({ kind: "save", questionnaire });
  const { id: runId, revision } = await send<Extract<AssessmentResult, { kind: "run" }>>({ kind: "start", id: saved.id, version: saved.version });
  const draft = "Rewrite one half as two quarters, then add to get three quarters.";
  await send({ kind: "act", id: runId, expectedRevision: revision, action: { kind: "draft", answer: draft } });
  async function readRun(): Promise<AssessmentRun> {
    const response = await page.request.get(`${api}/runs/${runId}`);
    expect(response.ok()).toBe(true);
    return response.json();
  }

  const round = await context.newPage();
  await round.goto(`${host.origin}/#/assessments/runs/${runId}`);
  const answer = round.getByRole("textbox", { name: "Your answer", exact: true });
  await expect(answer).toHaveValue(draft);

  async function copyPrompt(panel: Locator, screenshot: string) {
    const before = await readRun();
    expect(before.questionnaire.items[0]?.prompt).toBe(prompt);
    const inlineEquation = panel.locator(".equation:not(.equation--block)");
    const blockEquation = panel.locator(".equation--block");
    await expect(inlineEquation.locator("math")).toBeVisible();
    await expect(blockEquation.locator("mfrac").first()).toBeVisible();
    if (proof) await panel.screenshot({ path: testInfo.outputPath(screenshot), animations: "disabled" });
    for (const [equation, latex] of [[inlineEquation, inline], [blockEquation, block]] as const) {
      await equation.getByRole("button", { name: "Copy LaTeX", exact: true }).click();
      await expect(equation.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
      await expect.poll(() => round.evaluate(() => navigator.clipboard.readText())).toBe(latex);
      const after = await readRun();
      expect(after.revision).toBe(before.revision);
      expect(after.responses).toEqual(before.responses);
      if (proof) await round.waitForTimeout(550);
    }
    return before;
  }

  const activeRun = await copyPrompt(round.locator(".assessment-round"), "active-prompt.png");
  expect(activeRun.responses[0]).toMatchObject({ draft, attempts: [] });
  await expect(answer).toHaveValue(draft);
  await round.getByRole("button", { name: "Submit answer", exact: true }).click();
  await round.getByRole("button", { name: "Finish and debrief", exact: true }).click();
  await expect(round.getByRole("heading", { name: "Debrief", exact: true })).toBeVisible();

  const finishedRun = await copyPrompt(round.locator("#response-0"), "debrief-prompt.png");
  expect(finishedRun.state).toBe("finished");
  expect(finishedRun.responses[0]).toMatchObject({ draft: null, attempts: [{ answer: draft }] });
  if (proof) {
    await round.waitForTimeout(700);
    const video = round.video()!;
    await round.close();
    await video.saveAs(testInfo.outputPath("assessment-copy-latex.webm"));
  }
});
