/** S11: learner evidence — drafts, clarification, thought, hint, reveal, submitted answer, revision, skip and correction stay distinct. */
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { TutorToolCall } from "@learnt/bridge";
import { FakeAdapter } from "./fakes.ts";
import {
  commonIntersections,
  markBox,
  ringCircle,
  type Attempt,
  type CanvasObject,
  type Evidence,
  type LessonEvent,
  type LessonQuestions,
  type LessonSkills,
  type Point,
  type QuestionState,
} from "@learnt/protocol";
import { GPS_FIXTURE, gpsIds } from "@learnt/bridge";
import { Database, MIGRATIONS } from "../src/db.ts";
import { commandReceipt, evidence as evidenceCheck, lessonEvent, lessonQuestions, lessonSkills } from "../src/protocol.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

process.env.LEARNT_DEMO_DELAY_MS = "0";

const cmd = (host: Running, lessonId: string, body: Record<string, unknown>) =>
  host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), ...body });

async function ok(host: Running, lessonId: string, body: Record<string, unknown>) {
  const r = await cmd(host, lessonId, body);
  expect(r.status, r.text).toBe(200);
  expectValid(commandReceipt, r.json());
  return r.json();
}

async function questions(host: Running, lessonId: string): Promise<LessonQuestions> {
  const r = await host.get(`/api/v1/lessons/${lessonId}/questions`);
  expect(r.status, r.text).toBe(200);
  expectValid(lessonQuestions, r.json());
  return r.json();
}

async function skills(host: Running, lessonId: string): Promise<Record<string, LessonSkills["skills"][number]>> {
  const r = await host.get(`/api/v1/lessons/${lessonId}/skills`);
  expect(r.status, r.text).toBe(200);
  expectValid(lessonSkills, r.json());
  return Object.fromEntries((r.json() as LessonSkills).skills.map((s) => [s.skill.id, s]));
}

const record = async (host: Running, lessonId: string, questionId: string, evidence: Record<string, unknown>): Promise<Evidence> => {
  const e = (await ok(host, lessonId, { kind: "question.record", questionId, evidence })).result.evidence;
  expectValid(evidenceCheck, e);
  return e;
};

async function mark(host: Running, lessonId: string, p: Point): Promise<CanvasObject> {
  return (await ok(host, lessonId, { kind: "object.create", object: { kind: "mark", ...markBox(p), text: "" }, gestureId: `g_${cid()}` })).result.object;
}

const submit = async (host: Running, lessonId: string, q: QuestionState, markIds: string[]): Promise<Attempt> =>
  (await ok(host, lessonId, { kind: "question.submit", questionId: q.question.id, questionVersion: q.question.version, markIds })).result.attempt;

async function gpsLesson(dir = tempDir()) {
  const host = await startHost(dir, { tutor: null, adapter: "demo" });
  const lesson = await host.createLesson("GPS");
  await host.send(lesson, "How does GPS find my position?");
  await host.waitSettled(lesson);
  const ids = gpsIds(lesson);
  const byId = async (id: string) => (await questions(host, lesson)).questions.find((q) => q.question.id === id)!;
  const objects = (await host.snapshot(lesson)).objects;
  const ring = (k: string) => objects.find((o) => o.id === ids.ring(k))!;
  // Where A and B cross: the receiver and a decoy that isn't on ring C.
  const crossings = commonIntersections([ring("a"), ring("b")].map(ringCircle));
  const R = GPS_FIXTURE.receiver;
  const receiver = crossings.find((p) => Math.hypot(p.x - R.x, p.y - R.y) < 1)!;
  const decoy = crossings.find((p) => p !== receiver)!;
  return { host, lesson, dir, ids, byId, receiver, decoy };
}

async function lessonEvents(host: Running, lessonId: string, after: number): Promise<LessonEvent[]> {
  const ws = await host.connect();
  const frames = await ws.subscribe(lessonId, after);
  await ws.close();
  return frames.flatMap((f) => (f.kind === "event" ? [f.event] : []));
}

describe("pilot acceptance: solve part independently, use a hint on a later step (GPS fixture)", () => {
  it("records each action distinctly, keeps the first answer, and leaves the skipped skill unknown — across a restart", async () => {
    const { host, lesson, dir, ids, byId, receiver, decoy } = await gpsLesson();
    // Before anything is tried, every skill is unknown.
    expect(Object.values(await skills(host, lesson)).map((s) => s.status)).toEqual(["unknown", "unknown", "unknown"]);

    // Step 1 — independently: mark both crossings of A and B.
    const m1 = await mark(host, lesson, receiver);
    const m2 = await mark(host, lesson, decoy);
    const step1 = await submit(host, lesson, await byId(ids.step("ab")), [m1.id, m2.id]);
    expect(step1).toMatchObject({ number: 1, revisionOf: null, assistance: [], result: { status: "correct" } });

    // Step 2 — the learner asks for a hint in chat. The tutor records it (before saying it) against the active step.
    const before = (await host.snapshot(lesson)).latestSequence;
    await host.send(lesson, "Can I have a hint for the next step?");
    const snap = await host.waitSettled(lesson);
    const hintTurn = snap.turns.at(-1)!;
    const receiverQ = await byId(ids.question);
    const hint = receiverQ.evidence.find((e) => e.kind === "hint")!;
    expect(hint).toMatchObject({
      kind: "hint",
      level: 1,
      text: GPS_FIXTURE.steps[1].hints[0],
      author: "tutor",
      turnId: hintTurn.id,
      messageId: hintTurn.learnerMessageId,
      questionId: ids.question,
    });
    const reply = snap.messages.at(-1)!;
    expect(reply.author).toBe("tutor");
    expect(reply.text).toContain(GPS_FIXTURE.steps[1].hints[0]);
    // Recorded before it was shown: the evidence event precedes the turn's committed reply.
    const events = await lessonEvents(host, lesson, before);
    const types = events.map((e) => e.type);
    expect(types.indexOf("evidence.recorded")).toBeGreaterThan(-1);
    expect(types.indexOf("evidence.recorded")).toBeLessThan(types.indexOf("turn.completed"));
    for (const e of events) expectValid(lessonEvent, e);

    // First answer on step 2 keeps both marks: partly right. It saw the hint.
    const first = await submit(host, lesson, receiverQ, [m1.id, m2.id]);
    expect(first).toMatchObject({ number: 1, revisionOf: null, result: { status: "partial" } });
    expect(first.assistance).toEqual([{ kind: "hint", evidenceId: hint.id, level: 1 }]);

    // Revise: remove the decoy and check again. A new attempt linked to the first; the first is unchanged.
    await ok(host, lesson, { kind: "object.delete", objectId: m2.id, expectedRevision: 1 });
    const revised = await submit(host, lesson, await byId(ids.question), [m1.id]);
    expect(revised).toMatchObject({ number: 2, revisionOf: first.id, result: { status: "correct" } });
    expect(revised.assistance).toEqual([
      { kind: "hint", evidenceId: hint.id, level: 1 },
      { kind: "feedback", attemptId: first.id, status: "partial" },
    ]);

    // Skip the bonus from the card.
    const skip = await record(host, lesson, ids.step("bc"), { kind: "skip" });
    expect(skip).toMatchObject({ kind: "skip", author: "learner", turnId: null, reason: null });

    const check = async () => {
      const st = await skills(host, lesson);
      expect(st["gps.two-rings"]).toMatchObject({ status: "independent", attemptId: step1.id, hints: 0 });
      expect(st["gps.third-ring"]).toMatchObject({ status: "with_help", attemptId: revised.id, attempts: 2, hints: 1 });
      // Skipped: unknown, never failed.
      expect(st["gps.touching-rings"]).toMatchObject({ status: "unknown", attemptId: null, attempts: 0, skips: 1 });
      const q = await byId(ids.question);
      expect(q.attempts[0]).toEqual(first);
      expect(q.attempts.map((a) => a.id)).toEqual([first.id, revised.id]);
    };
    await check();

    // After a restart, the same evidence.
    await host.stop();
    const again = await startHost(dir, { tutor: null, adapter: "demo" });
    const st = (await again.get(`/api/v1/lessons/${lesson}/skills`)).json() as LessonSkills;
    expect(st.skills.map((s) => [s.skill.id, s.status])).toEqual([
      ["gps.two-rings", "independent"],
      ["gps.third-ring", "with_help"],
      ["gps.touching-rings", "unknown"],
    ]);
    const q = ((await again.get(`/api/v1/lessons/${lesson}/questions`)).json() as LessonQuestions).questions.find((x) => x.question.id === ids.question)!;
    expect(q.attempts[0]).toEqual(first);
    expect(q.evidence).toEqual([hint]);
  });
});

describe("evidence records", () => {
  it("hints are progressive, recorded before they are shown, and never sent unasked", async () => {
    const { host, lesson, ids } = await gpsLesson();
    const id = ids.step("ab");
    const hints = GPS_FIXTURE.steps[0].hints;
    const listed = await host.get(`/api/v1/lessons/${lesson}/questions`);
    for (const h of hints) expect(listed.text).not.toContain(h);
    expect((await questions(host, lesson)).questions[0]!.question.hintCount).toBe(2);

    const h1 = await record(host, lesson, id, { kind: "hint" });
    expect(h1).toMatchObject({ kind: "hint", level: 1, text: hints[0], questionVersion: 1 });
    const listed1 = await host.get(`/api/v1/lessons/${lesson}/questions`);
    expect(listed1.text).toContain(hints[0]);
    expect(listed1.text).not.toContain(hints[1]);
    const h2 = await record(host, lesson, id, { kind: "hint" });
    expect(h2).toMatchObject({ level: 2, text: hints[1] });
    expect(h2.sequence).toBeGreaterThan(h1.sequence);
    const none = await cmd(host, lesson, { kind: "question.record", questionId: id, evidence: { kind: "hint" } });
    expect([none.status, none.json().error.code]).toEqual([409, "no_more_hints"]);
  });

  it("reveal shows the authored solution, or the computed one; a correct answer afterwards counts as with help", async () => {
    const { host, lesson, ids, byId, receiver, decoy } = await gpsLesson();
    const authored = await record(host, lesson, ids.question, { kind: "reveal" });
    expect(authored).toMatchObject({ kind: "reveal", text: GPS_FIXTURE.steps[1].solution });
    const computed = await record(host, lesson, ids.step("ab"), { kind: "reveal" });
    expect(computed.kind === "reveal" && computed.text).toMatch(/^Satellite A, Satellite B all meet at 2 points: \(\d+, \d+\) and \(\d+, \d+\)/);
    // A reveal alone is not an assessment.
    expect((await skills(host, lesson))["gps.two-rings"]!.status).toBe("unknown");
    const a = await submit(host, lesson, await byId(ids.step("ab")), [(await mark(host, lesson, receiver)).id, (await mark(host, lesson, decoy)).id]);
    expect(a.result.correct).toBe(true);
    expect(a.assistance).toEqual([{ kind: "reveal", evidenceId: computed.id }]);
    expect((await skills(host, lesson))["gps.two-rings"]).toMatchObject({ status: "with_help", reveals: 1 });

    // If a question ring was deleted, reveal is rejected instead of recording a bogus reveal.
    await ok(host, lesson, { kind: "object.delete", objectId: ids.ring("c"), expectedRevision: 1 });
    const missingRing = await cmd(host, lesson, { kind: "question.record", questionId: ids.step("bc"), evidence: { kind: "reveal" } });
    expect([missingRing.status, missingRing.json().error.code]).toEqual([409, "ring_missing"]);
    expect((await byId(ids.step("bc"))).evidence).toEqual([]);
    const authoredMissing = await cmd(host, lesson, { kind: "question.record", questionId: ids.question, evidence: { kind: "reveal" } });
    expect([authoredMissing.status, authoredMissing.json().error.code]).toEqual([409, "ring_missing"]);
    expect((await byId(ids.question)).evidence).toEqual([authored]);
  });

  it("clarification and thought keep the learner's words; sending clears the question's draft", async () => {
    const { host, lesson, ids, byId } = await gpsLesson();
    const id = ids.step("ab");
    const put = (text: string) => host.request("PUT", `/api/v1/lessons/${lesson}/questions/${id}/draft`, { body: { text }, headers: { origin: host.origin } });
    const seq = (await host.snapshot(lesson)).latestSequence;

    // A draft is latest-only and not evidence: no event, no record.
    const firstPut = await put("what does cross");
    expect(firstPut.status, firstPut.text).toBe(200);
    expect(firstPut.json().draft).toMatchObject({ questionId: id, text: "what does cross" });
    expect((await put("What does “cross” mean here?")).json().draft.text).toBe("What does “cross” mean here?");
    let q = await byId(id);
    expect(q.draft?.text).toBe("What does “cross” mean here?");
    expect(q.evidence).toEqual([]);
    expect((await host.snapshot(lesson)).latestSequence).toBe(seq);

    const c = await record(host, lesson, id, { kind: "clarification", text: "  What does “cross” mean here? " });
    expect(c).toMatchObject({ kind: "clarification", text: "What does “cross” mean here?", author: "learner" });
    q = await byId(id);
    expect(q.draft).toBeNull();
    // A clarification answered by the tutor is help the next attempt saw, but doesn't make it assisted.
    const t = await record(host, lesson, id, { kind: "thought", text: "I think they cross twice because the circles overlap." });
    expect(t.kind).toBe("thought");
    expect((await put("")).json().draft).toBeNull();
    expect((await byId(id)).evidence.map((e) => e.kind)).toEqual(["clarification", "thought"]);

    const blank = await cmd(host, lesson, { kind: "question.record", questionId: id, evidence: { kind: "thought", text: "   " } });
    expect(blank.status).toBe(400);
    const missing = await host.request("PUT", `/api/v1/lessons/${lesson}/questions/nope/draft`, { body: { text: "x" }, headers: { origin: host.origin } });
    expect([missing.status, missing.json().error.code]).toEqual([404, "question_not_found"]);
  });

  it("a correction supersedes the interpretation, never the answer", async () => {
    const { host, lesson, ids, byId, receiver, decoy } = await gpsLesson();
    const id = ids.step("ab");
    const first = await submit(host, lesson, await byId(id), [(await mark(host, lesson, receiver)).id, (await mark(host, lesson, decoy)).id]);
    expect((await byId(id)).status).toEqual({ status: "independent", attemptId: first.id, correctionId: null });

    const c1 = await record(host, lesson, id, { kind: "correction", attemptId: first.id, text: "I guessed the second one", interpretation: "difficulty" });
    expect(c1).toMatchObject({ kind: "correction", attemptId: first.id, interpretation: "difficulty", supersedes: null });
    let q = await byId(id);
    expect(q.attempts).toEqual([first]); // the first answer survives the correction
    expect(q.status).toEqual({ status: "difficulty", attemptId: first.id, correctionId: c1.id });

    const c2 = await record(host, lesson, id, { kind: "correction", attemptId: first.id, text: "Actually I did work it out", interpretation: "independent" });
    expect(c2).toMatchObject({ supersedes: c1.id });
    q = await byId(id);
    expect(q.attempts).toEqual([first]);
    expect(q.evidence.map((e) => e.id)).toEqual([c1.id, c2.id]); // both corrections kept, in order
    expect(q.status).toEqual({ status: "independent", attemptId: first.id, correctionId: c2.id });

    const wrong = await cmd(host, lesson, { kind: "question.record", questionId: ids.question, evidence: { kind: "correction", attemptId: first.id, text: "x", interpretation: "unknown" } });
    expect([wrong.status, wrong.json().error.code]).toEqual([404, "attempt_not_found"]);
    // Evidence is append-only.
    const db = host.host.db;
    expect(() => db.write(() => db.run("UPDATE question_evidence SET text = 'changed'"))).toThrow(/append-only/);
    expect(() => db.write(() => db.run("DELETE FROM question_evidence"))).toThrow(/append-only/);
    expect(() => db.write(() => db.run("UPDATE attempts SET revision_of = NULL"))).toThrow(/append-only/);
  });

  it("a skipped question stays unknown — also after a reveal — and is never marked failed", async () => {
    const { host, lesson, ids, byId } = await gpsLesson();
    const id = ids.step("bc");
    await record(host, lesson, id, { kind: "skip", reason: "Not now" });
    expect((await byId(id)).status.status).toBe("unknown");
    await record(host, lesson, id, { kind: "reveal" });
    await record(host, lesson, id, { kind: "hint" });
    const st = (await skills(host, lesson))["gps.touching-rings"]!;
    expect(st).toMatchObject({ status: "unknown", skips: 1, reveals: 1, hints: 1, attempts: 0 });
    // An empty submission is an answer, unlike a skip: that one is a difficulty.
    await submit(host, lesson, await byId(ids.step("ab")), []);
    expect((await skills(host, lesson))["gps.two-rings"]!.status).toBe("difficulty");
  });

  it("each command ID records once; a retry returns the original record (a retried hint doesn't advance)", async () => {
    const { host, lesson, ids, byId } = await gpsLesson();
    const id = ids.step("ab");
    const body = { commandId: cid(), kind: "question.record", questionId: id, evidence: { kind: "hint" } };
    const r1 = await host.post(`/api/v1/lessons/${lesson}/commands`, body);
    const r2 = await host.post(`/api/v1/lessons/${lesson}/commands`, body);
    expect(r2.json()).toEqual(r1.json());
    expect((await byId(id)).evidence).toHaveLength(1);
    const reused = await host.post(`/api/v1/lessons/${lesson}/commands`, { ...body, evidence: { kind: "skip" } });
    expect([reused.status, reused.json().error.code]).toEqual([409, "command_id_reused"]);
    // Ordering: every record and attempt carries its lesson sequence, strictly increasing.
    await record(host, lesson, id, { kind: "thought", text: "two crossings" });
    await record(host, lesson, id, { kind: "skip" });
    const seqs = (await byId(id)).evidence.map((e) => e.sequence);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(3);
  });

  it("validates lesson scope and who may record", async () => {
    const { host, lesson, ids } = await gpsLesson();
    const other = await host.createLesson("Other");
    const cross = await cmd(host, other, { kind: "question.record", questionId: ids.step("ab"), evidence: { kind: "hint" } });
    expect([cross.status, cross.json().error.code]).toEqual([404, "question_not_found"]);
    const bad = await cmd(host, lesson, { kind: "question.record", questionId: ids.step("ab"), evidence: { kind: "hint", level: 3 } });
    expect(bad.status).toBe(400);
    const badKind = await cmd(host, lesson, { kind: "question.record", questionId: ids.step("ab"), evidence: { kind: "answer" } });
    expect(badKind.status).toBe(400);
    // A tutor record needs a turn in this lesson.
    expect(() =>
      host.host.questions.apply(lesson, { commandId: cid(), kind: "question.record", questionId: ids.step("ab"), evidence: { kind: "hint" } }, { author: "tutor", turnId: "nope" }),
    ).toThrow(/Turn not found/);
  });

  it("the tutor records what it hears in chat: clarification, thought, skip and a correction of the latest attempt", async () => {
    const { host, lesson, ids, byId, receiver, decoy } = await gpsLesson();
    const say = async (text: string) => {
      await host.send(lesson, text);
      return (await host.waitSettled(lesson)).messages.at(-1)!.text;
    };
    await say("Don't show me the answer or give me a hint.");
    expect((await byId(ids.step("ab"))).evidence).toEqual([]);
    await say("What does it mean for two rings to cross?");
    await say("I think the crossings are where both distances fit");
    let q = await byId(ids.step("ab"));
    expect(q.evidence.map((e) => [e.kind, e.author])).toEqual([
      ["clarification", "tutor"],
      ["thought", "tutor"],
    ]);
    expect(q.evidence[0]).toMatchObject({ text: "What does it mean for two rings to cross?" });

    const a = await submit(host, lesson, q, [(await mark(host, lesson, receiver)).id, (await mark(host, lesson, decoy)).id]);
    expect(await say("Honestly I just guessed that one")).toContain("stays on record");
    q = await byId(ids.step("ab"));
    expect(q.attempts).toEqual([a]);
    expect(q.status).toMatchObject({ status: "difficulty", attemptId: a.id });

    // The active step is now the receiver; skipping in chat applies to it and leaves it unknown.
    expect(await say("Let's skip this one")).toContain("Not tested yet");
    expect((await byId(ids.question)).evidence.map((e) => e.kind)).toEqual(["skip"]);
    expect((await skills(host, lesson))["gps.third-ring"]!.status).toBe("unknown");
  });
});

describe("tutor evidence through the classroom tools (S09 path)", () => {
  it("record_evidence is lesson-scoped, validated and receipt-backed; a retried message doesn't record twice; graded geometry stays learner-only", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const send = async (text: string) => {
      const { turnId } = (await ok(host, lesson, { kind: "message.send", text })).result;
      await vi.waitFor(() => expect(host.fake.sinks.has(turnId)).toBe(true));
      return { turnId, tool: (call: TutorToolCall) => host.fake.sinks.get(turnId)!.tool!(call) };
    };
    const first = await send("Draw two rings and ask me something");
    const ring = { kind: "ring", x: 0, y: 0, width: 200, height: 200, text: "A" };
    for (const [objectId, x] of [["r1", 0], ["r2", 120]] as const) {
      expect(first.tool({ name: "create_object", actionId: cid(), args: { objectId, object: { ...ring, x } } })).toMatchObject({ ok: true });
    }
    // No question yet: nothing to record against.
    expect(first.tool({ name: "record_evidence", actionId: cid(), args: { evidence: { kind: "hint" } } })).toMatchObject({ ok: false, code: "question_not_found" });
    expect(host.fake.sinks.get(first.turnId)!.question!({
      questionId: "q", prompt: "Where do the rings cross?", criteria: { kind: "ring_intersection", ringIds: ["r1", "r2"], tolerance: 5 },
      hints: ["Look where they overlap.", "There are two."],
    })).toMatchObject({ ok: true });
    host.fake.release(first.turnId);
    await host.waitSettled(lesson);

    const asked = await send("Can I have a hint?");
    const hint = { name: "record_evidence", actionId: "hint-1", args: { evidence: { kind: "hint" } } };
    const recorded = asked.tool(hint);
    expect(recorded).toMatchObject({ ok: true, value: { kind: "hint", level: 1, text: "Look where they overlap.", author: "tutor", turnId: asked.turnId, questionId: "q" } });
    // Redelivery of the same action returns the stored receipt; the same ID with other content is refused.
    expect(asked.tool(hint)).toEqual(recorded);
    expect(asked.tool({ ...hint, args: { evidence: { kind: "skip" } } })).toMatchObject({ ok: false, code: "command_id_reused" });
    // Validated like the card's command.
    expect(asked.tool({ name: "record_evidence", actionId: cid(), args: { evidence: { kind: "hint", level: 2 } } })).toMatchObject({ ok: false, code: "bad_request" });
    expect(asked.tool({ name: "record_evidence", actionId: cid(), args: { questionId: "other", evidence: { kind: "skip" } } })).toMatchObject({ ok: false, code: "question_not_found" });
    expect(asked.tool({ name: "read_skills", actionId: cid(), args: { extra: 1 } })).toMatchObject({ ok: false, code: "bad_request" });
    // Reads: the hint shown is listed; the next one is not.
    host.host.questions.saveDraft(lesson, "q", "Unsent working");
    const read = asked.tool({ name: "read_questions", actionId: cid(), args: {} });
    expect(JSON.stringify(read)).not.toContain("Unsent working");
    expect(asked.tool({ name: "record_evidence", actionId: cid(), args: { evidence: { kind: "question.submit" } } })).toMatchObject({ ok: false, code: "bad_request" });
    expect(JSON.stringify(read)).toContain("Look where they overlap.");
    expect(JSON.stringify(read)).not.toContain("There are two.");
    expect(asked.tool({ name: "read_skills", actionId: cid(), args: {} })).toMatchObject({ ok: true, value: { skills: [{ skill: { id: "q" }, status: "unknown" }] } });
    // The tutor still can't move graded geometry (S09 guard).
    expect(asked.tool({ name: "update_object", actionId: cid(), args: { objectId: "r1", expectedRevision: 1, patch: { x: 50 } } })).toMatchObject({ ok: false, code: "forbidden" });

    // The learner retries the message: the new turn's identical call reuses the committed hint (no hint 2).
    await ok(host, lesson, { kind: "turn.cancel", turnId: asked.turnId });
    const retry = (await ok(host, lesson, { kind: "turn.retry", turnId: asked.turnId })).result;
    await vi.waitFor(() => expect(host.fake.sinks.has(retry.turnId)).toBe(true));
    const again = host.fake.sinks.get(retry.turnId)!.tool!({ ...hint, actionId: "new-transport-id" });
    expect(again).toEqual(recorded);
    const q = (await questions(host, lesson)).questions[0]!;
    expect(q.evidence.map((e) => e.kind)).toEqual(["hint"]);
    expect(host.host.store.eventsAfter(lesson, 0).filter((e) => e.type === "evidence.recorded")).toHaveLength(1);
    expect(Number(host.host.db.get("SELECT count(*) AS n FROM command_receipts WHERE kind = 'tool.record_evidence'")?.n)).toBeGreaterThanOrEqual(2);
  });
});

describe("migration 0010", () => {
  it("upgrades a main (0009) library: attempts keep their content and gain revision links", () => {
    const db = new Database(join(tempDir(), "old.sqlite3"));
    try {
      db.migrate(MIGRATIONS.slice(0, 9));
      db.write(() => {
        db.run("INSERT INTO lessons (id, title, created_at, updated_at, last_sequence) VALUES ('l', 'L', 'a', 'a', 5)");
        db.run("INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES ('t','l','completed','m','demo','a')");
        db.run("INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position) VALUES ('m','l','t','learner','x','a',1)");
        db.run(`INSERT INTO questions (id, version, lesson_id, kind, prompt, criteria_json, author, turn_id, command_id, sequence, created_at)
                VALUES ('q', 1, 'l', 'diagram_selection', 'Where?', '{"kind":"ring_intersection","ringIds":["a","b"],"tolerance":12}', 'tutor', 't', 'c0', 2, 'a')`);
        for (const [sequence, type, kind, result] of [
          [2, "question.opened", "question.open", { question: { id: "q", version: 1 } }],
          [4, "attempt.submitted", "question.submit", { attempt: { id: "att2" } }],
        ] as const) {
          const commandId = sequence === 2 ? "c0" : "c2";
          db.run("INSERT INTO events VALUES ('l', ?, ?, ?, ?, 'a')", sequence, type, commandId, JSON.stringify(result));
          db.run("INSERT INTO command_receipts VALUES (?, 'l', ?, 'hash', ?, 'a')", commandId, kind, JSON.stringify({ result }));
        }
        for (const n of [1, 2]) {
          db.run(
            `INSERT INTO attempts (id, lesson_id, question_id, question_version, number, canvas_sequence, object_revisions_json, selected_json, assistance_json, result_json, command_id, sequence, submitted_at)
             VALUES (?, 'l', 'q', 1, ?, 2, '{}', '[]', ?, ?, ?, ?, 'a')`,
            `att${n}`,
            n,
            n === 1 ? "[]" : '[{"kind":"feedback","attemptId":"att1","status":"incorrect"}]',
            JSON.stringify({ status: n === 1 ? "incorrect" : "correct", correct: n === 2, expected: [], found: 0, extra: 0, marks: [], tolerance: 12, feedback: "" }),
            `c${n}`,
            2 + n,
          );
        }
      });
      expect(db.migrate(MIGRATIONS.slice(0, 11))).toEqual(["0010_learner_evidence.sql", "0011_image_assets.sql"]);
      for (const [id, expected] of [
        ["c0", { question: { skill: { id: "q", label: "Where?" }, hintCount: 2 } }],
        ["c2", { attempt: { sequence: 4, revisionOf: "att1" } }],
      ] as const) {
        const event = db.get("SELECT result_json FROM events WHERE command_id = ?", id)!;
        const receipt = db.get("SELECT receipt_json FROM command_receipts WHERE command_id = ?", id)!;
        expect(JSON.parse(String(event.result_json))).toMatchObject(expected);
        expect(JSON.parse(String(receipt.receipt_json)).result).toEqual(JSON.parse(String(event.result_json)));
      }
      expect(db.all("SELECT id, revision_of FROM attempts ORDER BY number")).toEqual([
        { id: "att1", revision_of: null },
        { id: "att2", revision_of: "att1" },
      ]);
      expect(db.get("SELECT skill_id, hints_json, solution FROM questions")).toEqual({ skill_id: null, hints_json: "[]", solution: null });
      expect(() => db.write(() => db.run("UPDATE attempts SET number = 9"))).toThrow(/append-only/);
      db.write(() =>
        db.run(`INSERT INTO question_evidence (id, lesson_id, question_id, question_version, kind, author, reason, command_id, sequence, created_at)
                VALUES ('e', 'l', 'q', 1, 'skip', 'learner', NULL, 'c9', 6, 'a')`),
      );
      // A hint must say its level; a tutor record needs its turn.
      expect(() => db.write(() => db.run(`INSERT INTO question_evidence (id, lesson_id, question_id, question_version, kind, author, text, command_id, sequence, created_at) VALUES ('h', 'l', 'q', 1, 'hint', 'learner', 'x', 'c10', 7, 'a')`))).toThrow();
      expect(() => db.write(() => db.run(`INSERT INTO question_evidence (id, lesson_id, question_id, question_version, kind, author, reason, command_id, sequence, created_at) VALUES ('s', 'l', 'q', 1, 'skip', 'tutor', NULL, 'c11', 7, 'a')`))).toThrow();
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    } finally {
      db.close();
    }
  });
});
