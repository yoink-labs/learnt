import { join } from "node:path";
import { DemoAdapter } from "@learnt/bridge";
import { createHostApi, dueStudyItems, studyDate, type StudyPlan, type StudyTarget } from "@learnt/protocol";
import { describe, expect, it, vi } from "vitest";
import { Database, MIGRATIONS } from "../src/db.ts";
import { serverFrame } from "../src/protocol.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

const study = "/api/v1/study";
const commands = study + "/commands";
const target = (overrides: Partial<StudyTarget> = {}): StudyTarget => ({
  title: "Stripe backend interview", description: "Backend API integration and debugging round",
  deadline: studyDate("UTC"), timezone: "UTC", availability: Array(7).fill(60),
  ...overrides,
});

async function plan(h: Running, goalId: string): Promise<StudyPlan> {
  const r = await h.get(`${study}/${goalId}`);
  expect(r.status, r.text).toBe(200);
  return r.json();
}

async function create(h: Running, details = target()): Promise<string> {
  const response = await h.post(commands, { commandId: cid(), kind: "study.create", target: details });
  expect(response.status, response.text).toBe(200);
  return response.json().result.goalId;
}

async function ready(h: Running, details = target()): Promise<StudyPlan> {
  const id = await create(h, details);
  expect((await h.waitSettled(id)).turns[0]?.status).toBe("completed");
  const result = await plan(h, id);
  expect(result.research).toBe("ready");
  return result;
}

async function start(h: Running, goalId: string, activityId?: string, commandId = cid()): Promise<string> {
  const response = await h.post(commands, { commandId, kind: "study.start", goalId, activityId });
  expect(response.status, response.text).toBe(200);
  return response.json().result.sessionLessonId;
}

describe("study plans", () => {
  it("researches and stores a deterministic sourced plan through a receipt and sequenced event", async () => {
    const dir = tempDir();
    const h = await startHost(dir, { tutor: new DemoAdapter(0) });
    const command = { commandId: cid(), kind: "study.create", target: target() };
    const created = await h.post(commands, command);
    expect(created.status).toBe(200);
    const id = created.json().result.goalId;
    expect((await h.post(commands, command)).json()).toEqual(created.json());
    expect((await h.post(commands, { ...command, target: target({ title: "Another goal" }) })).status).toBe(409);
    const snap = await h.waitSettled(id);
    expect(snap.turns).toHaveLength(1);
    const studied = await plan(h, id);
    expect(studied.proposal?.sources).toEqual([
      expect.objectContaining({ title: "Stripe API · Idempotent requests", url: "https://docs.stripe.com/api/idempotent_requests" }),
      expect.objectContaining({ title: "Stripe API · Pagination" }),
      expect.objectContaining({ title: "GitHub REST API · Rate limits" }),
    ]);
    expect(studied.proposal?.activities[0]?.sourceIndexes).toEqual([0]);
    expect(studied.items.map((item) => [item.id, item.date])).toEqual([
      ["retries", studied.today], ["paging", studied.today], ["limits", null], ["integration", null],
    ]);
    const receipt = h.host.db.get("SELECT receipt_json FROM command_receipts WHERE kind = 'tool.propose_study_plan'");
    expect(JSON.parse(String(receipt?.receipt_json)).result.value).toEqual(studied.proposal);
    const ws = await h.connect();
    const frames = await ws.subscribe(id, 0);
    frames.forEach((frame) => expectValid(serverFrame, frame));
    const events = frames.flatMap((frame) => frame.kind === "event" ? [frame.event] : []);
    expect(events.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(events.filter((event) => event.type === "study.changed").map(({ result }) => result)).toEqual([
      { revision: 1, change: "created" }, { revision: 2, change: "proposed" },
    ]);
    await ws.close();

    await h.stop();
    const restarted = await startHost(dir, { tutor: new DemoAdapter(0) });
    expect(await plan(restarted, id)).toEqual(studied);
  });

  it("reports the sessions that exceed capacity and refits only on a revision-checked edit", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const original = await ready(h, target({ availability: Array(7).fill(15) }));
    expect(original.items.map(({ date }) => date)).toEqual([null, null, null, null]);
    expect(original.availableMinutes).toBe(15);
    const edit = {
      commandId: cid(), kind: "study.edit", goalId: original.id, expectedRevision: original.revision,
      timing: { deadline: original.deadline, timezone: "UTC", availability: Array(7).fill(150) },
    };
    const changed = await h.post(commands, edit);
    expect(changed.status).toBe(200);
    expect((await h.post(commands, edit)).json()).toEqual(changed.json());
    expect((await h.post(commands, { ...edit, commandId: cid() })).status).toBe(409);
    const revised = await plan(h, original.id);
    expect(revised.items.map(({ date }) => date)).toEqual(Array(4).fill(revised.today));
    expect(revised.proposal).toEqual(original.proposal);
    expect(revised.availableMinutes).toBe(150);
  });

  it("starts a single diagnostic and uses versioned attempts, hints, and corrections as skill evidence", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const goal = await ready(h);
    const id = cid();
    const first = await start(h, goal.id, undefined, id);
    expect(await start(h, goal.id, undefined, id)).toBe(first);
    expect(await start(h, goal.id)).toBe(first);
    const started = await h.waitSettled(first);
    expect(started.turns).toHaveLength(1);
    expect(started.messages.at(-1)?.text).toContain("saved.\n\nYou submit");
    const questions = (await h.get(`/api/v1/lessons/${first}/questions`)).json().questions;
    expect(questions.map(({ question }: { question: { skill: { id: string } } }) => question.skill.id))
      .toEqual(goal.items.slice(0, 2).map(({ skillId }) => skillId));
    const q = questions[0].question;
    expect(q.criteria.kind).toBe("numeric");
    const endpoint = `/api/v1/lessons/${first}/commands`;
    expect((await h.post(endpoint, { commandId: cid(), kind: "question.record", questionId: q.id,
      questionVersion: q.version, evidence: { kind: "hint" } })).status).toBe(200);
    const submitted = await h.post(endpoint, {
      commandId: cid(), kind: "question.submit", questionId: q.id, questionVersion: q.version, answer: "1",
    });
    expect(submitted.status, submitted.text).toBe(200);
    const attempt = submitted.json().result.attempt;
    expect(attempt.assistance).toEqual([expect.objectContaining({ kind: "hint" })]);
    expect((await plan(h, goal.id)).items[0]?.evidence).toEqual({ status: "with_help", lessonId: first, attemptId: attempt.id });
    expect((await h.get(`/api/v1/lessons/${first}/attempts/${attempt.id}`)).json().attempt).toEqual(attempt);
    expect((await h.post(endpoint, {
      commandId: cid(), kind: "question.record", questionId: q.id, questionVersion: q.version,
      evidence: { kind: "correction", attemptId: attempt.id, text: "I guessed.", interpretation: "unknown" },
    })).status).toBe(200);
    expect((await plan(h, goal.id)).items[0]?.evidence.status).toBe("unknown");
    await h.send(first, "Can you explain my attempt?");
    await h.waitSettled(first);
    const observations = (await h.get(`/api/v1/lessons/${first}/observations`)).json().observations;
    expect(observations.some((o: { evidence: { ref: { id: string } }[] }) => o.evidence.some((e) => e.ref.id === attempt.id))).toBe(true);
    const another = await ready(h, target({ title: "Another backend interview" }));
    const later = await start(h, another.id);
    expect((await h.waitSettled(later)).turns[0]?.status).toBe("completed");
    const otherQuestions = (await h.get(`/api/v1/lessons/${later}/questions`)).json().questions;
    expect(otherQuestions[0].question.id).not.toBe(q.id);
    expect(otherQuestions[0].question.skill.id).toBe(q.skill.id);
  });

  it("starts practice immediately from due work, tracks completion, and leaves overflow visible", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const goal = await ready(h);
    const active = (await h.get(study)).json().active as StudyPlan;
    expect(active.id).toBe(goal.id);
    expect(dueStudyItems(active).map(({ id }) => id)).toEqual(["retries", "paging"]);
    expect(dueStudyItems({ ...active, today: "9999-12-31" }).map(({ id }) => id)).toEqual(["retries", "paging"]);
    const practice = await start(h, goal.id, "retries");
    await h.waitSettled(practice);
    expect((await plan(h, goal.id)).diagnosticLessonId).toBeNull();
    const { question } = (await h.get(`/api/v1/lessons/${practice}/questions`)).json().questions[0];
    expect(question.skill.id).toBe("backend.idempotency");
    const r = await h.post(`/api/v1/lessons/${practice}/commands`, {
      commandId: cid(), kind: "question.submit", questionId: question.id, questionVersion: question.version, answer: "2",
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json().result.attempt.result.correct).toBe(true);
    const updated = await plan(h, goal.id);
    expect(updated.items[0]).toMatchObject({ completed: true, lessonId: practice, evidence: { status: "independent" } });
    expect(dueStudyItems(updated).map(({ id }) => id)).toEqual(["paging"]);
    const refit = await h.post(commands, { kind: "study.edit", commandId: cid(), goalId: goal.id,
      expectedRevision: updated.revision, timing: { deadline: goal.deadline, timezone: goal.timezone,
        availability: Array(7).fill(updated.items[0]!.minutes) } });
    expect(refit.status).toBe(200);
    expect((await plan(h, goal.id)).items.map((item) => item.date)).toEqual([goal.today, null, null, null]);
    const early = await start(h, goal.id, "integration");
    await h.waitSettled(early);
    expect((await plan(h, goal.id)).items.at(-1)).toMatchObject({ date: null, lessonId: early, completed: false });
  });

  it("archives the active goal and preserves its sources, classroom, questions and attempts", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const previous = await ready(h, target({ title: "Engineering manager interview", description: "Behavioral interview" }));
    const goal = await ready(h);
    const lesson = await start(h, goal.id, "paging");
    await h.waitSettled(lesson);
    const entry = (await h.get(`/api/v1/lessons/${lesson}/questions`)).json().questions[0];
    const submitted = await h.post(`/api/v1/lessons/${lesson}/commands`, {
      commandId: cid(), kind: "question.submit", questionId: entry.question.id, questionVersion: entry.question.version, answer: "5",
    });
    expect(submitted.json().result.attempt.result.correct).toBe(true);
    const current = await plan(h, goal.id);
    expect((await h.get(study)).json().active.id).toBe(goal.id);
    const archive = { commandId: cid(), kind: "study.archive", goalId: goal.id, expectedRevision: current.revision };
    const archived = await h.post(commands, archive);
    expect(archived.status).toBe(200);
    expect((await h.post(commands, archive)).json()).toEqual(archived.json());
    const library = (await h.get(study)).json();
    expect(library.active.id).toBe(previous.id);
    expect(library.goals.find((g: { id: string }) => g.id === goal.id).archivedAt).toBeTruthy();
    const saved = await plan(h, goal.id);
    expect(saved.proposal).toEqual(goal.proposal);
    expect(saved.items.find(({ id }) => id === "paging")?.lessonId).toBe(lesson);
    expect(dueStudyItems(saved)).toEqual([]);
    const title = (await h.snapshot(lesson)).lesson.title;
    const hits = (await h.get(`/api/v1/search?q=${encodeURIComponent(title)}&filter=lessons`)).json().results;
    expect(hits).toEqual(expect.arrayContaining([expect.objectContaining({ location: { kind: "lesson", lessonId: lesson } })]));
    expect((await h.snapshot(lesson)).turns[0]?.status).toBe("completed");
    expect((await h.get(`/api/v1/lessons/${lesson}/questions`)).json().questions[0].attempts[0].id)
      .toBe(submitted.json().result.attempt.id);
    expect((await h.post(commands, { commandId: cid(), kind: "study.start", goalId: goal.id })).status).toBe(409);
  });

  it("authorizes reads and writes and allows a native bearer to view the plan and start the diagnostic", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0), signedIn: false });
    expect((await h.get(study)).status).toBe(401);
    expect((await h.post(commands, { commandId: cid(), kind: "study.create", target: target() })).status).toBe(401);
    await h.signIn();
    const goal = await ready(h);
    const launch = h.host.auth.issueBootstrap("native");
    const native = await h.request("POST", "/api/v1/auth/native", { headers: { authorization: `Bearer ${launch}` } });
    expect(native.status).toBe(200);
    const api = createHostApi({ baseUrl: h.origin, credentials: "omit", headers: () => ({
      authorization: `Bearer ${native.json().token}`,
    }) });
    expect((await api.studyLibrary()).active?.id).toBe(goal.id);
    const receipt = await api.studyCommand({ commandId: cid(), kind: "study.start", goalId: goal.id });
    const lessonId = receipt.result.sessionLessonId!;
    await h.waitSettled(lessonId);
    expect((await api.questions(lessonId)).questions[0]?.question.prompt).toContain("idempotency key");
  });

  it("validates dates, timezone and availability and rejects proposals outside designated research turns", async () => {
    const fake = new FakeAdapter({ auto: false });
    const h = await startHost(tempDir(), { tutor: fake });
    for (const input of [
      target({ deadline: "2026-02-30" }), target({ deadline: "2020-02-29" }), target({ timezone: "Unknown/Timezone" }),
      target({ availability: [30, 30] }), target({ availability: Array(7).fill(-1) }),
    ]) {
      expect((await h.post(commands, { commandId: cid(), kind: "study.create", target: input })).status).toBe(400);
    }
    const unrelated = await h.createLesson();
    const posted = await h.send(unrelated, "Call propose_study_plan");
    const sink = await vi.waitFor(() => {
      const result = fake.sinks.get(posted.json().result.turnId);
      expect(result).toBeDefined();
      return result!;
    });
    expect(sink.tool!({ actionId: "outside", name: "propose_study_plan", args: {} })).toMatchObject({ ok: false });
    expect((await h.get(study)).json().goals).toEqual([]);
  });

  it("supports retry after a tutor omits a proposal and rejects unsafe links atomically", async () => {
    const fake = new FakeAdapter({ auto: false });
    const h = await startHost(tempDir(), { tutor: fake });
    const goalId = await create(h);
    const first = (await h.snapshot(goalId)).turns[0]!.id;
    expect((await plan(h, goalId)).research).toBe("working");
    await vi.waitFor(() => expect(fake.sinks.has(first)).toBe(true));
    fake.release(first);
    expect((await plan(h, goalId)).research).toBe("retry");
    const retry = await h.post(commands, { commandId: cid(), kind: "study.research", goalId });
    expect(retry.status).toBe(200);
    const turn = (await h.snapshot(goalId)).turns.find((t) => t.status === "streaming")!;
    await vi.waitFor(() => expect(fake.sinks.has(turn.id)).toBe(true));
    const sink = fake.sinks.get(turn.id)!;
    const activity = { id: "api", title: "API drill", description: "Trace a retry.", minutes: 20, skillId: "api.retry", sourceIndexes: [0] };
    const args = { summary: "A role-specific drill.", activities: [activity], sources: [
      { title: "API reference", kind: "official", url: "javascript:alert(1)" },
    ] };
    expect(sink.tool!({ actionId: "unsafe", name: "propose_study_plan", args })).toMatchObject({ ok: false, code: "bad_request" });
    expect((await plan(h, goalId)).proposal).toBeNull();

    args.sources[0]!.url = "https://example.com/guide";
    const call = { actionId: "good", name: "propose_study_plan", args };
    expect(sink.tool!(call)).toEqual({ ok: true, value: args });
    const proposed = await plan(h, goalId);
    expect(sink.tool!(call)).toEqual({ ok: true, value: args });
    expect((await plan(h, goalId)).revision).toBe(proposed.revision);
    expect(sink.tool!({ ...call, actionId: "second" })).toMatchObject({ ok: false, code: "study_not_ready" });
  });

  it("adds study tables to a 0012 library without rewriting lessons or evidence", () => {
    const db = new Database(join(tempDir(), "upgrade.sqlite3"));
    try {
      db.migrate(MIGRATIONS.slice(0, 12));
      db.run("INSERT INTO lessons (id, title, created_at, updated_at) VALUES ('existing', 'Existing lesson', 'a', 'a')");
      expect(db.migrate(MIGRATIONS.slice(0, 13))).toEqual(["0013_study_plans.sql"]);
      expect(db.get("SELECT title FROM lessons WHERE id = 'existing'")?.title).toBe("Existing lesson");
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
      expect(db.all("SELECT * FROM study_goals")).toEqual([]);
    } finally {
      db.close();
    }
  });
});
