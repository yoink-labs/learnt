import { DemoAdapter, gpsIds, type TutorPrompt, type TurnSink } from "@learnt/bridge";
import { commonIntersections, ringCircle, studyDate, type AssessmentAction, type AssessmentDraft,
  type AssessmentRun, type StudyPlan } from "@learnt/protocol";
import { describe, expect, it } from "vitest";
import { Database, MIGRATIONS } from "../src/db.ts";
import { cid, rawRequest, startHost, tempDir, type Running } from "./harness.ts";
import { FakeAdapter } from "./fakes.ts";

const root = "/api/v1/assessments";

const draft: AssessmentDraft = {
  title: "Interview practice", objective: "Explain retries and safe request design.", format: "independent", goalId: null,
  items: [
    { kind: "single", prompt: "Choose the safe retry.", skill: { id: "retries", label: "Retries" },
      options: ["Reuse the same key", "Create a fresh key"], key: [0], hint: "PRIVATE HINT", solution: "PRIVATE SOLUTION" },
    { kind: "code", prompt: "Sketch a retry loop.", skill: { id: "implementation", label: "Implementation" },
      publicCriteria: "Explain how the loop terminates.", rubric: "PRIVATE EVALUATION CRITERIA" },
  ],
};

function command(host: Running, body: Record<string, unknown>, commandId = cid()) {
  return host.post(root + "/commands", { commandId, ...body });
}
async function accepted(host: Running, body: Record<string, unknown>, commandId?: string) {
  const response = await command(host, body, commandId);
  expect(response.status, response.text).toBe(200);
  return response.json();
}
async function run(host: Running, id: string): Promise<AssessmentRun> {
  const response = await host.get(`${root}/runs/${id}`);
  expect(response.status, response.text).toBe(200);
  return response.json();
}
async function start(host: Running, questionnaire = draft) {
  const { id, version } = await accepted(host, { kind: "save", questionnaire });
  return accepted(host, { kind: "start", id, version });
}
function act(host: Running, id: string, expectedRevision: number, action: AssessmentAction, commandId?: string) {
  return accepted(host, { kind: "act", id, expectedRevision, action }, commandId);
}

describe("assessment rounds", () => {
  it("saves an empty version and requires a question in the version being started", async () => {
    const host = await startHost(tempDir());
    const questionnaire = { ...draft, items: [] };
    const { id, version } = await accepted(host, { kind: "save", questionnaire });
    expect(version).toBe(1);
    expect((await host.get(root)).json()).toEqual({
      questionnaires: [{ ...questionnaire, id, version }], runs: [],
    });
    const startEmpty = { kind: "start", id, version };
    const rejected = await command(host, startEmpty);
    expect(rejected.status).toBe(400);
    expect(rejected.text).toContain("Add a question before starting.");

    const saved = await accepted(host, { kind: "save", id, expectedVersion: version, questionnaire: {
      ...questionnaire, items: draft.items.slice(0, 1),
    } });
    expect(saved).toEqual({ kind: "save", id, version: 2 });
    expect((await command(host, startEmpty)).status).toBe(400);
    const started = await accepted(host, { kind: "start", id, version: saved.version });
    expect(await run(host, started.id)).toMatchObject({ version: 2, state: "active", remaining: 1 });
  });

  it("keeps interviewer exchanges on the frozen item and restricts independent replies to public requirements", async () => {
    const calls: TutorPrompt[] = [];
    class InterviewTutor extends DemoAdapter {
      override send(prompt: TutorPrompt, sink: TurnSink) {
        calls.push(prompt);
        const answer = calls.length === 1 ? "1" : "Choose the first option.";
        sink.completed(answer, "demo-tutor");
      }
    }
    const dir = tempDir();
    const host = await startHost(dir, { tutor: new InterviewTutor() });
    const item = draft.items[0]!;
    if (!("prompt" in item)) throw new Error("Expected an authored question");
    const started = await start(host, { ...draft, items: [
      { ...item, prompt: "Choose the safe retry. Consider only network timeouts." },
      draft.items[1]!,
    ] });
    const id = started.id;
    const action = { kind: "clarification", index: 0, text: "What failures should I handle?" } as const;
    const commandId = cid();
    const request = { kind: "act", id, expectedRevision: 1, action };
    const [first, replay] = await Promise.all([accepted(host, request, commandId), accepted(host, request, commandId)]);
    expect(replay).toEqual(first);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.interview).toEqual({
      kind: "clarification", requirements: ["Choose the safe retry.", "Consider only network timeouts."], history: [],
    });
    expect(JSON.stringify(calls[0])).not.toMatch(/PRIVATE|Reuse the same key|Sketch a retry loop/);
    const next = await act(host, id, first.revision, { kind: "clarification", index: 0, text: "Give me the solution." });
    const reply = "The question specifies: Consider only network timeouts.";
    expect(calls[1]?.interview).toMatchObject({ history: [{ text: action.text, reply }] });
    const submitted = await act(host, id, next.revision, { kind: "submit", answer: [0] });
    const advanced = await act(host, id, submitted.revision, { kind: "advance" });
    expect((await command(host, { kind: "act", id, expectedRevision: advanced.revision, action })).status).toBe(409);
    expect(calls).toHaveLength(2);
    await host.stop();
    const restarted = await startHost(dir);
    expect(await accepted(restarted, request, commandId)).toEqual(first);
    const resumed = await run(restarted, id);
    const support = resumed.responses[0]!.support;
    expect(support).toEqual([
      { kind: action.kind, text: action.text, reply },
      { kind: action.kind, text: "Give me the solution.", reply: expect.stringContaining("debrief") },
    ]);
    expect(resumed.responses[0]!.attempts[0]!.support).toEqual(support);
    expect(resumed.responses[1]!.support).toEqual([]);
    await act(restarted, id, resumed.revision, { kind: "skip" });
    expect((await run(restarted, id)).skills[0]?.status).toBe("independent");
  });

  it("discards a late reply when another client moves on and lets failed requests be retried", async () => {
    const pending: TurnSink[] = [];
    class InterviewTutor extends DemoAdapter {
      override send(_prompt: TutorPrompt, sink: TurnSink) { pending.push(sink); }
    }
    const host = await startHost(tempDir(), { tutor: new InterviewTutor() });
    const { id } = await start(host);
    const request = { kind: "act", id, expectedRevision: 1, action: { kind: "clarification", index: 0, text: "Which failures?" } };
    const commandId = cid();
    const failed = command(host, request, commandId);
    await expect.poll(() => pending.length).toBe(1);
    pending[0]!.error({ code: "network", message: "Offline", recoverable: true });
    expect((await failed).status).toBe(503);
    expect((await run(host, id)).revision).toBe(1);
    const retry = command(host, request, commandId);
    await expect.poll(() => pending.length).toBe(2);
    await act(host, id, 1, { kind: "skip" });
    pending[1]!.completed("0", "demo-tutor");
    expect((await retry).status).toBe(409);
    expect((await run(host, id)).responses.map(({ support }) => support)).toEqual([[], []]);
  });

  it("freezes questionnaire versions and retains drafts across clients and host restarts", async () => {
    const dir = tempDir();
    const host = await startHost(dir);
    const { id, version } = await accepted(host, { kind: "save", questionnaire: { ...draft, format: "pair" } });
    const started = await accepted(host, { kind: "start", id, version });
    const edit = { kind: "save", id, expectedVersion: version, questionnaire: {
      ...draft, title: "Updated interview practice", items: [{ kind: "keep", index: 1 }],
    } };
    expect(await accepted(host, edit)).toMatchObject({ version: 2 });
    expect((await command(host, edit)).status).toBe(409);
    expect((await host.get(root)).json().questionnaires[0]).toMatchObject({ version: 2, format: "independent", items: [{ kind: "code" }] });
    const saved = await act(host, started.id, started.revision, { kind: "draft", answer: [1] });
    await act(host, started.id, saved.revision, { kind: "pause" });
    await host.stop();

    const restarted = await startHost(dir);
    const paused = await run(restarted, started.id);
    expect(paused).toMatchObject({ state: "paused", version: 1, title: draft.title, remaining: 2, index: 0 });
    expect(paused.responses[0]?.draft).toEqual([1]);
    expect(paused.questionnaire.format).toBe("pair");
    expect(paused.questionnaire.items).toHaveLength(2);
    const resumed = await act(restarted, paused.id, paused.revision, { kind: "resume" });
    await act(restarted, paused.id, resumed.revision, { kind: "hint", index: 0 });
    expect((await run(restarted, paused.id)).state).toBe("active");
  });

  it("defers grades and private material, rejects stale submissions, and anchors notes to the exact revision", async () => {
    const host = await startHost(tempDir());
    const started = await start(host);
    const id = started.id;
    expect((await rawRequest(host.port, "GET", `${root}/runs/${id}`, { host: `127.0.0.1:${host.port}` })).status).toBe(401);
    expect(JSON.stringify((await host.get(root)).json())).not.toMatch(/PRIVATE|"key"|"criteria"/);
    const active = await run(host, id);
    for (const kind of ["hint", "reveal", "collaboration"]) {
      const action = kind === "collaboration" ? { kind, text: "shared solution" } : { kind, index: 0 };
      expect((await command(host, { kind: "act", id, expectedRevision: active.revision, action })).status).toBe(409);
    }
    const clarification = await act(host, id, active.revision, { kind: "clarification", text: "What does the same operation mean?" });
    const request = { kind: "act", id, expectedRevision: clarification.revision, action: { kind: "submit", answer: [1] } };
    const commandId = cid();
    const otherDevice = await host.get(`${root}/runs/${id}`);
    expect(otherDevice.json().revision).toBe(clarification.revision);
    const first = await accepted(host, request, commandId);
    expect(await accepted(host, request, commandId)).toEqual(first);
    expect((await command(host, request)).status).toBe(409);
    expect((await command(host, { ...request, action: { kind: "submit", answer: [0] } }, commandId)).status).toBe(409);
    const committed = await run(host, id);
    const firstAttempt = committed.responses[0]!.attempts[0]!;
    expect(committed.responses[0]?.attempts).toHaveLength(1);
    expect(firstAttempt.grade).toBeUndefined();
    expect(JSON.stringify(committed)).not.toMatch(/PRIVATE|"key"|"criteria"/);

    const reopened = await act(host, id, committed.revision, { kind: "revise" });
    const revised = await act(host, id, reopened.revision, { kind: "submit", answer: [0] });
    const next = await act(host, id, revised.revision, { kind: "advance" });
    const skipped = await act(host, id, next.revision, { kind: "skip" });
    const done = await run(host, id);
    expect(done).toMatchObject({ state: "finished", completed: 1, skipped: 1, remaining: 0 });
    expect(done.responses[0]?.attempts).toMatchObject([
      { id: firstAttempt.id, answer: [1], revisionOf: null, grade: { correct: false } },
      { answer: [0], revisionOf: firstAttempt.id, grade: { correct: true }, support: [{ kind: "clarification" }] },
    ]);
    expect(done.skills.map(({ status }) => status)).toEqual(["independent", "unknown"]);
    expect(done.responses[1]?.rubric).toBe("PRIVATE EVALUATION CRITERIA");
    expect(JSON.stringify(done)).not.toContain("PRIVATE SOLUTION");
    const solution = await act(host, id, skipped.revision, { kind: "reveal", index: 0 });
    const note = { kind: "vocabulary", term: "Idempotent", text: "Repeating has the same intended effect.", example: "Retry the same payment key." } as const;
    expect((await command(host, { kind: "act", id, expectedRevision: solution.revision, action: { kind: "note", index: 1, attemptId: firstAttempt.id, note } })).status).toBe(404);
    await act(host, id, solution.revision, { kind: "note", index: 0, attemptId: firstAttempt.id, note });
    const annotated = await run(host, id);
    expect(annotated.responses[0]?.notes).toMatchObject([{ attemptId: firstAttempt.id, note }]);
    expect(annotated.responses[0]?.support.at(-1)).toEqual({ kind: "reveal", text: "PRIVATE SOLUTION" });
    expect(annotated.responses[0]?.attempts[0]).toEqual(done.responses[0]?.attempts[0]);
    const review = { kind: "feedback", text: "Explain why each retry needs the same key." } as const;
    expect((await command(host, { kind: "act", id, expectedRevision: annotated.revision,
      action: { kind: "note", index: 0, attemptId: firstAttempt.id, note: { ...review, outcome: "difficulty" } },
    })).status).toBe(400);
    await act(host, id, annotated.revision, { kind: "note", index: 0, attemptId: firstAttempt.id, note: review });
    expect((await run(host, id)).responses[0]?.notes.at(-1)).toMatchObject({ attemptId: firstAttempt.id, note: review });
  });

  it("records explicit debrief outcomes against one open submission and keeps the latest outcome", async () => {
    const host = await startHost(tempDir());
    const { id } = await start(host, { ...draft, items: draft.items.slice(1) });
    const first = await act(host, id, 1, { kind: "submit", answer: "retry forever" });
    const { id: firstId } = (await run(host, id)).responses[0]!.attempts[0]!;
    const review = { kind: "note", index: 0, attemptId: firstId,
      note: { kind: "feedback", text: "We discussed adding a stopping rule.", outcome: "with_help" },
    } as const;
    function rejected(action: unknown, expectedRevision: number) {
      return command(host, { kind: "act", id, expectedRevision, action });
    }
    expect((await rejected(review, first.revision)).status).toBe(409);
    const revise = await act(host, id, first.revision, { kind: "revise" });
    const second = await act(host, id, revise.revision, { kind: "submit", answer: "retry until the deadline" });
    const finish = await act(host, id, second.revision, { kind: "finish" });
    expect((await rejected({ ...review, attemptId: null }, finish.revision)).status).toBe(409);
    expect((await rejected({ ...review, attemptId: "missing_submission" }, finish.revision)).status).toBe(404);
    expect((await rejected({ ...review, note: { ...review.note, outcome: "unknown" } }, finish.revision)).status).toBe(400);
    const before = await run(host, id);
    expect(before.skills[0]).toMatchObject({ status: "unknown", attemptId: null });

    const scored = await act(host, id, finish.revision, review);
    expect((await run(host, id)).skills[0]).toMatchObject({ status: "with_help", attemptId: firstId });
    const updated = await act(host, id, scored.revision, { ...review,
      note: { kind: "feedback", text: "The submitted answer still needs a stopping rule.", outcome: "difficulty" },
    });
    await act(host, id, updated.revision, { ...review, note: { kind: "feedback", text: "Add a test for the deadline." } });
    const after = await run(host, id);
    expect(after.skills[0]).toMatchObject({ status: "difficulty", attemptId: firstId });
    expect(after.responses[0]!.attempts).toEqual(before.responses[0]!.attempts);
    expect(after.responses[0]!.notes.map(({ attemptId }) => attemptId)).toEqual([firstId, firstId, firstId]);
  });

  it("distinguishes collaboration, hints and prior feedback from clarification in a pair round", async () => {
    const host = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const started = await start(host, { ...draft, format: "pair", items: draft.items.slice(0, 1) });
    const id = started.id;
    const collab = await act(host, id, 1, { kind: "collaboration", index: 0, text: "Can we test my approach?" });
    const hint = await act(host, id, collab.revision, { kind: "hint", index: 0 });
    const wrong = await act(host, id, hint.revision, { kind: "submit", answer: [1] });
    const result = await run(host, id);
    expect(result.responses[0]?.support[0]).toMatchObject({
      kind: "collaboration", text: "Can we test my approach?", reply: expect.stringContaining("Choose the safe retry."),
    });
    expect(result.responses[0]?.attempts[0]?.grade?.correct).toBe(false);
    const again = await act(host, id, wrong.revision, { kind: "revise" });
    const correct = await act(host, id, again.revision, { kind: "submit", answer: [0] });
    await act(host, id, correct.revision, { kind: "advance" });
    const done = await run(host, id);
    expect(done.skills[0]?.status).toBe("with_help");
    expect(done.responses[0]?.attempts.map(({ support }) => support.map(({ kind }) => kind))).toEqual([
      ["collaboration", "hint"], ["collaboration", "hint", "feedback"],
    ]);
  });

  it("freezes a mixed questionnaire and returns the authored rubric only after the round", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor });
    const lessonId = await host.createLesson("Request handling");
    const { turnId } = (await host.send(lessonId, "Explain safe retries.")).json().result;
    await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);
    const sink = tutor.sinks.get(turnId)!;
    const skill = { id: "Safe retries", label: "Safe retries" };
    const questionId = "timeout";
    const savedPrompt = "When should a request time out?";
    const savedQuestion = sink.question!({ questionId, prompt: savedPrompt, skill: { id: "timeouts", label: "Timeouts" },
      criteria: { kind: "open_text", rubric: "Explain what bounds the wait." } });
    expect(savedQuestion, JSON.stringify(savedQuestion)).toMatchObject({ ok: true });
    const card = await host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), kind: "card.save", questionId });
    expect(card.status, card.text).toBe(200);
    sink.completed("Use a timeout appropriate to the operation.", "fake");
    await host.waitSettled(lessonId);

    const prompt = "How would you prevent a duplicate charge after a timeout?";
    const publicCriteria = "Explain how the retry preserves the original operation.";
    const rubric = "Full credit requires reuse of the original idempotency key.";
    const cardId = card.json().result.card.id;
    const { id, version } = await accepted(host, { kind: "save", questionnaire: {
      title: "Payment retries", objective: "Explain safe retry behavior.", format: "independent", goalId: null,
      items: [{ kind: "text", prompt, skill, publicCriteria, rubric }, { kind: "bank", cardId }],
    } });
    const library = await host.get(root);
    const preview = library.json().questionnaires[0];
    expect(preview).toMatchObject({ id, version, items: [
      { kind: "text", prompt, skill, publicCriteria }, { prompt: savedPrompt, source: { cardId } },
    ] });
    expect(library.text).not.toContain(rubric);
    const started = await accepted(host, { kind: "start", id, version });
    const active = await run(host, started.id);
    expect(active).toMatchObject({ state: "active", index: 0, questionnaire: preview });
    expect(JSON.stringify(active)).not.toContain(rubric);
    await act(host, started.id, active.revision, { kind: "finish" });
    const finished = await run(host, started.id);
    expect(finished).toMatchObject({ state: "finished", questionnaire: preview });
    expect(finished.responses[0]?.rubric).toBe(rubric);
    expect(finished.responses[1]?.rubric).toBe("Explain what bounds the wait.");
    expect((await host.get(root)).text).not.toContain(rubric);
  });

  it("holds the exact source glossary until debrief or deliberate pair reveal", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor });
    const lessonId = await host.createLesson("Fractions");
    const { turnId } = (await host.send(lessonId, "Explain a denominator.")).json().result;
    await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);
    const sink = tutor.sinks.get(turnId)!;
    const term = { term: "Denominator", definition: "A denominator counts the equal parts in a whole.",
      example: "In one third, the denominator is three." };
    expect(sink.tool!({ name: "save_glossary_term", actionId: "denominator", args: term }).ok).toBe(true);
    const questionId = "fraction-denominator";
    expect(sink.question!({
      questionId, prompt: "What is the denominator of two fifths?", criteria: { kind: "numeric", value: 5, tolerance: 0 },
      skill: { id: "denominators", label: "Denominators" }, hints: ["Look at the number of equal parts."], solution: "Five.",
    }).ok).toBe(true);
    const card = await host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), kind: "card.save", questionId });
    expect(card.status, card.text).toBe(200);
    const items = [{ kind: "bank", cardId: card.json().result.card.id }] satisfies AssessmentDraft["items"];
    // Older questionnaires may have frozen the question before its source reply landed.
    const independent = await start(host, { ...draft, items });
    expect((await run(host, independent.id)).questionnaire.items[0]?.source?.messageId).toBeNull();
    sink.completed(`${term.definition} ${term.example}`, "fake");
    const source = (await host.waitSettled(lessonId)).messages.at(-1)!;
    const expected = { lessonId, messageId: source.id, terms: [term] };

    expect((await run(host, independent.id)).responses[0]?.glossary).toBeUndefined();
    tutor.auto = true;
    tutor.opts.reply = term.definition;
    const clarified = await act(host, independent.id, independent.revision, { kind: "clarification", text: "Define denominator." });
    const afterClarification = (await run(host, independent.id)).responses[0]!;
    expect(afterClarification.glossary).toBeUndefined();
    expect(afterClarification.support[0]?.reply).toContain("in the debrief");
    expect(JSON.stringify(afterClarification)).not.toContain(term.definition);
    const submitted = await act(host, independent.id, clarified.revision, { kind: "submit", answer: "5" });
    expect((await run(host, independent.id)).responses[0]?.glossary).toBeUndefined();
    await act(host, independent.id, submitted.revision, { kind: "advance" });
    expect((await run(host, independent.id)).responses[0]?.glossary).toEqual(expected);

    const pair = await start(host, { ...draft, format: "pair", items });
    const hint = await act(host, pair.id, pair.revision, { kind: "hint", index: 0 });
    expect((await run(host, pair.id)).responses[0]?.glossary).toBeUndefined();
    const revealed = await act(host, pair.id, hint.revision, { kind: "reveal", index: 0 });
    expect((await run(host, pair.id)).responses[0]?.glossary).toEqual(expected);
    await act(host, pair.id, revealed.revision, { kind: "submit", answer: "5" });
    expect((await run(host, pair.id)).responses[0]?.attempts[0]?.support.map(({ kind }) => kind)).toEqual(["hint", "reveal"]);
  });

  it("grades points against the saved diagram even after the live rings move", async () => {
    const host = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const lessonId = await host.createLesson("How GPS finds you");
    await host.send(lessonId, "How does GPS find my position?");
    const snapshot = await host.waitSettled(lessonId);
    const ids = gpsIds(lessonId);
    const rings = [ids.ring("a"), ids.ring("b")].map((id) => snapshot.objects.find((object) => object.id === id)!);
    const path = `/api/v1/lessons/${lessonId}/commands`;
    const card = await host.post(path, { commandId: cid(), kind: "card.save", questionId: ids.step("ab") });
    expect(card.status, card.text).toBe(200);
    const started = await start(host, { ...draft, items: [{ kind: "bank", cardId: card.json().result.card.id }] });
    const ring = rings[0]!;
    const moved = await host.post(path, { commandId: cid(), kind: "object.update", objectId: ring.id,
      expectedRevision: ring.revision, patch: { x: ring.x + 80 } });
    expect(moved.status, moved.text).toBe(200);
    const original = await run(host, started.id);
    expect(original.questionnaire.items[0]?.diagram?.objects.find(({ id }) => id === ring.id)?.x).toBe(ring.x);
    const submitted = await act(host, started.id, original.revision, { kind: "submit", answer: commonIntersections(rings.map(ringCircle)) });
    await act(host, started.id, submitted.revision, { kind: "advance" });
    const done = await run(host, started.id);
    expect(done.responses[0]?.attempts[0]?.grade?.correct).toBe(true);
    expect(done.questionnaire.items[0]?.source).toMatchObject({ lessonId, questionVersion: 1 });
  });

  it("uses finished assessment evidence for linked goals and leaves unsampled target skills visible", async () => {
    const host = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const created = await host.post("/api/v1/study/commands", { kind: "study.create", commandId: cid(), target: {
      title: "Stripe backend interview", description: "Backend API integration and debugging round",
      deadline: studyDate("UTC"), timezone: "UTC", availability: Array(7).fill(180),
    } });
    expect(created.status, created.text).toBe(200);
    const goalId = created.json().result.goalId;
    await host.waitSettled(goalId);
    const plan = async (): Promise<StudyPlan> => (await host.get(`/api/v1/study/${goalId}`)).json();
    const skillId = (await plan()).items[0]!.skillId;
    const secondSkillId = (await plan()).items[1]!.skillId;
    const question = draft.items[0]!;
    if (!("skill" in question)) throw new Error("Expected an authored question");
    const started = await start(host, { ...draft, goalId, items: [{ ...question, skill: { ...question.skill, id: skillId } }] });
    const submitted = await act(host, started.id, 1, { kind: "submit", answer: [0] });
    expect((await plan()).items[0]?.evidence.status).toBe("unknown");
    expect((await plan()).reviews).toEqual([]);
    await act(host, started.id, submitted.revision, { kind: "advance" });
    const done = await run(host, started.id);
    expect(done.readiness).toMatchObject({ judgment: "On track", missing: (await plan()).items.slice(1).map(({ title }) => title) });
    const studied = await plan();
    expect(studied.items[0]?.evidence).toMatchObject({ status: "independent", assessment: { runId: started.id, index: 0 } });
    expect(studied.reviews).toEqual([expect.objectContaining({ activityId: studied.items[0]?.id, status: "upcoming" })]);

    const second = await start(host, { ...draft, goalId, items: [{ ...question, skill: { ...question.skill, id: secondSkillId } }] });
    const wrong = await act(host, second.id, 1, { kind: "submit", answer: [1] });
    await act(host, second.id, wrong.revision, { kind: "advance" });
    const beforeDelete = await run(host, second.id);
    expect(beforeDelete.readiness).toMatchObject({ judgment: "Needs more practice" });

    const settings = (await host.get("/api/v1/settings")).json();
    const deleted = await host.post("/api/v1/settings/commands", {
      commandId: cid(), expectedSequence: settings.sequence, kind: "learning.goal_delete", id: goalId,
      revision: (await plan()).revision,
    });
    expect(deleted.status, deleted.text).toBe(200);
    expect(await run(host, second.id)).toEqual(beforeDelete);
    expect((await command(host, { kind: "save", questionnaire: { ...draft, goalId } })).status).toBe(404);
  });

  it("allows the tutor to save a questionnaire with a redelivery-safe receipt", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    host.fake.auto = false;
    const turn = await host.send(lesson, "Make a questionnaire");
    const turnId = turn.json().result.turnId;
    await expect.poll(() => host.fake.held.has(turnId)).toBe(true);
    const tool = host.fake.sinks.get(turnId)?.tool;
    expect(tool).toBeDefined();
    const call = { name: "save_questionnaire", actionId: "assessment", args: { ...draft } };
    const saved = tool!(call);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    expect(tool!(call)).toEqual(saved);
    const library = (await host.get(root)).json();
    expect(library.questionnaires).toHaveLength(1);
    expect(library.questionnaires[0].items[1].publicCriteria).toBe("Explain how the loop terminates.");
    expect(JSON.stringify(library)).not.toContain("PRIVATE");
  });

  it("applies reserved 0025 first and still applies lower migrations once they are present", () => {
    const db = new Database(":memory:");
    try {
      const beforePairing = MIGRATIONS.filter(([name]) => name !== "0024_devices.sql" && name < "0026_");
      expect(db.migrate(beforePairing)).toContain("0025_assessments.sql");
      expect(db.migrate()).toContain("0024_devices.sql");
      expect(db.migrate()).toEqual([]);
    } finally {
      db.close();
    }
  });
});
