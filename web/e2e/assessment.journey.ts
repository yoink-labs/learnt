import { expect } from "@playwright/test";
import { studyDate, type AssessmentDraft, type AssessmentRun, type StudyPlan } from "@learnt/protocol";
import { test } from "./fixtures.ts";

test("Study Plan opens the cited assessment submission and its help after reload", async ({ page, host }, testInfo) => {
  await page.goto(host.signIn);
  const api = `${host.origin}/api/v1`;
  async function post(path: string, body: Record<string, unknown>) {
    const response = await page.request.post(api + path, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...body },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const { result: { goalId } } = await post("/study/commands", {
    kind: "study.create",
    target: {
      title: "Backend interview", description: "Practice safe API retries.",
      deadline: studyDate("UTC", new Date(Date.now() + 7 * 86_400_000)), timezone: "UTC", availability: Array(7).fill(90),
    },
  });
  await host.finishResearch(1, "succeed");

  const firstAnswer = "Reuse the original request identifier";
  const revisedAnswer = "Generate a fresh request identifier";
  const clarification = "Should I include network timeouts?";
  const hint = "Think about what identifies the logical payment.";
  const questionnaire: AssessmentDraft = {
    title: "API reliability interview", objective: "Practice designing safe retries for a payments API.", format: "pair", goalId,
    items: [{
      kind: "single", prompt: "Choose a retry policy for a payment request. Consider only network timeouts.",
      skill: { id: "backend.idempotency", label: "Safe retries" },
      options: [firstAnswer, revisedAnswer], key: [0], hint,
    }],
  };
  const saved = await post("/assessments/commands", { kind: "save", questionnaire });
  const { id: runId } = await post("/assessments/commands", { kind: "start", id: saved.id, version: saved.version });
  const round = `#/assessments/runs/${runId}`;
  await page.goto(host.origin + "/" + round);
  const answer = (name: string) => page.getByRole("radio", { name, exact: true });
  const submit = page.getByRole("button", { name: "Submit answer" });
  await page.getByText("Ask the interviewer", { exact: true }).click();
  await page.getByRole("textbox", { name: "Question about the requirements" }).fill(clarification);
  await page.getByRole("button", { name: "Ask interviewer" }).click();
  await expect(page.getByText("The question specifies: Consider only network timeouts.", { exact: true })).toBeVisible();
  await answer(firstAnswer).check();
  await submit.click();
  await page.getByRole("button", { name: "Revise answer" }).click();
  await page.getByText(/^Ask the interviewer/).click();
  await page.getByRole("button", { name: "Show hint" }).click();
  await expect(page.getByText(hint, { exact: true })).toBeVisible();
  await answer(revisedAnswer).check();
  await submit.click();
  await page.getByRole("button", { name: "Finish and debrief" }).click();
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();

  const response = await page.request.get(api + `/assessments/runs/${runId}`);
  expect(response.ok()).toBe(true);
  const run: AssessmentRun = await response.json();
  const [first, revised] = run.responses[0]!.attempts;
  expect(revised?.revisionOf).toBe(first?.id);
  const cited = `${round}?attempt=${first!.id}`;
  const later = `${round}?attempt=${revised!.id}`;

  await page.getByRole("link", { name: "Open study plan" }).click();
  const tested = page.locator(".study-skill").filter({ hasText: "Safe retries and idempotency" });
  const untested = page.locator(".study-skill").filter({ hasText: "Cursor pagination" });
  const link = tested.getByRole("link", { name: "View assessment submission" });
  const laterLink = tested.getByRole("link", { name: "View later submission" });
  await expect(tested).toContainText("Solved on your own");
  await expect(tested).toContainText("Help used on later work");
  await expect(tested.getByText(/\bHint\b/)).toBeVisible();
  await expect(untested).toContainText("Not tested yet");
  await expect(untested.getByRole("link")).toHaveCount(0);
  await expect(link).toHaveAttribute("href", cited);
  await expect(laterLink).toHaveAttribute("href", later);
  const proof = process.env.LEARNT_E2E_PROOF === "1";
  if (proof) {
    const evidencePanel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Per-skill evidence" }) });
    await evidencePanel.screenshot({ path: testInfo.outputPath("readiness-and-later-help.png"), animations: "disabled" });
  }
  if (proof) await page.waitForTimeout(1100);
  await link.click();
  await expect(page).toHaveURL(host.origin + "/" + cited);

  const submission = page.getByRole("group", { name: "Submission 1", exact: true });
  async function expectCitedSubmission() {
    await expect(submission).toBeFocused();
    await expect(submission).toBeInViewport();
    await expect(submission).toContainText(firstAnswer);
    await expect(submission).toContainText("Help at submission");
    await expect(submission).toContainText(clarification);
    await expect(submission).not.toContainText(hint);
  }
  await expectCitedSubmission();
  if (proof) await page.waitForTimeout(1800);
  await page.reload();
  await expectCitedSubmission();
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("cited-submission.png") });
    await page.waitForTimeout(1800);
  }

  await page.goBack();
  await laterLink.click();
  await expect(page).toHaveURL(host.origin + "/" + later);
  const revision = page.getByRole("group", { name: "Submission 2 · Revision", exact: true });
  await expect(revision).toBeFocused();
  await expect(revision).toContainText(revisedAnswer);
  await expect(revision).toContainText(hint);
  await page.goBack();
  await link.click();
  await expectCitedSubmission();
});

test("a debrief outcome cites one open submission in Study Plan after a host restart", async ({ page, host }) => {
  await page.goto(host.signIn);
  const api = `${host.origin}/api/v1`;
  async function post(path: string, body: Record<string, unknown>) {
    const response = await page.request.post(api + path, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...body },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const { result: { goalId } } = await post("/study/commands", {
    kind: "study.create",
    target: {
      title: "Backend interview", description: "Practice safe retries and pagination.",
      deadline: studyDate("UTC", new Date(Date.now() + 7 * 86_400_000)), timezone: "UTC", availability: Array(7).fill(90),
    },
  });
  await host.finishResearch(1, "succeed");
  const questionnaire: AssessmentDraft = {
    title: "Backend interview practice", objective: "Explain how requests stay safe when clients retry.", format: "independent", goalId,
    items: [{
      kind: "text", prompt: "How do you retry a payment after losing the response?",
      skill: { id: "backend.idempotency", label: "Safe retries" },
      publicCriteria: "Explain how the server recognizes a repeated request.",
      rubric: "Look for a stable idempotency key and a stored result.",
    }, {
      kind: "code", prompt: "Sketch a loop that retrieves every page.",
      skill: { id: "backend.pagination", label: "Cursor pagination" },
      rubric: "Look for a new cursor on each request and a termination condition.",
    }],
  };
  await post("/assessments/commands", { kind: "save", questionnaire });
  await page.goto(`${host.origin}/#/assessments`);
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await page.getByRole("button", { name: "Start round" }).click();
  const firstAnswer = "Retry with a new key after a timeout.";
  const revisedAnswer = "Reuse the original key so the server can return the stored result.";
  const feedback = "Reusing the original key avoids a second payment after a lost response.";
  const answer = page.getByLabel("Your answer");
  const submit = page.getByRole("button", { name: "Submit answer" });
  await answer.fill(firstAnswer);
  await submit.click();
  await page.getByRole("button", { name: "Revise answer" }).click();
  await answer.fill(revisedAnswer);
  await submit.click();
  await page.getByRole("button", { name: "Next question" }).click();
  await page.getByRole("button", { name: /Skip/ }).click();
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();

  const round = new URL(page.url()).hash;
  const runId = round.split("/").at(-1)!;
  async function readRun(): Promise<AssessmentRun> {
    const result = await page.request.get(`${api}/assessments/runs/${runId}`);
    expect(result.ok()).toBe(true);
    return result.json();
  }
  async function readPlan(): Promise<StudyPlan> {
    const result = await page.request.get(`${api}/study/${goalId}`);
    expect(result.ok()).toBe(true);
    return result.json();
  }
  const before = await readRun();
  const planBefore = await readPlan();
  expect(before.skills.map(({ status }) => status)).toEqual(["unknown", "unknown"]);
  expect(planBefore.items.find(({ skillId }) => skillId === "backend.idempotency")?.evidence.status).toBe("unknown");
  const [first, revised] = before.responses[0]!.attempts;
  expect(revised?.revisionOf).toBe(first?.id);
  const response = page.locator("#response-0");
  await response.getByText("Notes and vocabulary", { exact: true }).click();
  await response.getByLabel("Entry type").selectOption("feedback");
  await response.getByLabel("Link to").selectOption({ label: "Submission 2" });
  await response.getByLabel("Review outcome").selectOption("independent");
  await response.getByLabel("Feedback", { exact: true }).fill(feedback);
  await response.getByRole("button", { name: "Save feedback" }).click();
  await expect(response.locator(`[id="${revised!.id}"]`)).toContainText(feedback);
  await expect(response.locator(`[id="${first!.id}"]`)).not.toContainText(feedback);
  await expect(response.getByRole("link", { name: "Go to submission" })).toHaveAttribute("href", `${round}?attempt=${revised!.id}`);

  await host.restart();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
  const after = await readRun();
  expect(after.responses[0]!.attempts).toEqual(before.responses[0]!.attempts);
  expect(after.responses[0]!.notes).toMatchObject([{ attemptId: revised!.id, note: { kind: "feedback", outcome: "independent", text: feedback } }]);
  expect(after.responses[1]).toEqual(before.responses[1]);
  expect(after.skills).toMatchObject([
    { status: "independent", attemptId: revised!.id, index: 0 },
    { status: "unknown", attemptId: null, index: 1 },
  ]);
  const planAfter = await readPlan();
  expect(planAfter.items.find(({ skillId }) => skillId === "backend.idempotency")?.evidence).toMatchObject({
    status: "independent", attemptId: revised!.id, assessment: { runId, index: 0 },
  });
  const otherEvidence = (plan: StudyPlan) => plan.items.filter(({ skillId }) => skillId !== "backend.idempotency").map(({ evidence }) => evidence);
  expect(otherEvidence(planAfter)).toEqual(otherEvidence(planBefore));
  await page.getByRole("link", { name: "Open study plan" }).click();
  const link = page.getByRole("link", { name: "View assessment submission" });
  await expect(link).toHaveAttribute("href", `${round}?attempt=${revised!.id}`);
  await link.click();
  const cited = page.getByRole("group", { name: "Submission 2 · Revision", exact: true });
  await expect(cited).toBeFocused();
  await expect(cited).toContainText(revisedAnswer);
  await expect(cited).toContainText(feedback);
  await expect(cited).toContainText("Solved on your own");
});

test("asks the interviewer for clarification and keeps the exchange in the debrief", async ({ page, host }) => {
  await page.goto(host.signIn);
  const commands = `${host.origin}/api/v1/assessments/commands`;
  const send = async (body: Record<string, unknown>) => {
    const response = await page.request.post(commands, {
      headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...body },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const saved = await send({ kind: "save", questionnaire: {
    title: "API reliability interview", objective: "Review how clients handle network failures.", format: "independent", goalId: null,
    items: [{
      kind: "single", prompt: "Choose the safest retry policy for a request. Consider only network timeouts.",
      skill: { id: "retries", label: "Safe retries" }, options: ["Reuse the request identifier", "Generate a new identifier"],
      key: [0], hint: "Consider duplicate requests.",
    }],
  } });
  const run = await send({ kind: "start", id: saved.id, version: saved.version });
  await page.goto(`${host.origin}/#/assessments/runs/${run.id}`);
  await page.getByText("Ask the interviewer", { exact: true }).click();
  const question = "Should I include network timeouts?";
  const reply = "The question specifies: Consider only network timeouts.";
  await page.getByRole("textbox", { name: "Question about the requirements" }).fill(question);
  await page.getByRole("button", { name: "Ask interviewer" }).click();
  await expect(page.getByText(reply, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Show hint" })).toHaveCount(0);
  await page.getByRole("radio", { name: "Reuse the request identifier" }).check();
  await page.getByRole("button", { name: "Submit answer" }).click();
  await expect(page.getByText("Answer recorded. Feedback is held for the debrief.")).toBeVisible();
  await page.getByRole("button", { name: "Finish and debrief" }).click();
  await expect(page.getByRole("button", { name: /Solved on your own/ })).toBeVisible();
  await expect(page.getByText(reply, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(question, { exact: true })).toBeVisible();
  await expect(page.getByText(reply, { exact: true })).toBeVisible();
});

for (const format of ["pair", "independent"] as const) {
  test(`previews and enforces item help in the ${format} round`, async ({ page, host }, testInfo) => {
    await page.goto(host.signIn);
    const api = `${host.origin}/api/v1`;
    function post(path: string, body: Record<string, unknown>) {
      return page.request.post(api + path, {
        headers: { Origin: host.origin }, data: { commandId: crypto.randomUUID(), ...body },
      });
    }
    const goal = await post("/study/commands", {
      kind: "study.create",
      target: {
        title: "Backend interview", description: "Practice safe API retries.",
        deadline: studyDate("UTC", new Date(Date.now() + 7 * 86_400_000)), timezone: "UTC", availability: Array(7).fill(90),
      },
    });
    expect(goal.ok(), await goal.text()).toBe(true);
    const { result: { goalId } } = await goal.json();
    await host.finishResearch(1, "succeed");

    const prompt = "Choose a retry policy for a payment request.";
    const openPrompt = "Describe when the client should stop retrying.";
    const hint = "Think about what identifies the logical payment.";
    const solution = "The original idempotency key ties retries to the same payment.";
    const rubric = "Explain a bounded retry budget and which failures are retryable.";
    const correctOption = "Reuse the original request identifier";
    const title = format === "pair" ? "Pair API interview" : "Independent API interview";
    const questionnaire: AssessmentDraft = {
      title, objective: "Practice designing safe retries for a payments API.", format, goalId,
      items: [
        {
          kind: "single", prompt, skill: { id: "backend.idempotency", label: "Safe retries" },
          options: [correctOption, "Generate a fresh request identifier"], key: [0], hint, solution,
        },
        { kind: "text", prompt: openPrompt, skill: { id: "retry-budget", label: "Retry budgets" }, rubric },
      ],
    };
    const saved = await post("/assessments/commands", { kind: "save", questionnaire });
    expect(saved.ok(), await saved.text()).toBe(true);
    const library = await page.request.get(api + "/assessments");
    expect(library.ok()).toBe(true);
    const publicLibrary = await library.json();
    const [version] = publicLibrary.questionnaires;
    expect(version.items).toMatchObject([{ hintCount: 1, canReveal: true }, { hintCount: 0, canReveal: false }]);
    const privateFields = /"(?:key|criteria|hints|solution)"/;
    const libraryText = JSON.stringify(publicLibrary);
    expect(libraryText).not.toMatch(privateFields);
    for (const content of [hint, solution, rubric]) expect(libraryText).not.toContain(content);

    await page.goto(`${host.origin}/#/assessments`);
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const preview = page.locator(".assessment-preview--start");
    const timing = format === "pair" ? "during the question or in the debrief" : "in the debrief";
    const helped = preview.getByRole("listitem").filter({ hasText: prompt });
    const unhelped = preview.getByRole("listitem").filter({ hasText: openPrompt });
    await expect(helped.getByText(`1 hint ${timing}`)).toBeVisible();
    await expect(helped.getByText(`Solution reveal ${timing}`)).toBeVisible();
    await expect(unhelped.getByText("No hints", { exact: true })).toBeVisible();
    await expect(unhelped.getByText("No solution to reveal")).toBeVisible();
    for (const content of [hint, solution, rubric]) await expect(preview).not.toContainText(content);
    const proof = process.env.LEARNT_E2E_PROOF === "1";
    if (proof) {
      await page.screenshot({ path: testInfo.outputPath("help-preview.png") });
      await page.waitForTimeout(1700);
    }

    await preview.getByRole("button", { name: "Start round" }).click();
    await expect(page).toHaveURL(/#\/assessments\/runs\/[^/]+$/);
    const id = page.url().split("/").at(-1)!;
    async function snapshot(): Promise<AssessmentRun> {
      const response = await page.request.get(`${api}/assessments/runs/${id}`);
      expect(response.ok()).toBe(true);
      return response.json();
    }
    async function rejectHelp(index: number, kind: "hint" | "reveal", message: string) {
      const { revision } = await snapshot();
      const response = await post("/assessments/commands", { kind: "act", id, expectedRevision: revision, action: { kind, index } });
      expect(response.status()).toBe(409);
      expect(await response.text()).toContain(message);
      expect((await snapshot()).revision).toBe(revision);
    }
    const active = await snapshot();
    expect(active.questionnaire).toEqual(version);
    const activeText = JSON.stringify(active);
    expect(activeText).not.toMatch(privateFields);
    for (const content of [hint, solution, rubric]) expect(activeText).not.toContain(content);

    await page.getByText("Ask the interviewer", { exact: true }).click();
    const showHint = page.getByRole("button", { name: "Show hint" });
    const reveal = page.getByRole("button", { name: "Reveal solution" });
    if (format === "pair") {
      await showHint.click();
      await expect(page.getByText(hint, { exact: true })).toBeVisible();
      await reveal.click();
      await expect(page.getByText(solution, { exact: true })).toBeVisible();
      await rejectHelp(0, "hint", "There are no more hints");
    } else {
      await expect(showHint).toHaveCount(0);
      await expect(reveal).toHaveCount(0);
      await rejectHelp(0, "hint", "held until the debrief");
      await rejectHelp(0, "reveal", "held until the debrief");
    }
    if (proof) await page.waitForTimeout(1200);
    await page.getByRole("radio", { name: correctOption }).check();
    await page.getByRole("button", { name: "Submit answer" }).click();
    if (format === "independent") {
      await expect(page.getByText("Answer recorded. Feedback is held for the debrief.")).toBeVisible();
      const submitted = await snapshot();
      expect(submitted.responses[0]?.attempts[0]?.grade).toBeUndefined();
      expect(JSON.stringify(submitted)).not.toContain(solution);
      expect(JSON.stringify(submitted)).not.toContain(hint);
    }
    await page.getByRole("button", { name: "Next question" }).click();
    await expect(page.getByText(openPrompt, { exact: true })).toBeVisible();
    await page.getByText("Ask the interviewer", { exact: true }).click();
    await expect(showHint).toHaveCount(0);
    await expect(reveal).toHaveCount(0);
    if (format === "pair") {
      await rejectHelp(1, "hint", "There are no more hints");
      await rejectHelp(1, "reveal", "There is no authored solution");
    }
    await page.getByRole("button", { name: "Skip question" }).click();
    await expect(page.getByRole("heading", { name: "Debrief" })).toBeVisible();
    const beforeReview = await snapshot();
    expect(beforeReview.skills[0]?.status).toBe(format === "pair" ? "with_help" : "independent");
    expect(beforeReview.readiness?.judgment).toBe(format === "pair" ? "Needs more practice" : "On track");
    expect(beforeReview.readiness?.missing).toContain("Cursor pagination");
    expect(beforeReview.readiness?.missing).not.toContain("Safe retries and idempotency");
    expect(beforeReview.responses[0]?.attempts[0]?.support).toEqual(format === "pair"
      ? [{ kind: "hint", text: hint }, { kind: "reveal", text: solution }] : []);

    if (format === "independent") {
      const beforeText = JSON.stringify(beforeReview);
      expect(beforeText).not.toContain(hint);
      expect(beforeText).not.toContain(solution);
      await showHint.click();
      await expect(page.getByText(hint, { exact: true })).toBeVisible();
      await reveal.click();
      await expect(page.getByText(solution, { exact: true })).toBeVisible();
      const reviewed = await snapshot();
      expect(reviewed.responses[0]?.support).toEqual([{ kind: "hint", text: hint }, { kind: "reveal", text: solution }]);
      expect(reviewed.responses[0]?.attempts).toEqual(beforeReview.responses[0]?.attempts);
      expect(reviewed.skills).toEqual(beforeReview.skills);
      expect(reviewed.readiness).toEqual(beforeReview.readiness);
      expect(JSON.stringify(reviewed.questionnaire)).not.toMatch(privateFields);
      expect(JSON.stringify(reviewed.questionnaire)).not.toContain(solution);
      await expect(page.getByRole("button", { name: /Solved on your own/ })).toBeVisible();
      if (proof) await page.waitForTimeout(1800);
      await page.reload();
      await expect(page.getByText(solution, { exact: true })).toBeVisible();
      expect((await snapshot()).responses[0]?.attempts).toEqual(beforeReview.responses[0]?.attempts);
    }
    await expect(showHint).toHaveCount(0);
    await expect(reveal).toHaveCount(0);
    await rejectHelp(1, "hint", "There are no more hints");
    await rejectHelp(1, "reveal", "There is no authored solution");

    const attemptId = beforeReview.responses[0]!.attempts[0]!.id;
    await page.getByRole("link", { name: "Open study plan" }).click();
    await page.getByRole("link", { name: "View assessment submission" }).click();
    await expect(page).toHaveURL(`${host.origin}/#/assessments/runs/${id}?attempt=${attemptId}`);
    await expect(page.locator(`[id="${attemptId}"]`)).toBeInViewport();
  });
}

test("previews public evaluation criteria and freezes them in the running version", async ({ context, host }, testInfo) => {
  const author = await context.newPage();
  const url = `${host.origin}/#/assessments`;
  const api = `${host.origin}/api/v1/assessments`;
  const title = "Reliable API requests";
  const prompt = "How should a client decide when to stop retrying?";
  const criteria = "Explain your stopping rule and how it protects the user.";
  const updatedCriteria = "Compare two stopping rules and justify your choice.";
  const rubric = "Award credit for a deadline, capped backoff, and transient error classification.";
  const hint = "Think about the user's time budget.";
  const solution = "Stop at the first permanent error or when the deadline expires.";
  const proof = process.env.LEARNT_E2E_PROOF === "1";

  async function writeQuestion(publicCriteria: string) {
    await author.getByRole("button", { name: "Write a question" }).click();
    await author.getByLabel("Answer format").selectOption("text");
    await author.getByLabel("Skill", { exact: true }).fill("Retry budgets");
    await author.getByLabel("Prompt", { exact: true }).fill(prompt);
    await author.getByLabel("Public evaluation criteria (optional)").fill(publicCriteria);
    await author.getByLabel("Private rubric").fill(rubric);
    await author.getByLabel("Hint (optional)").fill(hint);
    await author.getByLabel("Solution (optional)").fill(solution);
    await author.getByRole("button", { name: "Add question" }).click();
  }

  function expectPublicPayload(payload: unknown) {
    const json = JSON.stringify(payload);
    expect(json).not.toMatch(/"(?:rubric|criteria|key|hints|solution)"/);
    for (const text of [rubric, hint, solution]) expect(json).not.toContain(text);
  }

  await author.goto(host.signIn);
  await author.goto(url);
  await author.getByRole("button", { name: "New questionnaire" }).click();
  await author.getByLabel("Title", { exact: true }).fill(title);
  await author.getByLabel("Objective", { exact: true }).fill("Explain trade-offs in API retry policies.");
  await writeQuestion(criteria);
  await author.getByRole("button", { name: "Write a question" }).click();
  await author.getByLabel("Skill", { exact: true }).fill("Safe retries");
  await author.getByLabel("Prompt", { exact: true }).fill("Which failures should a client retry?");
  await author.getByLabel("Choices, one per line").fill("Temporary failures\nAll failures");
  await author.getByRole("radio", { name: "Temporary failures" }).check();
  await author.getByRole("button", { name: "Add question" }).click();
  await author.getByRole("button", { name: "Save questionnaire" }).click();
  await expect(author.getByText(/Version 1 · 2 questions/)).toBeVisible();

  const page = await context.newPage();
  await page.goto(url);
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  const preview = page.locator(".assessment-preview--start");
  await expect(preview.getByText(criteria)).toBeVisible();
  for (const text of [rubric, hint, solution]) await expect(preview).not.toContainText(text);
  const library = await page.request.get(api);
  expect(library.ok()).toBe(true);
  const published = await library.json();
  const [version] = published.questionnaires;
  expect(version.items[0].publicCriteria).toBe(criteria);
  expectPublicPayload(published);
  if (proof) {
    await page.screenshot({ path: testInfo.outputPath("public-criteria-preview.png") });
    await page.waitForTimeout(1800);
  }

  await preview.getByRole("button", { name: "Start round" }).click();
  await expect(page).toHaveURL(/#\/assessments\/runs\/[^/]+$/);
  const runId = page.url().split("/").at(-1)!;
  await expect(page.getByText(criteria)).toBeVisible();

  await author.getByRole("button", { name: "New version" }).click();
  await author.getByRole("button", { name: "Remove question 1" }).click();
  await writeQuestion(updatedCriteria);
  await author.getByRole("button", { name: "Move question 2 earlier" }).click();
  await author.getByRole("button", { name: "Save questionnaire" }).click();
  await expect(author.getByText(/Version 2 · 2 questions/)).toBeVisible();

  await page.getByRole("link", { name: "← Assessments" }).click();
  await page.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(preview.getByText(updatedCriteria)).toBeVisible();
  if (proof) await page.waitForTimeout(1800);
  await page.getByRole("link", { name: "Open round", exact: true }).click();
  await expect(page.getByText("Independent round · Version 1")).toBeVisible();
  await expect(page.getByText(criteria)).toBeVisible();
  await expect(page.getByText(updatedCriteria)).toHaveCount(0);
  await page.getByLabel("Your answer").fill("Set a deadline and stop when the retry budget runs out.");
  await page.getByRole("button", { name: "Submit answer" }).click();
  await expect(page.getByText("Answer recorded. Feedback is held for the debrief.")).toBeVisible();
  const active = await page.request.get(`${api}/runs/${runId}`);
  expect(active.ok()).toBe(true);
  const run: AssessmentRun = await active.json();
  expect(run.state).toBe("active");
  expect(run.questionnaire).toEqual(version);
  expect(run.responses[0]?.attempts).toHaveLength(1);
  expectPublicPayload(run);

  if (proof) {
    await page.waitForTimeout(1800);
    const video = page.video();
    await page.close();
    await video?.saveAs(testInfo.outputPath("public-criteria-flow.webm"));
  }
});
