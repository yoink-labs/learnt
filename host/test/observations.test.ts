/**
 * S12: adapt from inspectable evidence — observations cite specific evidence,
 * learner corrections supersede an interpretation without deleting it, each
 * turn retrieves a bounded, topic-scoped context including the latest
 * correction, and a fresh exercise targets the unresolved step.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  commonIntersections,
  CONTEXT_LIMITS,
  markBox,
  ringCircle,
  type Attempt,
  type LessonObservations,
  type LessonQuestions,
  type Observation,
  type Point,
  type QuestionState,
  type TutorLearnerContext,
  type SettingsEdit,
  type SettingsSnapshot,
} from "@learnt/protocol";
import {
  DemoAdapter,
  FRACTIONS_FIXTURE,
  fractionIds,
  GPS_FIXTURE,
  GPS_FRESH,
  gpsFreshIds,
  gpsIds,
  withLearnerContext,
  type TurnSink,
} from "@learnt/bridge";
import { recall } from "../../bridge/src/adapters/demo/adapt.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { commandReceipt, lessonEvent, lessonObservations, lessonQuestions, observation as observationCheck } from "../src/protocol.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, expectValid, rawRequest, startHost, tempDir, type Running } from "./harness.ts";

/** The demo tutor, recording the learner context the host hands each turn. */
class SpyDemo extends DemoAdapter {
  contexts: Array<TutorLearnerContext | null> = [];
  lastCanvasContext?: Parameters<DemoAdapter["send"]>[0]["context"];
  constructor() {
    super(0);
  }
  override send(params: Parameters<DemoAdapter["send"]>[0], sink: TurnSink): void {
    this.contexts.push(params.learner ?? null);
    this.lastCanvasContext = params.context;
    super.send(params, sink);
  }
}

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

async function observations(host: Running, lessonId: string): Promise<LessonObservations> {
  const r = await host.get(`/api/v1/lessons/${lessonId}/observations`);
  expect(r.status, r.text).toBe(200);
  expectValid(lessonObservations, r.json());
  return r.json();
}

async function say(host: Running, lessonId: string, text: string) {
  const r = await host.send(lessonId, text);
  expect(r.status, r.text).toBe(200);
  const snap = await host.waitSettled(lessonId);
  const reply = snap.messages.at(-1)!;
  expect(reply.author).toBe("tutor");
  return { snap, reply: reply.text, turn: snap.turns.at(-1)! };
}

async function mark(host: Running, lessonId: string, p: Point) {
  return (await ok(host, lessonId, { kind: "object.create", object: { kind: "mark", ...markBox(p), text: "" }, gestureId: `g_${cid()}` })).result.object;
}

const submitMarks = async (host: Running, lessonId: string, q: QuestionState, markIds: string[]): Promise<Attempt> =>
  (await ok(host, lessonId, { kind: "question.submit", questionId: q.question.id, questionVersion: q.question.version, markIds })).result.attempt;

const submitAnswer = async (host: Running, lessonId: string, q: QuestionState, answer: string): Promise<Attempt> =>
  (await ok(host, lessonId, { kind: "question.submit", questionId: q.question.id, questionVersion: q.question.version, answer })).result.attempt;

const byQuestion = async (host: Running, lessonId: string, id: string) => (await questions(host, lessonId)).questions.find((q) => q.question.id === id)!;

/** Points on every listed ring of the snapshot. */
async function crossings(host: Running, lessonId: string, ringIds: string[]): Promise<Point[]> {
  const objects = (await host.snapshot(lessonId)).objects;
  return commonIntersections(ringIds.map((id) => ringCircle(objects.find((o) => o.id === id)!)));
}

// ---------------------------------------------------------------- recording and correcting

let actions = 0;
/** The record_observation classroom tool, as a model calls it. */
function observe(sink: TurnSink, args: Record<string, unknown>) {
  const out = sink.tool!({ name: "record_observation", actionId: `test-${actions++}`, args });
  return out.ok ? { ok: true as const, observation: out.value as Observation } : out;
}

/** A held fake turn: its sink is the tutor's structured-action surface for that turn. */
async function heldTurn(host: Running, lessonId: string, text = "Let's go") {
  host.fake.auto = false;
  await host.send(lessonId, text);
  for (let i = 0; i < 100 && host.fake.held.size === 0; i++) await new Promise((r) => setTimeout(r, 5));
  const [turnId] = [...host.fake.held.keys()].slice(-1);
  const snap = await host.snapshot(lessonId);
  const turn = snap.turns.find((t) => t.id === turnId)!;
  return { turnId: turnId!, sink: host.fake.sinks.get(turnId!)!, messageId: turn.learnerMessageId, finish: () => host.fake.release(turnId!) };
}

describe("observations: recorded by the tutor from a turn, validated by the host", () => {
  it("links topic, skill and the exact evidence to an interpretation; author and exchange come from the turn", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter() });
    const lesson = await host.createLesson("Counting");
    const other = await host.createLesson("Elsewhere");
    const { turnId, sink, messageId, finish } = await heldTurn(host, lesson, "I think 7 × 8 is 54");
    const stranger = (await heldTurn(host, other, "hello")).messageId;

    const recorded = observe(sink, {
      topic: "arithmetic",
      skill: { id: "arithmetic.times-tables", label: "Times tables" },
      interpretation: "Recalled 7 × 8 as 54 — a slip in the eights.",
      status: "difficulty",
      unresolvedStep: "7 × 8",
      evidence: [{ kind: "message", id: messageId }],
    });
    expect(recorded.ok).toBe(true);
    const o = (recorded as { observation: Observation }).observation;
    expectValid(observationCheck, o);
    expect(o).toMatchObject({ kind: "observation", author: "tutor", turnId, messageId, supersedes: null, said: null, status: "difficulty" });

    // Evidence from another lesson, an unknown attempt, or none at all is refused.
    expect(observe(sink, { topic: "arithmetic", skill: { id: "a.b", label: "x" }, interpretation: "x", status: "unknown", evidence: [{ kind: "message", id: stranger }] }))
      .toMatchObject({ ok: false, code: "evidence_not_found" });
    expect(observe(sink, { topic: "arithmetic", skill: { id: "a.b", label: "x" }, interpretation: "x", status: "unknown", evidence: [{ kind: "attempt", id: "att_nope" }] }))
      .toMatchObject({ ok: false, code: "evidence_not_found" });
    expect(observe(sink, { topic: "arithmetic", skill: { id: "a.b", label: "x" }, interpretation: "x", status: "unknown", evidence: [] }))
      .toMatchObject({ ok: false, code: "bad_request" });
    expect(observe(sink, { topic: "Not A Topic", skill: { id: "a.b", label: "x" }, interpretation: "x", status: "unknown", evidence: [{ kind: "message", id: messageId }] }))
      .toMatchObject({ ok: false, code: "bad_request" });
    finish();
    await host.waitSettled(lesson);

    // Once the turn ended, it can't record any more.
    expect(observe(sink, { topic: "arithmetic", skill: { id: "a.b", label: "x" }, interpretation: "x", status: "unknown", evidence: [{ kind: "message", id: messageId }] }))
      .toMatchObject({ ok: false, code: "turn_ended" });
    // The learner's session can't record one — only correct one.
    const r = await cmd(host, lesson, { kind: "observation.record", topic: "arithmetic", skill: { id: "a.b", label: "x" }, interpretation: "x", status: "unknown", evidence: [{ kind: "message", id: messageId }] });
    expect([r.status, r.json().error.code]).toEqual([403, "forbidden"]);

    const view = await observations(host, lesson);
    expect(view.observations).toHaveLength(1);
    const [v] = view.observations;
    expect(v!.current.id).toBe(o.id);
    // The supporting exchange: the learner's message and the reply of the turn that recorded it.
    expect(v!.exchanges).toEqual([expect.objectContaining({ turnId, learner: expect.objectContaining({ id: messageId, text: "I think 7 × 8 is 54" }), tutor: expect.objectContaining({ author: "tutor" }) })]);
    expect(v!.evidence).toEqual([expect.objectContaining({ ref: { kind: "message", id: messageId }, summary: "You said: “I think 7 × 8 is 54”" })]);
  });

  it("a plain-language correction supersedes the interpretation; the original and its evidence stay", async () => {
    const dir = tempDir();
    const host = await startHost(dir, { tutor: new FakeAdapter() });
    const lesson = await host.createLesson("Counting");
    const { sink, messageId, finish } = await heldTurn(host, lesson, "8 × 7 = 54?");
    const original = (observe(sink, {
      topic: "arithmetic",
      skill: { id: "arithmetic.times-tables", label: "Times tables" },
      interpretation: "Doesn't know 7 × 8 yet.",
      status: "difficulty",
      unresolvedStep: "7 × 8",
      evidence: [{ kind: "message", id: messageId }],
    }) as { observation: Observation }).observation;
    finish();
    await host.waitSettled(lesson);

    const before = (await host.snapshot(lesson)).latestSequence;
    const said = "I actually know it's 56, I just typed 54";
    const receipt = await ok(host, lesson, { kind: "observation.correct", observationId: original.id, said, status: "independent" });
    const correction: Observation = receipt.result.observation;
    expectValid(observationCheck, correction);
    expect(correction).toMatchObject({
      kind: "correction",
      author: "learner",
      turnId: null,
      said,
      interpretation: said, // defaults to the learner's words
      status: "independent",
      unresolvedStep: null,
      supersedes: original.id,
      topic: "arithmetic",
      skill: original.skill,
      evidence: original.evidence,
    });
    expect(correction.sequence).toBe(before + 1);

    // Correcting the replaced one is a conflict that names the current interpretation.
    const stale = await cmd(host, lesson, { kind: "observation.correct", observationId: original.id, said: "again" });
    expect(stale.status).toBe(409);
    expect(stale.json().error).toMatchObject({ code: "observation_superseded", current: { id: correction.id } });

    // Append-only in the library, too.
    expect(() => host.host.db.run("UPDATE observations SET interpretation = 'x' WHERE id = ?", original.id)).toThrow(/append-only/);
    expect(() => host.host.db.run("DELETE FROM observations WHERE id = ?", original.id)).toThrow(/append-only/);

    const check = async (h: Running) => {
      const view = await observations(h, lesson);
      expect(view.observations).toHaveLength(1);
      expect(view.observations[0]!.current.id).toBe(correction.id);
      expect(view.observations[0]!.history).toEqual([original]);
      expect(view.observations[0]!.evidence.map((e) => e.ref)).toEqual([{ kind: "message", id: messageId }]);
    };
    await check(host);
    // The event stream carries both, in order.
    const ws = await host.connect();
    const frames = await ws.subscribe(lesson, 0);
    await ws.close();
    const recorded = frames.flatMap((f) => (f.kind === "event" && f.event.type === "observation.recorded" ? [f.event] : []));
    for (const e of recorded) expectValid(lessonEvent, e);
    expect(recorded.map((e) => e.result.observation.id)).toEqual([original.id, correction.id]);

    await host.stop();
    await check(await startHost(dir, { tutor: new FakeAdapter() }));
  });
});

// ---------------------------------------------------------------- retrieval

describe("retrieval for the next turn", () => {
  it("is bounded, scoped to this lesson and same-topic lessons, carries the latest corrections and says unknown for untested skills", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter() });
    const observeMany = async (lessonId: string, topic: string, n: number) => {
      const { sink, messageId, finish } = await heldTurn(host, lessonId, `working on ${topic}`);
      const made: Observation[] = [];
      for (let i = 1; i <= n; i++) {
        const out = observe(sink, {
          topic,
          skill: { id: `${topic}.s${i}`, label: `${topic} skill ${i}` },
          interpretation: `${topic} reading ${i}`,
          status: i % 2 ? "difficulty" : "independent",
          ...(i % 2 ? { unresolvedStep: `${topic} step ${i}` } : {}),
          evidence: [{ kind: "message", id: messageId }],
        });
        made.push((out as { observation: Observation }).observation);
      }
      finish();
      await host.waitSettled(lessonId);
      return made;
    };
    const gpsA = await host.createLesson("GPS, part one");
    const gpsB = await host.createLesson("GPS, part two");
    const fractions = await host.createLesson("Fractions");
    const inA = await observeMany(gpsA, "gps", 10);
    await observeMany(gpsB, "gps", 1); // makes B a GPS lesson; it has its own reading of gps.s1
    await observeMany(fractions, "fractions", 2);
    // The learner corrects one of lesson A's readings while studying lesson B (it's in B's scope).
    await ok(host, gpsB, { kind: "observation.correct", observationId: inA[9]!.id, said: "I got that one, I misread the label", status: "independent" });

    const ctxA = host.host.observations.context(gpsA);
    expect(ctxA.topics).toEqual(["gps"]);
    expect(ctxA.observations.filter((o) => o.local)).toHaveLength(CONTEXT_LIMITS.local);
    // Newest first; lesson A's own reading of s10 is now the correction made in lesson B, so A shows s9 … s2.
    expect(ctxA.observations.filter((o) => o.local).map((o) => o.skill.id)).toEqual(["gps.s9", "gps.s8", "gps.s7", "gps.s6", "gps.s5", "gps.s4", "gps.s3", "gps.s2"]);
    const crossA = ctxA.observations.filter((o) => !o.local);
    expect(crossA.length).toBeLessThanOrEqual(CONTEXT_LIMITS.crossLesson);
    expect(crossA.map((o) => o.skill.id)).toEqual(["gps.s10"]); // the correction, filed in lesson B
    expect(crossA[0]).toMatchObject({ lessonTitle: "GPS, part two", corrected: { said: "I got that one, I misread the label", replaced: "gps reading 10" } });
    expect(ctxA.corrections).toEqual([expect.objectContaining({ said: "I got that one, I misread the label", replaced: "gps reading 10", status: "independent" })]);

    const ctxB = host.host.observations.context(gpsB);
    const crossB = ctxB.observations.filter((o) => !o.local);
    expect(crossB).toHaveLength(CONTEXT_LIMITS.crossLesson);
    expect(crossB.every((o) => o.lessonId === gpsA && o.topic === "gps")).toBe(true);
    expect(crossB.some((o) => o.skill.id === "gps.s1")).toBe(false); // B has its own reading
    // Never another topic.
    const ctxF = host.host.observations.context(fractions);
    expect(ctxF.topics).toEqual(["fractions"]);
    expect(ctxF.observations.every((o) => o.topic === "fractions" && o.local)).toBe(true);
    expect(ctxF.corrections).toEqual([]);
    expect(withLearnerContext("hi", ctxF)).not.toMatch(/gps/i);

    // An untested skill is reported unknown.
    const t = await heldTurn(host, fractions, "skip");
    observe(t.sink, { topic: "fractions", skill: { id: "fractions.mixed", label: "Mixed numbers" }, interpretation: "Not tried yet.", status: "unknown", evidence: [{ kind: "message", id: t.messageId }] });
    t.finish();
    await host.waitSettled(fractions);
    expect(host.host.observations.context(fractions).skills).toContainEqual({ skill: { id: "fractions.mixed", label: "Mixed numbers" }, status: "unknown" });

    // The adapter receives exactly this context with the next turn.
    host.fake.auto = true;
    await host.send(gpsA, "next");
    await host.waitSettled(gpsA);
    const sent = host.fake.calls.filter(([m]) => m === "thread.send").at(-1)![1] as { learner: TutorLearnerContext };
    expect(sent.learner).toEqual(host.host.observations.context(gpsA));
    // GET /context shows the same.
    expect((await host.get(`/api/v1/lessons/${gpsA}/context`)).json()).toEqual(sent.learner);
  });
});

// ---------------------------------------------------------------- the pilot walkthrough in two subjects

describe("pilot acceptance in demo: solve part, hint on the next step, fresh exercise on the unresolved step, correction honoured", () => {
  it("uses a graded attempt on the first turn even before the tutor records an observation", async () => {
    const tutor = new SpyDemo();
    const host = await startHost(tempDir(), { tutor });
    const source = await host.createLesson("First fractions lesson");
    const opened = await say(host, source, "How do I add fractions?");
    await submitAnswer(host, source, await byQuestion(host, source, fractionIds(source).step("lcd")), "12");
    expect((await observations(host, source)).observations).toEqual([]);

    const next = await host.createLesson("New question");
    const { objectId } = (await ok(host, next, {
      kind: "object.create", object: { kind: "rect", x: 8, y: 10, width: 160, height: 80, text: "One third" },
    })).result;
    const reply = await say(host, next, "How can I add fractions with different denominators in this diagram?");
    expect(tutor.lastCanvasContext?.visualRegion?.objects).toEqual([{ objectId, revision: 1 }]);
    expect(tutor.lastCanvasContext?.visualRegionPng?.byteLength).toBeGreaterThan(0);
    expect(tutor.contexts.at(-1)).toMatchObject({
      lessonId: next, observations: [], priorAttempt: {
        topic: "fractions", summary: expect.stringContaining("correct, on your own"),
      },
    });
    expect(reply.reply).toContain("correct, on your own");
    expect(reply.snap.messages.at(-1)?.relatedLesson).toEqual({
      lessonId: source, lessonTitle: "First fractions lesson", messageId: opened.turn.learnerMessageId,
    });

    const unrelated = await host.createLesson("Another question");
    const separate = await say(host, unrelated, "I studied fractions earlier. Why do refractions bend light?");
    expect(separate.snap.messages.at(-1)?.relatedLesson).toBeUndefined();
    expect((await questions(host, unrelated)).questions).toHaveLength(0);

    // A restored event may reference an exchange no longer present in the library.
    host.host.db.write(() => host.host.db.run("DELETE FROM messages WHERE id = ?", opened.turn.learnerMessageId));
    expect((await host.snapshot(next)).messages.at(-1)?.relatedLesson).toBeUndefined();
    const completion = host.host.store.eventsAfter(next, 0).find((event) => event.type === "turn.completed");
    expect(completion?.result.message.id).toBe(reply.snap.messages.at(-1)?.id);
    expect(completion?.result.message.relatedLesson).toBeUndefined();
  });

  it("GPS: a panel correction preserves the attempt and hint, replays its receipt once, and reaches the next turn", async () => {
    const dir = tempDir();
    const tutor = new SpyDemo();
    const host = await startHost(dir, { tutor });
    const lesson = await host.createLesson("GPS");
    await say(host, lesson, "How does GPS find my position?");
    const ids = gpsIds(lesson);
    // Before anything is tried: nothing observed, every skill unknown.
    expect((await observations(host, lesson)).observations).toEqual([]);
    expect(host.host.observations.context(lesson).skills.map((s) => s.status)).toEqual(["unknown", "unknown", "unknown"]);

    // Step 1 independently.
    const ab = await crossings(host, lesson, [ids.ring("a"), ids.ring("b")]);
    const m1 = await mark(host, lesson, ab[0]!);
    const m2 = await mark(host, lesson, ab[1]!);
    const step1 = await submitMarks(host, lesson, await byQuestion(host, lesson, ids.step("ab")), [m1.id, m2.id]);
    expect(step1.result.correct).toBe(true);

    // A failed check on the next step, then a hint in chat.
    const wrongMark = await mark(host, lesson, { x: 0, y: 0 });
    const original = await submitMarks(host, lesson, await byQuestion(host, lesson, ids.question), [m1.id, m2.id, wrongMark.id]);
    expect(original.result.correct).toBe(false);
    const hinted = await say(host, lesson, "Can I have a hint for the next step?");
    expect(hinted.reply).toContain(GPS_FIXTURE.steps[1].hints[0]);
    const view = await observations(host, lesson);
    const bySkill = Object.fromEntries(view.observations.map((v) => [v.current.skill.id, v]));
    expect(bySkill["gps.two-rings"]!.current).toMatchObject({ status: "independent", unresolvedStep: null, turnId: hinted.turn.id, evidence: [{ kind: "attempt", id: step1.id }] });
    const third = bySkill["gps.third-ring"]!;
    const hint = (await byQuestion(host, lesson, ids.question)).evidence.find((e) => e.kind === "hint")!;
    expect(third.current).toMatchObject({
      topic: "gps",
      status: "difficulty",
      unresolvedStep: "Using a third ring to pick one position",
      questionId: ids.question,
      evidence: [{ kind: "attempt", id: original.id }, { kind: "evidence", id: hint.id }, { kind: "message", id: hinted.turn.learnerMessageId }],
    });
    // Inspectable: the exchange in which the hint was asked and answered.
    expect(third.exchanges).toEqual([
      expect.objectContaining({ turnId: hinted.turn.id, learner: expect.objectContaining({ text: "Can I have a hint for the next step?" }), tutor: expect.objectContaining({ text: hinted.reply }) }),
    ]);
    expect(third.evidence[0]).toMatchObject({ attempt: original });
    expect(third.evidence.slice(1).map((e) => e.summary)).toEqual([
      `Hint 1 on “Using a third ring to pick one position” (asked in chat): ${GPS_FIXTURE.steps[1].hints[0]}`,
      "You said: “Can I have a hint for the next step?”",
    ]);

    // A fresh example: a new question aimed at the unresolved step, with its own rings and attempts.
    const fresh = await say(host, lesson, "Can I try a fresh example?");
    expect(fresh.reply).toContain("Here's a fresh example aimed at the step you haven't settled yet: Using a third ring to pick one position.");
    expect(fresh.reply).toContain("You've already shown “Where two distance rings cross” on your own");
    const lastCtx = tutor.contexts.at(-1)!;
    expect(lastCtx.observations.map((o) => o.skill.id).sort()).toEqual(["gps.third-ring", "gps.two-rings"]);
    const freshIds = gpsFreshIds(lesson, 1);
    const fq = await byQuestion(host, lesson, freshIds.question);
    expect(fq.question).toMatchObject({
      skill: { id: "gps.third-ring" },
      topic: "gps",
      target: { observationId: third.current.id, step: "Using a third ring to pick one position", freshFor: ids.question },
    });
    expect(fq.attempts).toEqual([]);
    expect((await observations(host, lesson)).observations.find((v) => v.current.id === third.current.id)!.exercises).toEqual([{ questionId: freshIds.question, turnId: fresh.turn.id, prompt: fq.question.prompt }]);
    // The card moves to it (it is the active question now).
    expect(host.host.db.read(() => host.host.questions.activeQuestionIdIn(lesson))).toBe(freshIds.question);
    // Its rings meet at exactly one point: the new receiver.
    const def = await crossings(host, lesson, GPS_FRESH.rings.map((r) => freshIds.ring(r.key)));
    expect(def).toHaveLength(1);
    expect(Math.hypot(def[0]!.x - GPS_FRESH.receiver.x, def[0]!.y - GPS_FRESH.receiver.y)).toBeLessThan(1);
    // Asking again doesn't stack another.
    expect((await say(host, lesson, "Can I try another example?")).reply).toContain("already on the question card");

    // The learner corrects the interpretation from the evidence panel. A client
    // that lost the first receipt sends the same payload and command ID.
    const said = "I actually understood that, I just misread the radius";
    const before = (await host.snapshot(lesson)).latestSequence;
    const correction = { commandId: cid(), kind: "observation.correct", observationId: third.current.id, said, status: "independent" };
    const receipt = await ok(host, lesson, correction);
    expect(await ok(host, lesson, correction)).toEqual(receipt);
    expect((await host.snapshot(lesson)).latestSequence).toBe(before + 1);
    const after = (await observations(host, lesson)).observations.find((v) => v.current.skill.id === "gps.third-ring")!;
    expect(after.current).toMatchObject({
      kind: "correction", author: "learner", said, interpretation: said,
      supersedes: third.current.id, turnId: null, messageId: null, status: "independent", evidence: third.current.evidence,
    });
    expect(after.history.map((o) => o.id)).toEqual([third.current.id]);
    // The original attempt and hint are untouched.
    expect(await byQuestion(host, lesson, ids.question)).toMatchObject({ attempts: [original], evidence: [hint] });

    // Next turn: the correction is in the context, and the reply builds on it.
    const next = await say(host, lesson, "What should I focus on now?");
    const ctx = tutor.contexts.at(-1)!;
    expect(ctx.corrections[0]).toMatchObject({ said, replaced: third.current.interpretation, skill: { id: "gps.third-ring" }, status: "independent" });
    expect(ctx.observations.find((entry) => entry.id === after.current.id)).toMatchObject({
      interpretation: said, refs: third.current.evidence,
    });
    expect(withLearnerContext("What should I focus on now?", ctx)).toContain(`the learner said “${said}”`);
    expect(next.reply).toContain(`Going by your correction — “${said}”`);
    // Only once: the turn after doesn't repeat it.
    expect((await say(host, lesson, "ok")).reply).not.toContain("Going by your correction");

    // Solving the fresh example on its own is new evidence: a new reading of the skill.
    const m3 = await mark(host, lesson, def[0]!);
    for (const m of [m1, m2, wrongMark]) await ok(host, lesson, { kind: "object.delete", objectId: m.id, expectedRevision: 1 });
    const fa = await submitMarks(host, lesson, await byQuestion(host, lesson, freshIds.question), [m3.id]);
    expect(fa).toMatchObject({ number: 1, questionId: freshIds.question, result: { correct: true } });
    await say(host, lesson, "Done!");
    const final = (await observations(host, lesson)).observations.find((v) => v.current.skill.id === "gps.third-ring")!;
    expect(final.current).toMatchObject({ kind: "observation", status: "independent", unresolvedStep: null, evidence: [{ kind: "attempt", id: fa.id }] });

    // A new GPS lesson starts from what this one showed.
    const second = await host.createLesson("GPS again");
    const recalled = await say(host, second, "Remind me how GPS satellites work");
    expect(recalled.reply).toContain("From your earlier lesson “GPS”");
    const opening = tutor.contexts.at(-1)!;
    expect(opening.observations).toContainEqual(expect.objectContaining({
      lessonId: lesson, topic: "gps", status: "independent", refs: [{ kind: "attempt", id: step1.id }],
    }));
    expect(recalled.snap.messages.at(-1)?.relatedLesson).toMatchObject({ lessonId: lesson, lessonTitle: "GPS" });
    const ctx2 = host.host.observations.context(second);
    expect(ctx2.observations.every((o) => !o.local && o.lessonId === lesson)).toBe(true);
  });

  it("fractions: the same walkthrough with typed answers — a fresh sum targets the convert-and-add step", async () => {
    const tutor = new SpyDemo();
    const host = await startHost(tempDir(), { tutor });
    const gps = await host.createLesson("GPS");
    await say(host, gps, "How does GPS work?");
    const lesson = await host.createLesson("Adding fractions");
    const opened = await say(host, lesson, "How do I add fractions with different denominators?");
    expect(opened.reply).toContain("common denominator");
    const ids = fractionIds(lesson);
    const qs = (await questions(host, lesson)).questions;
    expect(qs.map((q) => [q.question.kind, q.question.skill.id, q.question.topic])).toEqual([
      ["numeric", "fractions.common-denominator", "fractions"],
      ["numeric", "fractions.convert-and-add", "fractions"],
    ]);

    // Typed answers: unreadable text is refused (nothing recorded); a number is graded on the host.
    const lcd = await byQuestion(host, lesson, ids.step("lcd"));
    const bad = await cmd(host, lesson, { kind: "question.submit", questionId: lcd.question.id, questionVersion: 1, answer: "twelve-ish" });
    expect([bad.status, bad.json().error.code]).toEqual([400, "answer_unreadable"]);
    const marks = await cmd(host, lesson, { kind: "question.submit", questionId: lcd.question.id, questionVersion: 1, markIds: ["x"] });
    expect(marks.status).toBe(400);
    const step1 = await submitAnswer(host, lesson, lcd, "12");
    expect(step1).toMatchObject({ answer: "12", selected: [], result: { kind: "numeric", status: "correct", correct: true, value: 12 } });

    // A wrong first try on step 2, then a hint asked in chat.
    const add = await byQuestion(host, lesson, ids.step("add"));
    const wrong = await submitAnswer(host, lesson, add, "3/7");
    expect(wrong.result).toMatchObject({ kind: "numeric", status: "incorrect", correct: false });
    expect(JSON.stringify(wrong.result)).not.toContain("0.9166"); // the expected value stays on the host
    const hinted = await say(host, lesson, "Could I get a hint?");
    expect(hinted.reply).toContain(FRACTIONS_FIXTURE.steps[1].hints[0]);
    const view = await observations(host, lesson);
    // Only this subject's observations: the GPS lesson's never appear.
    expect(view.topics).toEqual(["fractions"]);
    expect(view.observations.every((v) => v.local && v.current.topic === "fractions")).toBe(true);
    const addObs = view.observations.find((v) => v.current.skill.id === "fractions.convert-and-add")!;
    const hint = (await byQuestion(host, lesson, ids.step("add"))).evidence.find((e) => e.kind === "hint")!;
    expect(addObs.current).toMatchObject({
      status: "difficulty",
      unresolvedStep: "Rewriting over the common denominator and adding",
      evidence: [{ kind: "attempt", id: wrong.id }, { kind: "evidence", id: hint.id }, { kind: "message", id: hinted.turn.learnerMessageId }],
    });
    expect(addObs.evidence[0]!.summary).toBe("First answer on “Rewriting over the common denominator and adding” “3/7”: not yet right, on your own");

    const fresh = await say(host, lesson, "Can I have a fresh example?");
    expect(fresh.reply).toContain("aimed at the step you haven't settled yet: Rewriting over the common denominator and adding.");
    expect(fresh.reply).toContain("“Finding a common denominator” on your own");
    const fq = await byQuestion(host, lesson, ids.fresh(1));
    expect(fq.question).toMatchObject({
      kind: "numeric",
      skill: { id: "fractions.convert-and-add" },
      target: { observationId: addObs.current.id, step: "Rewriting over the common denominator and adding", freshFor: ids.step("add") },
    });
    expect(fq.question.prompt).toContain("\\frac{2}{5} + \\frac{1}{3}");
    expect((await observations(host, lesson)).observations.find((v) => v.current.id === fq.question.target?.observationId)).toMatchObject({
      evidence: expect.arrayContaining([expect.objectContaining({ attempt: wrong })]),
      exercises: [{ questionId: fq.question.id, turnId: fresh.turn.id, prompt: fq.question.prompt }],
    });
    // Its own attempts; the original question's attempt is unchanged.
    const fa = await submitAnswer(host, lesson, fq, "11/15");
    expect(fa).toMatchObject({ questionId: ids.fresh(1), number: 1, revisionOf: null, result: { correct: true } });
    expect((await byQuestion(host, lesson, ids.step("add"))).attempts).toEqual([wrong]);

    // A correction in chat, honoured on the next turn.
    const said = "I actually understood that, I just mixed up which number goes on top";
    await say(host, lesson, said);
    const next = await say(host, lesson, "What next?");
    expect(tutor.contexts.at(-1)!.corrections[0]).toMatchObject({ said, skill: { id: "fractions.convert-and-add" } });
    expect(next.reply).toContain(`Going by your correction — “${said}”`);
  });

  it("uses the cited attempt for a follow-up and leaves ordinary or ambiguous questions unlinked", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter() });
    const lesson = await host.createLesson("Fractions");
    const turn = await heldTurn(host, lesson);
    const skill = { id: "fractions.add", label: "Add fractions" };
    const open = (questionId: string, extra = {}) => turn.sink.tool!({
      name: "ask_question", actionId: questionId,
      args: { questionId, prompt: `Find the sum (${questionId})`, skill, criteria: { kind: "numeric", value: 1, tolerance: 0 }, ...extra },
    });
    const read = (attempt: Attempt) => observe(turn.sink, {
      topic: "fractions", skill, questionId: attempt.questionId, interpretation: "The sum was incorrect.",
      status: "difficulty", unresolvedStep: "Rewrite over a common denominator",
      evidence: [{ kind: "attempt", id: attempt.id }],
    });
    expect(open("q-original").ok).toBe(true);
    const original = await submitAnswer(host, lesson, await byQuestion(host, lesson, "q-original"), "1/2");
    const reading = read(original);
    if (!reading.ok) throw new Error(reading.message);
    expect(open("q-ordinary")).toMatchObject({ ok: true, value: { target: null } });
    const newer = await submitAnswer(host, lesson, await byQuestion(host, lesson, "q-ordinary"), "1/3");
    expect(open("q-uncited", { followUpTo: { kind: "attempt", id: newer.id } }))
      .toMatchObject({ ok: true, value: { target: null } });
    expect(read(newer).ok).toBe(true);

    const followUpTo = { kind: "attempt", id: original.id };
    expect(open("q-follow-up", { followUpTo })).toMatchObject({ ok: true, value: { target: {
      observationId: reading.observation.id, step: "Rewrite over a common denominator", freshFor: "q-original",
    } } });
    const view = (await observations(host, lesson)).observations.find((v) => v.current.id === reading.observation.id);
    expect(view).toMatchObject({ evidence: [{ attempt: original }], exercises: [{ questionId: "q-follow-up" }] });
    expect(open("q-wrong-skill", { followUpTo, skill: { ...skill, id: "fractions.multiply" } }))
      .toMatchObject({ ok: true, value: { target: null } });
    expect(open("q-missing", { followUpTo: { kind: "attempt", id: "att_missing" } }))
      .toMatchObject({ ok: true, value: { target: null } });
    expect(read(original).ok).toBe(true);
    expect(open("q-ambiguous", { followUpTo })).toMatchObject({ ok: true, value: { target: null } });
    expect((await byQuestion(host, lesson, "q-original")).attempts).toEqual([original]);
    turn.finish();
  });

  it("resolves followUpTo through a cross-lesson correction", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter() });
    const lessonA = await host.createLesson("Fractions A");
    const lessonB = await host.createLesson("Fractions B");
    const skill = { id: "fractions.add", label: "Add fractions" };
    const turnA = await heldTurn(host, lessonA, "Help me add fractions");
    expect(turnA.sink.tool!({
      name: "ask_question", actionId: "q-a",
      args: { questionId: "q-a", prompt: "Add 1/2 + 1/3", skill, criteria: { kind: "numeric", value: 5 / 6, tolerance: 0.01 } },
    }).ok).toBe(true);
    const attemptA = await submitAnswer(host, lessonA, await byQuestion(host, lessonA, "q-a"), "2/5");
    const obsA = observe(turnA.sink, {
      topic: "fractions", skill, questionId: "q-a", interpretation: "Added denominators.",
      status: "difficulty", unresolvedStep: "Find a common denominator",
      evidence: [{ kind: "attempt", id: attemptA.id }],
    });
    if (!obsA.ok) throw new Error(obsA.message);
    turnA.finish();
    await host.waitSettled(lessonA);

    const said = "I knew the common denominator, I just mis-added the numerators";
    const turnB = await heldTurn(host, lessonB, said);
    expect(turnB.sink.tool!({
      name: "ask_question", actionId: "q-b-seed",
      args: { questionId: "q-b-seed", prompt: "Warmup", skill, criteria: { kind: "numeric", value: 1, tolerance: 0 } },
    }).ok).toBe(true);
    const corrected = turnB.sink.tool!({
      name: "correct_observation", actionId: "corr-b",
      args: { observationId: obsA.observation.id, said, status: "difficulty", unresolvedStep: "Add the numerators" },
    });
    expect(corrected.ok).toBe(true);
    const correctedId = (corrected as { ok: true; value: { id: string } }).value.id;
    expect(turnB.sink.tool!({
      name: "ask_question", actionId: "q-b-follow",
      args: {
        questionId: "q-b-follow", prompt: "Try 1/4 + 1/6", skill,
        criteria: { kind: "numeric", value: 5 / 12, tolerance: 0.01 },
        followUpTo: { kind: "attempt", id: attemptA.id },
      },
    })).toMatchObject({ ok: true, value: { target: { observationId: correctedId, step: "Add the numerators", freshFor: "q-a" } } });
    turnB.finish();
    await host.waitSettled(lessonB);

    // Neither the new title nor the lesson that filed the correction supplies the source identity.
    const opening = await host.createLesson("Untitled");
    const openingTurn = await heldTurn(host, opening, "How do I add a fraction with a different denominator?");
    const term = {
      term: "Common denominator",
      definition: "A common denominator is a shared denominator for two or more fractions.",
      example: "One half and one third can both be written in sixths.",
    };
    expect(openingTurn.sink.tool!({ name: "save_glossary_term", actionId: "common-denominator", args: term }).ok).toBe(true);
    host.fake.opts.reply = `${term.definition} ${term.example}`;
    openingTurn.finish();
    host.fake.opts.reply = undefined;
    host.fake.auto = true;
    const related = await host.waitSettled(opening);
    const params = () => host.fake.calls.filter(([method]) => method === "thread.send").at(-1)![1] as { learner: TutorLearnerContext };
    const offer = { lessonId: lessonA, lessonTitle: "Fractions A", messageId: turnA.messageId };
    expect(params().learner).toMatchObject({
      lessonId: opening, topics: ["fractions"], relatedLesson: offer,
      observations: [{ id: correctedId, lessonId: lessonB, refs: expect.arrayContaining([{ kind: "attempt", id: attemptA.id }]) }],
    });
    expect(recall(params().learner)).toContain("From your earlier work:");
    const replyWithResume = { lessonId: opening, relatedLesson: offer, glossary: [term] };
    expect(related.messages.at(-1)).toMatchObject(replyWithResume);
    const completed = host.host.store.eventsAfter(opening, 0).find((event) => event.type === "turn.completed")!;
    expectValid(lessonEvent, completed);
    expect(completed.result).toMatchObject({ message: replyWithResume });
    const next = await say(host, opening, "Can you show another fraction?");
    expect(next.snap.messages.at(-1)?.relatedLesson).toBeUndefined();

    const unrelated = await host.createLesson("Fractions");
    const reply = await say(host, unrelated, "I studied fractions earlier. Why do refractions bend light?");
    expect(params().learner).toMatchObject({ lessonId: unrelated, topics: [], observations: [], corrections: [] });
    expect(reply.snap.messages.at(-1)?.relatedLesson).toBeUndefined();
    expect((await host.snapshot(lessonA)).messages.at(-1)?.relatedLesson).toBeUndefined();
  });

  it("practises the first unresolved skill when the learner needs help on step one", async () => {
    const host = await startHost(tempDir(), { tutor: new SpyDemo() });
    for (const intro of ["How does GPS work?", "How do I add fractions?"]) {
      const lesson = await host.createLesson(intro);
      await say(host, lesson, intro);
      await say(host, lesson, "Could I get a hint?");
      await say(host, lesson, "Can I try a fresh example?");
      const fresh = (await questions(host, lesson)).questions.find(q => q.question.target)!.question;
      if (fresh.criteria.kind === "ring_intersection") {
        expect(fresh.skill.id).toBe("gps.two-rings");
        expect(fresh.criteria.ringIds).toHaveLength(2);
      } else {
        expect(fresh.skill.id).toBe("fractions.common-denominator");
        expect((await submitAnswer(host, lesson, await byQuestion(host, lesson, fresh.id), "15")).result.correct).toBe(true);
      }
    }
  });

  it("a fresh exercise must target an observation the lesson can use", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter() });
    const a = await host.createLesson("A");
    const b = await host.createLesson("B");
    const t = await heldTurn(host, a, "x");
    const o = (observe(t.sink, { topic: "algebra", skill: { id: "algebra.x", label: "x" }, interpretation: "x", status: "difficulty", unresolvedStep: "x", evidence: [{ kind: "message", id: t.messageId }] }) as { observation: Observation }).observation;
    t.finish();
    await host.waitSettled(a);
    const u = await heldTurn(host, b, "notes at /Users/student/lesson.txt");
    const pathNote = observe(u.sink, { topic: "privacy", skill: { id: "privacy.notes", label: "Notes" }, interpretation: "See /Users/student/lesson.txt", status: "unknown", evidence: [{ kind: "message", id: u.messageId }] });
    expect(pathNote.ok).toBe(true);
    expect(JSON.stringify(host.host.observations.context(b))).not.toContain("/Users/student");
    const q = { questionId: "q-fresh", prompt: "2 + 2?", criteria: { kind: "numeric", value: 4, tolerance: 0 }, topic: "arithmetic" } as const;
    expect(u.sink.question!({ ...q, target: { observationId: o.id, step: "x" } })).toMatchObject({ ok: false, code: "observation_not_found" });
    expect(u.sink.question!({ ...q, target: { observationId: "obs_missing", step: "x" } })).toMatchObject({ ok: false, code: "observation_not_found" });
    // On the same topic it is in scope.
    expect(u.sink.question!({ ...q, topic: "algebra", questionId: "q-fresh-2", target: { observationId: o.id, step: "x" } })).toMatchObject({ ok: false, code: "observation_not_found" });
    const ask = { actionId: "ask-plain", name: "ask_question", args: { ...q, topic: "algebra", questionId: "q-plain" } };
    const opened = u.sink.tool!(ask);
    expect(opened).toMatchObject({ ok: true, value: { id: "q-plain", version: 1 } });
    expect(u.sink.tool!(ask)).toEqual(opened);
    const deletionPath = `/api/v1/library/data/lessons/${a}`;
    const earlierPreview = (await host.get(deletionPath)).json();
    expect(earlierPreview.blocked).toBeNull();
    expect(u.sink.question!({ ...q, topic: "algebra", questionId: "q-fresh-3", target: { observationId: o.id, step: "x" } })).toMatchObject({
      ok: true,
      question: { target: { observationId: o.id, step: "x", freshFor: null }, kind: "numeric" },
    });
    expect((await host.get(deletionPath)).json().blocked).toMatch(/another lesson/i);
    const deletion = await host.request("DELETE", deletionPath, {
      headers: { origin: host.origin, "if-match": `"${earlierPreview.confirmation}"` },
    });
    expect(deletion.status).toBe(409);
    expect(deletion.json().error.code).toBe("lesson_in_use");
    expect(u.sink.question!({ ...q, topic: "algebra", questionId: "q-fresh-bad", target: { observationId: o.id, step: "x", freshFor: "q-missing" } })).toMatchObject({
      ok: false,
      code: "question_not_found",
    });
    expect(u.sink.question!({ ...q, topic: "algebra", questionId: "q-fresh-4", target: { observationId: o.id, step: "x", freshFor: "q-plain" } })).toMatchObject({
      ok: true,
      question: { target: { observationId: o.id, step: "x", freshFor: "q-plain" }, kind: "numeric" },
    });
    expect(u.sink.question!({ ...q, topic: "algebra", questionId: "q-plain", target: { observationId: o.id, step: "x", freshFor: "q-plain" } })).toMatchObject({ ok: false });
    const wrongTopic = { ...q, questionId: "q-other-topic" };
    expect(u.sink.question!(wrongTopic)).toMatchObject({ ok: true });
    expect(u.sink.question!({ ...q, topic: "algebra", questionId: "q-bad-origin", target: { observationId: o.id, step: "x", freshFor: wrongTopic.questionId } })).toMatchObject({ ok: false, code: "question_not_found" });
    expect(u.sink.tool!({ name: "correct_observation", actionId: "forged-quote", args: { observationId: o.id, said: "I mastered this" } })).toMatchObject({ ok: false, code: "bad_request" });
    expect(observe(u.sink, { topic: "algebra", skill: o.skill, interpretation: "A more recent local reading", status: "unknown", evidence: [{ kind: "message", id: u.messageId }] }).ok).toBe(true);
    expect(host.host.observations.context(b).observations.some(entry => entry.id === o.id)).toBe(false);
    expect((await observations(host, b)).observations.find(entry => entry.current.id === o.id)?.exercises.map(x => x.questionId)).toContain("q-fresh-4");
    const attempt = await submitAnswer(host, b, await byQuestion(host, b, "q-plain"), "4");
    expect(observe(u.sink, { topic: "fractions", skill: o.skill, interpretation: "Wrong topic", status: "independent", evidence: [{ kind: "attempt", id: attempt.id }] })).toMatchObject({ ok: false, code: "bad_request" });
    u.finish();
  });

  it("next-turn context includes only the latest correction in a chain, not superseded ones", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter() });
    const lesson = await host.createLesson("Correction chain");
    const t = await heldTurn(host, lesson, "first");
    const o = (observe(t.sink, { topic: "gps", skill: { id: "gps.third-ring", label: "Third ring" }, interpretation: "Initial", status: "difficulty", unresolvedStep: "Third ring", evidence: [{ kind: "message", id: t.messageId }] }) as { observation: Observation }).observation;
    t.finish();
    await host.waitSettled(lesson);

    const c1 = host.host.observations.apply(lesson, { commandId: "cor-1", kind: "observation.correct", observationId: o.id, said: "First correction", status: "with_help" }, { author: "learner" }).receipt.result as { observation: Observation };
    const c2 = host.host.observations.apply(lesson, { commandId: "cor-2", kind: "observation.correct", observationId: c1.observation.id, said: "Second correction", status: "independent" }, { author: "learner" }).receipt.result as { observation: Observation };

    const ctx = host.host.observations.context(lesson);
    expect(ctx.corrections.map((c) => c.id)).toEqual([c2.observation.id]);
    expect(ctx.corrections[0]!.said).toBe("Second correction");
  });
});

describe("learning and study-time Settings", () => {
  it("retires replaced pace evidence and refuses fresh targets after a dismissal or reset", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter() });
    const lesson = await host.createLesson("Arithmetic");
    const first = await heldTurn(host, lesson, "I tried two methods.");
    const note = (turn: typeof first, skill: string, pace: "faster" | "step-by-step") => {
      const result = observe(turn.sink, {
        topic: "arithmetic", skill: { id: skill, label: skill }, interpretation: "Review the method.",
        status: "difficulty", unresolvedStep: "Compare the methods", pace,
        evidence: [{ kind: "message", id: turn.messageId }],
      });
      if (!result.ok) throw new Error(result.message);
      return result.observation;
    };
    const earlier = note(first, "arithmetic.earlier", "faster");
    const latest = note(first, "arithmetic.latest", "step-by-step");
    first.finish();
    await host.waitSettled(lesson);
    const read = async () => (await host.get("/api/v1/settings")).json() as SettingsSnapshot;
    const change = async (edit: SettingsEdit) => {
      const { sequence } = await read();
      const result = await host.post("/api/v1/settings/commands", { ...edit, commandId: cid(), expectedSequence: sequence });
      expect(result.status, result.text).toBe(200);
    };
    expect((await read()).learning!.topics[0]).toMatchObject({
      pace: "step-by-step", paceEvidence: { current: { id: latest.id } },
    });

    const next = await heldTurn(host, lesson, "I understood it and just copied the wrong number.");
    const corrected = next.sink.tool!({
      name: "correct_observation", actionId: cid(),
      args: { observationId: latest.id, said: "I understood it and just copied the wrong number." },
    });
    expect(corrected).toMatchObject({ ok: true, value: { supersedes: latest.id } });
    expect((await read()).learning!.topics[0]).toMatchObject({
      pace: "faster", paceEvidence: { current: { id: earlier.id } },
      observations: expect.arrayContaining([expect.objectContaining({
        history: [expect.objectContaining({ id: latest.id, pace: "step-by-step" })],
      })]),
    });

    await change({ kind: "learning.observation_edit", id: earlier.id, interpretation: "I prefer another example." });
    expect((await observations(host, lesson)).observations).toContainEqual(expect.objectContaining({
      settingsEdited: true, current: expect.objectContaining({ id: earlier.id, interpretation: "I prefer another example." }),
    }));
    expect((await host.get(`/api/v1/lessons/${lesson}/context`)).json().observations).toContainEqual(expect.objectContaining({
      settingsEdited: true, id: earlier.id, interpretation: "I prefer another example.",
    }));

    const ask = (questionId: string, observationId: string) => next.sink.question!({
      questionId, topic: "arithmetic", prompt: "2 + 2?", criteria: { kind: "numeric", value: 4, tolerance: 0 },
      target: { observationId, step: "Compare the methods" },
    });
    expect(ask("q-replaced", latest.id)).toMatchObject({ ok: false, code: "observation_not_found" });
    expect(ask("q-kept", earlier.id)).toMatchObject({ ok: true });
    await change({ kind: "learning.observation_revert", id: earlier.id });
    await change({ kind: "learning.observation_revert", id: earlier.id });
    expect(ask("q-dismissed", earlier.id)).toMatchObject({ ok: false, code: "observation_not_found" });
    const beforeReset = note(next, "arithmetic.more-evidence", "step-by-step");
    await change({ kind: "learning.topic_reset", topic: "arithmetic" });
    expect(ask("q-pre-reset", beforeReset.id)).toMatchObject({ ok: false, code: "observation_not_found" });
    expect((await host.get(`/api/v1/lessons/${lesson}/context`)).json().activeQuestion.target).toBeNull();
    expect((await byQuestion(host, lesson, "q-kept")).question.target?.observationId).toBe(earlier.id);
    next.finish();
    await host.waitSettled(lesson);
  });

  it("honors pace, edits, reverts, and resets in subsequent turns without replacing attempts", async () => {
    const dir = tempDir();
    const tutor = new SpyDemo();
    const host = await startHost(dir, { tutor });
    const lesson = await host.createLesson("Adding fractions");
    const ids = fractionIds(lesson);
    await say(host, lesson, "How do I add fractions?");
    const first = await submitAnswer(host, lesson, await byQuestion(host, lesson, ids.step("lcd")), "12");
    await say(host, lesson, "Can you check my work?");
    const earlier = await host.get("/api/v1/settings");
    const suggested = (earlier.json() as SettingsSnapshot).learning!.topics[0]!;
    expect(suggested).toMatchObject({
      topic: "fractions", pace: "faster", setBy: "tutor",
      paceEvidence: { evidence: [{ attempt: { id: first.id, answer: "12" } }] },
    });
    const later = await submitAnswer(host, lesson, await byQuestion(host, lesson, ids.step("add")), "3/7");
    await say(host, lesson, "Could I get a hint?");
    const read = async () => (await host.get("/api/v1/settings")).json() as SettingsSnapshot;
    const origin = `127.0.0.1:${host.port}`;
    const mac = await rawRequest(host.port, "POST", "/api/v1/auth/native", {
      host: origin, authorization: `Bearer ${host.host.auth.issueBootstrap("native")}`,
    });
    const phone = await rawRequest(host.port, "POST", "/api/v1/auth/pair", {
      host: origin, "content-type": "application/json",
    }, JSON.stringify({ code: host.host.issuePairing().code, name: "Test iPhone" }));
    expect(mac.status).toBe(200);
    expect(phone.status).toBe(200);
    const change = async (edit: SettingsEdit, token?: string) => {
      const { sequence } = await read();
      const body = { ...edit, commandId: cid(), expectedSequence: sequence };
      const result = token ? await rawRequest(host.port, "POST", "/api/v1/settings/commands", {
        host: origin, authorization: `Bearer ${token}`, "content-type": "application/json",
      }, JSON.stringify(body)) : await host.post("/api/v1/settings/commands", body);
      expect(result.status, result.text).toBe(200);
    };
    const next = () => say(host, lesson, "How are you adapting to my work?");
    const { paceEvidence } = (await read()).learning!.topics[0]!;
    expect(paceEvidence!.current.pace).toBe("step-by-step");
    expect((await next()).reply).toContain("teaching step by step");

    await change({ kind: "learning.pace_revert", topic: "fractions", evidenceId: paceEvidence!.current.id });
    expect((await next()).reply).toContain("teaching faster");
    await change({ kind: "learning.pace", topic: "fractions", pace: "steady" }, mac.json().token);
    expect((await next()).reply).toContain("teaching steady");
    await change({ kind: "learning.observation_edit", id: paceEvidence!.current.id, interpretation: "Keep practicing equivalent fractions." });
    expect((await next()).reply).toContain("Keep practicing equivalent fractions.");
    await change({ kind: "learning.observation_revert", id: paceEvidence!.current.id });
    expect((await next()).reply).not.toContain("Keep practicing equivalent fractions.");

    await change({ kind: "learning.topic_reset", topic: "fractions" }, phone.json().token);
    expect((await next()).reply).toContain("the teaching pace is unknown");
    expect(tutor.contexts.at(-1)).toMatchObject({ pace: [], observations: [], corrections: [], resetTopics: ["fractions"] });
    const history = (await questions(host, lesson)).questions.flatMap(({ attempts }) => attempts);
    expect(history).toEqual([first, later]);
    await say(host, lesson, "Continue with my work.");
    expect((await read()).learning!.topics[0]).toMatchObject({ pace: null, observations: [] });

    const update = (minutes: number, revision: number) => host.request("PUT", `/api/v1/lessons/${lesson}/study-time`, {
      headers: { origin: host.origin }, body: { kind: "correct", minutes, expectedRevision: revision, client: "settings" },
    });
    expect((await update(35, 0)).status).toBe(200);
    expect((await update(16, 0)).status).toBe(409);
    expect((await next()).reply).toContain("35 recorded study minutes");
    expect((await update(16, 1)).status).toBe(200);
    expect((await read()).learning!.time).toContainEqual(expect.objectContaining({
      lessonId: lesson, activeMs: 960_000, revision: 2, days: [{ day: expect.any(String), activeMs: 960_000 }],
    }));
    const cookie = host.cookie;
    await host.stop();
    const reopened = await startHost(dir, { tutor: new SpyDemo(), cookie });
    expect((await say(reopened, lesson, "How are you adapting to my work?")).reply)
      .toContain("16 recorded study minutes");
    expect((await questions(reopened, lesson)).questions.flatMap(({ attempts }) => attempts)).toEqual(history);
  });
});

describe("migration 0012", () => {
  it("upgrades an S42 (0011) library: questions keep their content and gain a topic; foreign keys still hold", () => {
    const db = new Database(join(tempDir(), "old.sqlite3"));
    try {
      db.migrate(MIGRATIONS.slice(0, 11));
      db.write(() => {
        db.run("INSERT INTO lessons (id, title, created_at, updated_at, last_sequence) VALUES ('l', 'L', 'a', 'a', 5)");
        db.run("INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES ('t','l','completed','m','demo','a')");
        db.run("INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position) VALUES ('m','l','t','learner','x','a',1)");
        db.run(`INSERT INTO questions (id, version, lesson_id, kind, prompt, criteria_json, author, turn_id, command_id, sequence, created_at, skill_id, skill_label, hints_json)
                VALUES ('q', 1, 'l', 'diagram_selection', 'Where?', '{"kind":"ring_intersection","ringIds":["a","b"],"tolerance":12}', 'tutor', 't', 'c0', 2, 'a', 'gps.two-rings', 'Two rings', '["h1"]')`);
        db.run(
          `INSERT INTO attempts (id, lesson_id, question_id, question_version, number, canvas_sequence, object_revisions_json, selected_json, assistance_json, result_json, command_id, sequence, submitted_at)
           VALUES ('att1', 'l', 'q', 1, 1, 2, '{}', '[]', '[]', '{"status":"correct"}', 'c1', 3, 'a')`,
        );
        db.run(`INSERT INTO question_evidence (id, lesson_id, question_id, question_version, kind, author, text, hint_level, command_id, sequence, created_at)
                VALUES ('e1', 'l', 'q', 1, 'hint', 'learner', 'h1', 1, 'c2', 4, 'a')`);
        for (const [seq, event, kind, result] of [
          [2, "question.opened", "question.open", { question: { id: "q", version: 1 } }],
          [3, "attempt.submitted", "question.submit", { attempt: { id: "att1" } }],
        ] as const) {
          db.run("INSERT INTO events VALUES ('l', ?, ?, ?, ?, 'a')", seq, event, kind, JSON.stringify(result));
          db.run("INSERT INTO command_receipts VALUES (?, 'l', ?, 'hash', ?, 'a')", kind, kind, JSON.stringify({ result }));
        }
      });
      expect(db.migrate(MIGRATIONS.slice(0, 12))).toEqual(["0012_observations.sql"]);
      expect(db.get("SELECT id, kind, prompt, skill_id, hints_json, topic, target_observation_id FROM questions")).toEqual({
        id: "q", kind: "diagram_selection", prompt: "Where?", skill_id: "gps.two-rings", hints_json: '["h1"]', topic: "gps", target_observation_id: null,
      });
      const expected = [{ question: { id: "q", version: 1, topic: "gps", target: null } }, { attempt: { id: "att1", answer: null } }];
      expect(db.all("SELECT result_json FROM events ORDER BY sequence").map(r => JSON.parse(String(r.result_json)))).toEqual(expected);
      expect(db.all("SELECT receipt_json FROM command_receipts ORDER BY kind").map(r => JSON.parse(String(r.receipt_json)).result)).toEqual(expected);
      expect(db.get("SELECT id, answer FROM attempts")).toEqual({ id: "att1", answer: null });
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
      expect(Number(db.get("PRAGMA foreign_keys")!.foreign_keys)).toBe(1);
      // The rebuilt table is still immutable, and still the parent of attempts and evidence.
      expect(() => db.run("UPDATE questions SET prompt = 'x'")).toThrow(/immutable/);
      expect(() => db.write(() => db.run("DELETE FROM questions"))).toThrow();
    } finally {
      db.close();
    }
  });

});
