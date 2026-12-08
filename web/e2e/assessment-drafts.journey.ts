import { expect } from "@playwright/test";
import type { AssessmentDraft, AssessmentRun } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("another Web client resumes assessment drafts and a late save cannot undo submission", async ({ page: writer, browser, host }, testInfo) => {
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  const viewport = writer.viewportSize()!;
  const otherClient = await browser.newContext({
    viewport,
    ...(proof ? { recordVideo: { dir: testInfo.outputPath("video"), size: viewport } } : {}),
  });
  try {
    const reader = await otherClient.newPage();
    await writer.goto(host.signIn);
    const restarted = await host.restart();
    await reader.goto(restarted.signIn);
    const api = `${host.origin}/api/v1/assessments`;
    const commands = `${api}/commands`;
    async function post(body: Record<string, unknown>) {
      const result = await writer.request.post(commands, {
        headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...body },
      });
      expect(result.ok(), await result.text()).toBe(true);
      return result.json();
    }

    const text = "Reuse the original key and return the stored result.";
    const choice = "Only temporary failures";
    const otherChoice = "All failures";
    const questionnaire: AssessmentDraft = {
      title: "Reliable API retries", objective: "Decide how a client should handle retryable errors.", format: "independent", goalId: null,
      items: [{
        kind: "text", prompt: "How do you prevent a duplicate payment after a timeout?",
        skill: { id: "retry.keys", label: "Idempotency" }, rubric: "Look for a stable key and a stored result.",
      }, {
        kind: "single", prompt: "Which failures should the client retry?",
        skill: { id: "retry.errors", label: "Failure handling" }, options: [choice, otherChoice], key: [0],
      }],
    };
    const saved = await post({ kind: "save", questionnaire });
    const { id } = await post({ kind: "start", id: saved.id, version: saved.version });
    async function readRun(): Promise<AssessmentRun> {
      const result = await reader.request.get(`${api}/runs/${id}`);
      expect(result.ok()).toBe(true);
      return result.json();
    }
    const goToLibrary = (page: typeof writer) => page.getByRole("link", { name: "← Assessments" }).click();
    const openRound = (page: typeof writer) => page.getByRole("link", { name: "Open round", exact: true }).click();

    await writer.goto(`${host.origin}/#/assessments/runs/${id}`);
    const releaseFirstDraft = Promise.withResolvers<void>();
    await writer.route(commands, async (route) => {
      await releaseFirstDraft.promise;
      await route.continue();
    }, { times: 1 });
    const field = writer.getByRole("textbox", { name: "Your answer" });
    const firstDraft = writer.waitForRequest(commands, { timeout: 5000 });
    await field.fill("Reuse the original key.");
    try {
      expect((await firstDraft).postDataJSON()).toMatchObject({ action: { kind: "draft", answer: "Reuse the original key." } });
      await field.fill(text);
    } finally {
      releaseFirstDraft.resolve();
    }
    await expect.poll(async () => (await readRun()).responses[0]).toMatchObject({ draft: text, state: "pending", attempts: [] });
    await goToLibrary(writer);

    await reader.goto(`${host.origin}/#/assessments`);
    await openRound(reader);
    await expect(reader.getByRole("textbox", { name: "Your answer" })).toHaveValue(text);
    if (proof) {
      await reader.screenshot({ path: testInfo.outputPath("resumed-text-draft.png") });
      await reader.waitForTimeout(1100);
    }
    await reader.getByRole("button", { name: "Submit answer" }).click();
    await reader.getByRole("button", { name: "Next question" }).click();
    await goToLibrary(reader);

    await openRound(writer);
    await writer.getByRole("radio", { name: choice }).check();
    await expect.poll(async () => (await readRun()).responses[1]).toMatchObject({ draft: [0], state: "pending", attempts: [] });
    await goToLibrary(writer);
    await openRound(reader);
    await expect(reader.getByRole("radio", { name: choice })).toBeChecked();
    if (proof) {
      await reader.screenshot({ path: testInfo.outputPath("resumed-choice-draft.png") });
      await reader.waitForTimeout(1100);
    }

    await openRound(writer);
    await expect(writer.getByRole("radio", { name: choice })).toBeChecked();
    const releaseDelayedDraft = Promise.withResolvers<void>();
    await writer.route(commands, async (route) => {
      await releaseDelayedDraft.promise;
      await route.continue();
    }, { times: 1 });
    const delayedDraft = writer.waitForRequest(commands, { timeout: 5000 });
    const delayedResponse = writer.waitForResponse(commands);
    await writer.getByRole("radio", { name: otherChoice }).check();
    let submitted: AssessmentRun;
    try {
      expect((await delayedDraft).postDataJSON()).toMatchObject({ action: { kind: "draft", answer: [1] } });
      await reader.getByRole("button", { name: "Submit answer" }).click();
      await expect(reader.getByText("Answer recorded. Feedback is held for the debrief.")).toBeVisible();
      submitted = await readRun();
      expect(submitted.responses[1]).toMatchObject({ state: "submitted", draft: null, attempts: [{ answer: [0] }] });
    } finally {
      releaseDelayedDraft.resolve();
    }
    expect((await delayedResponse).status()).toBe(409);
    expect(await readRun()).toEqual(submitted);
    await expect(writer.getByText("Answer recorded. Feedback is held for the debrief.")).toBeVisible();
    if (proof) await reader.waitForTimeout(1100);
  } finally {
    await otherClient.close();
  }
});
