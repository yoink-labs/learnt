import { DemoAdapter, gpsIds } from "@learnt/bridge";
import { commonIntersections, ringCircle, studyDate, type AssessmentAction, type AssessmentDraft,
  type AssessmentRun, type StudyPlan } from "@learnt/protocol";
import { describe, expect, it } from "vitest";
import { Database, MIGRATIONS } from "../src/db.ts";
import { cid, rawRequest, startHost, tempDir, type Running } from "./harness.ts";

const root = "/api/v1/assessments";

const draft: AssessmentDraft = {
  title: "Interview practice", objective: "Explain retries and safe request design.", format: "independent", goalId: null,
  items: [
    { kind: "single", prompt: "Choose the safe retry.", skill: { id: "retries", label: "Retries" },
      options: ["Reuse the same key", "Create a fresh key"], key: [0], hint: "PRIVATE HINT", solution: "PRIVATE SOLUTION" },
    { kind: "code", prompt: "Sketch a retry loop.", skill: { id: "implementation", label: "Implementation" },
      rubric: "PRIVATE EVALUATION CRITERIA" },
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
  it("freezes questionnaire versions and retains drafts across clients and host restarts", async () => {
    const dir = tempDir();
    const host = await startHost(dir);
    const { id, version } = await accepted(host, { kind: "save", questionnaire: draft });
    const started = await accepted(host, { kind: "start", id, version });
    const edit = { kind: "save", id, expectedVersion: version, questionnaire: {
      ...draft, title: "Updated interview practice", items: [{ kind: "keep", index: 1 }],
    } };
    expect(await accepted(host, edit)).toMatchObject({ version: 2 });
    expect((await command(host, edit)).status).toBe(409);
    expect((await host.get(root)).json().questionnaires[0]).toMatchObject({ version: 2, items: [{ kind: "code" }] });
    const saved = await act(host, started.id, started.revision, { kind: "draft", answer: [1] });
    await act(host, started.id, saved.revision, { kind: "pause" });
    await host.stop();

    const restarted = await startHost(dir);
    const paused = await run(restarted, started.id);
    expect(paused).toMatchObject({ state: "paused", version: 1, title: draft.title, remaining: 2, index: 0 });
    expect(paused.responses[0]?.draft).toEqual([1]);
    expect(paused.questionnaire.items).toHaveLength(2);
    await act(restarted, paused.id, paused.revision, { kind: "resume" });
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
    await act(host, id, annotated.revision, { kind: "note", index: 0, attemptId: firstAttempt.id, note: review });
    expect((await run(host, id)).responses[0]?.notes.at(-1)).toMatchObject({ attemptId: firstAttempt.id, note: review });
  });

  it("distinguishes collaboration, hints and prior feedback from clarification in a pair round", async () => {
    const host = await startHost(tempDir());
    const started = await start(host, { ...draft, format: "pair", items: draft.items.slice(0, 1) });
    const id = started.id;
    const collab = await act(host, id, 1, { kind: "collaboration", text: "My partner pointed out the duplicate operation." });
    const hint = await act(host, id, collab.revision, { kind: "hint", index: 0 });
    const wrong = await act(host, id, hint.revision, { kind: "submit", answer: [1] });
    const result = await run(host, id);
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
    expect((await host.get(root)).json().questionnaires).toHaveLength(1);
    expect(JSON.stringify((await host.get(root)).json())).not.toContain("PRIVATE");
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
