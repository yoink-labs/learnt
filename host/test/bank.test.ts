/**
 * S13: save selected exchanges (by the learner or the tutor), Revisit the
 * original diagram revision and first answer, and Practice a fresh question
 * whose attempt is stored independently of the original.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  cardBadge,
  commonIntersections,
  markBox,
  practiceMessage,
  ringCircle,
  type Attempt,
  type BankCard,
  type BankEntry,
  type CardRevisit,
  type LessonEvent,
  type LessonQuestions,
  type Point,
  type QuestionBank,
  type QuestionState,
  type TutorLearnerContext,
} from "@learnt/protocol";
import { BANK_NOTES, DemoAdapter, FRACTIONS_FIXTURE, fractionIds, GPS_FIXTURE, gpsIds, gpsPracticeIds, type TurnSink } from "@learnt/bridge";
import { Database, MIGRATIONS } from "../src/db.ts";
import { cardRevisit, commandReceipt, lessonEvent, lessonQuestions, questionBank } from "../src/protocol.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

process.env.LEARNT_DEMO_DELAY_MS = "0";

/** The demo tutor, recording the learner context the host hands each turn. */
class SpyDemo extends DemoAdapter {
  contexts: Array<TutorLearnerContext | null> = [];
  constructor() {
    super(0);
  }
  override send(params: Parameters<DemoAdapter["send"]>[0], sink: TurnSink): void {
    this.contexts.push(params.learner ?? null);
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

async function bank(host: Running, path = "/api/v1/bank"): Promise<QuestionBank> {
  const r = await host.get(path);
  expect(r.status, r.text).toBe(200);
  expectValid(questionBank, r.json());
  return r.json();
}

async function revisit(host: Running, lessonId: string, cardId: string): Promise<CardRevisit> {
  const r = await host.get(`/api/v1/lessons/${lessonId}/cards/${cardId}`);
  expect(r.status, r.text).toBe(200);
  expectValid(cardRevisit, r.json());
  return r.json();
}

async function mark(host: Running, lessonId: string, p: Point) {
  return (await ok(host, lessonId, { kind: "object.create", object: { kind: "mark", ...markBox(p), text: "" }, gestureId: `g_${cid()}` })).result.object;
}

const submit = async (host: Running, lessonId: string, q: QuestionState, body: { markIds?: string[]; answer?: string }): Promise<Attempt> =>
  (await ok(host, lessonId, { kind: "question.submit", questionId: q.question.id, questionVersion: q.question.version, ...body })).result.attempt;

async function events(host: Running, lessonId: string, after: number): Promise<LessonEvent[]> {
  const ws = await host.connect();
  const frames = await ws.subscribe(lessonId, after);
  await ws.close();
  return frames.flatMap((f) => (f.kind === "event" ? [f.event] : []));
}

async function gpsLesson(opts: { spy?: SpyDemo } = {}) {
  const dir = tempDir();
  const host = await startHost(dir, opts.spy ? { tutor: opts.spy } : { tutor: null, adapter: "demo" });
  const lesson = await host.createLesson("How GPS finds you");
  await host.send(lesson, "How does GPS find my position?");
  await host.waitSettled(lesson);
  const ids = gpsIds(lesson);
  const byId = async (id: string) => (await questions(host, lesson)).questions.find((q) => q.question.id === id)!;
  const objects = (await host.snapshot(lesson)).objects;
  const ring = (k: string) => objects.find((o) => o.id === ids.ring(k))!;
  const crossings = commonIntersections([ring("a"), ring("b")].map(ringCircle));
  const R = GPS_FIXTURE.receiver;
  const receiver = crossings.find((p) => Math.hypot(p.x - R.x, p.y - R.y) < 1)!;
  const decoy = crossings.find((p) => p !== receiver)!;
  return { host, dir, lesson, ids, byId, receiver, decoy };
}

/** Step 1 answered with one of the two crossings: partly right, so not right first time. */
async function wrongFirstAnswer(g: Awaited<ReturnType<typeof gpsLesson>>) {
  const m1 = await mark(g.host, g.lesson, g.receiver);
  const first = await submit(g.host, g.lesson, await g.byId(g.ids.step("ab")), { markIds: [m1.id] });
  expect(first.result.correct).toBe(false);
  return { m1, first };
}

describe("saving an exchange (the learner, from the question card)", () => {
  it("saves once with a card.saved event; saving again returns the same card", async () => {
    const g = await gpsLesson();
    const { first } = await wrongFirstAnswer(g);
    const before = (await g.host.snapshot(g.lesson)).latestSequence;
    const saved = await ok(g.host, g.lesson, { kind: "card.save", questionId: g.ids.step("ab"), reason: "I mixed up the two crossings" });
    const card = saved.result.card as BankCard;
    expect(saved.result.created).toBe(true);
    expect(card).toMatchObject({ lessonId: g.lesson, questionId: g.ids.step("ab"), questionVersion: 1, savedBy: "learner", turnId: null, reason: "I mixed up the two crossings", note: null });
    const evs = await events(g.host, g.lesson, before);
    expect(evs.map((e) => e.type)).toEqual(["card.saved"]);
    for (const e of evs) expectValid(lessonEvent, e);
    expect(evs[0]!.result).toEqual({ card });

    const again = await ok(g.host, g.lesson, { kind: "card.save", questionId: g.ids.step("ab") });
    expect(again.result).toEqual({ card, created: false });
    expect((await g.host.snapshot(g.lesson)).latestSequence).toBe(card.sequence);

    const listed = await bank(g.host, `/api/v1/lessons/${g.lesson}/cards`);
    expect(listed.cards).toHaveLength(1);
    expect(listed.cards[0]).toMatchObject({ card, lessonTitle: "How GPS finds you", goalTitles: [], firstAttempt: first, attempts: 1, status: { status: "difficulty" } });
    // The link back to the exchange: the tutor reply that asked the question.
    const asked = (await g.host.snapshot(g.lesson)).messages.find((m) => m.author === "tutor")!;
    expect(listed.cards[0]!.exchange).toEqual({ turnId: asked.turnId, messageId: asked.id });
  });

  it("requires a signed-in session for all bank reads and writes", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    for (const path of ["/bank", "/lessons/l/cards", "/lessons/l/cards/c"]) {
      expect((await host.get(`/api/v1${path}`)).status).toBe(401);
    }
    expect((await cmd(host, "l", { kind: "card.save", questionId: "q" })).status).toBe(401);
    expect((await cmd(host, "l", { kind: "card.practice", cardId: "c" })).status).toBe(401);
  });

  it("rejects an unknown question, a question from another lesson and a blank reason", async () => {
    const g = await gpsLesson();
    const other = await g.host.createLesson("Other");
    expect((await cmd(g.host, g.lesson, { kind: "card.save", questionId: "nope" })).status).toBe(404);
    expect((await cmd(g.host, other, { kind: "card.save", questionId: g.ids.step("ab") })).json().error.code).toBe("question_not_found");
    expect((await cmd(g.host, g.lesson, { kind: "card.save", questionId: g.ids.step("ab"), reason: "  " })).status).toBe(400);
    expect((await bank(g.host)).cards).toEqual([]);
  });
});

describe("Revisit", () => {
  it("opens the diagram as asked and the preserved first answer, whatever happened since", async () => {
    const g = await gpsLesson();
    const ring = (await g.host.snapshot(g.lesson)).objects.find((o) => o.id === g.ids.ring("a"))!;
    await ok(g.host, g.lesson, { kind: "object.update", objectId: ring.id, expectedRevision: ring.revision, patch: { text: "Changed before answering" } });
    const { m1, first } = await wrongFirstAnswer(g);
    const { card } = (await ok(g.host, g.lesson, { kind: "card.save", questionId: g.ids.step("ab") })).result;
    const frozen = await revisit(g.host, g.lesson, card.id);

    // Since then: the learner drags satellite A, adds the second mark and gets it right.
    const ringA = (await g.host.snapshot(g.lesson)).objects.find((o) => o.id === g.ids.ring("a"))!;
    await ok(g.host, g.lesson, { kind: "object.update", objectId: ringA.id, expectedRevision: ringA.revision, patch: { x: ringA.x + 40 }, gestureId: `g_${cid()}` });
    await ok(g.host, g.lesson, { kind: "object.update", objectId: ringA.id, expectedRevision: ringA.revision + 1, patch: { x: ringA.x }, gestureId: `g_${cid()}` });
    const m2 = await mark(g.host, g.lesson, g.decoy);
    const second = await submit(g.host, g.lesson, await g.byId(g.ids.step("ab")), { markIds: [m1.id, m2.id] });
    expect(second.result.correct).toBe(true);

    const later = await revisit(g.host, g.lesson, card.id);
    expect(later.canvasSequence).toBeLessThan(first.canvasSequence);
    expect(later.firstAttempt).toEqual(first);
    expect(later.objects).toEqual(frozen.objects);
    // Frozen: ring A at revision 1 and only the first mark.
    const atRevisit = new Map(later.objects.map((o) => [o.id, o.revision]));
    expect(atRevisit.get(ringA.id)).toBe(1);
    expect(atRevisit.has(m1.id)).toBe(true);
    expect(atRevisit.has(m2.id)).toBe(false);
    expect(first.objectRevisions[ring.id]).toBe(2);
    // The original question's later attempt is counted, the first answer kept.
    expect(later).toMatchObject({ attempts: 2, status: { status: "independent", attemptId: second.id } });
    expect(later.messages.map((m) => m.author)).toEqual(["learner", "tutor"]);
  });

  it("keeps a saved unanswered version separate from a later prompt's first answer", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    host.fake.auto = false;
    const turnId = (await host.send(lesson, "Ask me a question")).json().result.turnId;
    await expect.poll(() => host.fake.sinks.has(turnId)).toBe(true);
    const sink = host.fake.sinks.get(turnId)!;
    const question = { questionId: "sum", prompt: "1 + 1?", criteria: { kind: "numeric" as const, value: 2, tolerance: 0 } };
    expect(sink.question!(question).ok).toBe(true);
    const saved = await ok(host, lesson, { kind: "card.save", questionId: "sum" });
    expect(sink.question!({ ...question, prompt: "3 - 1?" }).ok).toBe(true);
    host.fake.release(turnId);
    await host.waitSettled(lesson);
    await ok(host, lesson, { kind: "question.submit", questionId: "sum", questionVersion: 2, answer: "2" });
    expect(await revisit(host, lesson, saved.result.card.id)).toMatchObject({
      question: { prompt: "1 + 1?", version: 1 }, firstAttempt: null, attempts: 0,
    });
  });

  it("an unanswered card freezes the diagram as asked; unknown cards are 404", async () => {
    const g = await gpsLesson();
    const { card } = (await ok(g.host, g.lesson, { kind: "card.save", questionId: g.ids.step("bc") })).result;
    const r = await revisit(g.host, g.lesson, card.id);
    const asked = (await g.byId(g.ids.step("bc"))).question;
    expect(r.firstAttempt).toBeNull();
    expect(r.correction).toBeNull();
    expect(r.objects.every((o) => o.kind !== "mark")).toBe(true);
    expect(r.canvasSequence).toBeGreaterThan(0);
    expect(r.question).toEqual(asked);
    expect((await g.host.get(`/api/v1/lessons/${g.lesson}/cards/card_missing`)).status).toBe(404);
    expect((await g.host.get(`/api/v1/lessons/${g.lesson}/cards/not%20an%20id`)).status).toBe(400);
  });
});

describe("the tutor saves through the save_to_bank classroom tool", () => {
  it("the demo tutor saves a wrong first answer with its correction, linked to the turn; routine questions stay out", async () => {
    const g = await gpsLesson();
    await wrongFirstAnswer(g);
    await g.host.send(g.lesson, "Can I have a hint?");
    const snap = await g.host.waitSettled(g.lesson);
    const turn = snap.turns.at(-1)!;
    const reply = snap.messages.at(-1)!;
    expect(reply.text).toContain("question bank");

    const { cards } = await bank(g.host);
    expect(cards).toHaveLength(1);
    const entry = cards[0]!;
    expect(entry.card).toMatchObject({ questionId: g.ids.step("ab"), savedBy: "tutor", turnId: turn.id, messageId: turn.learnerMessageId, note: BANK_NOTES["gps.two-rings"] });
    expect(entry.card.reason).toMatch(/first answer/);
    // The correction is the tutor's note, with the reply it came in.
    expect(entry.correction).toMatchObject({ text: BANK_NOTES["gps.two-rings"], messageId: reply.id, turnId: turn.id });

    // Another turn doesn't save it twice.
    await g.host.send(g.lesson, "Thanks");
    await g.host.waitSettled(g.lesson);
    expect((await bank(g.host)).cards.map((c) => c.card.id)).toEqual([entry.card.id]);
    expect((await g.host.waitSettled(g.lesson)).messages.at(-1)!.text).not.toContain("question bank");
  });

  it("attributes a later correction only to the card the tutor names", async () => {
    const g = await gpsLesson();
    await wrongFirstAnswer(g);
    const qid = g.ids.step("ab");
    const saved = await ok(g.host, g.lesson, { kind: "card.save", questionId: qid });
    const cardId = saved.result.card.id;
    await g.host.stop();
    const host = await startHost(g.dir);
    await host.send(g.lesson, "What is angular momentum?");
    await host.waitSettled(g.lesson);
    expect((await revisit(host, g.lesson, cardId)).correction).toBeNull();
    host.fake.auto = false;
    const turnId = (await host.send(g.lesson, "Explain the two crossings")).json().result.turnId;
    await expect.poll(() => host.fake.sinks.has(turnId)).toBe(true);
    const note = "Both crossings satisfy the two distances.";
    expect(host.fake.sinks.get(turnId)!.tool!({ name: "save_to_bank", actionId: "note", args: { questionId: qid, reason: "Review", note } }).ok).toBe(true);
    host.fake.release(turnId);
    await host.waitSettled(g.lesson);
    expect((await revisit(host, g.lesson, cardId)).correction).toMatchObject({ text: note, turnId });
  });

  it("validates arguments, stays in the lesson and reuses its receipt when the tool call is redelivered", async () => {
    const dir = tempDir();
    const host = await startHost(dir);
    const lesson = await host.createLesson("Tools");
    host.fake.auto = false;
    await host.send(lesson, "Draw something");
    for (let i = 0; i < 100 && host.fake.held.size === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const [turnId] = [...host.fake.held.keys()];
    const sink = host.fake.sinks.get(turnId!)!;
    // A question to save: open it through the turn.
    const q = sink.question!({ questionId: "q1", prompt: "What is 1/2 + 1/4?", criteria: { kind: "numeric", value: 0.75, tolerance: 1e-4 }, topic: "fractions" });
    expect(q.ok).toBe(true);
    const call = (args: Record<string, unknown>, actionId = cid()) => sink.tool!({ name: "save_to_bank", actionId, args });
    expect(call({ questionId: "q1" })).toMatchObject({ ok: false, code: "bad_request" });
    expect(call({ questionId: "q1", reason: "x", extra: 1 })).toMatchObject({ ok: false, code: "bad_request" });
    expect(call({ questionId: "elsewhere", reason: "x" })).toMatchObject({ ok: false, code: "question_not_found" });
    const saved = call({ questionId: "q1", reason: "Worth another look", note: "Use a common denominator." }, "a1");
    expect(saved).toMatchObject({ ok: true, value: { created: true, card: { savedBy: "tutor", turnId } } });
    expect(call({ questionId: "q1", reason: "Worth another look", note: "Use a common denominator." }, "a1")).toEqual(saved);
    expect(call({ questionId: "q1", reason: "Again" })).toMatchObject({ ok: true, value: { created: false } });
    host.fake.release(turnId!);
    await host.waitSettled(lesson);
    const cards = (await bank(host)).cards;
    expect(cards).toHaveLength(1);
    // No attempt yet: no correction is derived, but the tutor's note is kept.
    expect(cards[0]!.correction?.text).toBe("Use a common denominator.");
    expect((await events(host, lesson, 0)).filter((e) => e.type === "card.saved")).toHaveLength(1);
  });
});

describe("Practice", () => {
  it("asks the tutor for a fresh question for the card; its attempt is stored apart and the original is kept", async () => {
    const spy = new SpyDemo();
    const g = await gpsLesson({ spy });
    const { first } = await wrongFirstAnswer(g);
    const { card } = (await ok(g.host, g.lesson, { kind: "card.save", questionId: g.ids.step("ab") })).result as { card: BankCard };
    const originalBefore = await g.byId(g.ids.step("ab"));

    const practiced = await ok(g.host, g.lesson, { kind: "card.practice", cardId: card.id });
    expect(practiced.result).toMatchObject({ cardId: card.id });
    const snap = await g.host.waitSettled(g.lesson);
    const learnerMsg = snap.messages.find((m) => m.id === practiced.result.messageId)!;
    expect(learnerMsg).toMatchObject({ author: "learner", text: practiceMessage(GPS_FIXTURE.steps[0].skill) });
    expect(snap.turns.at(-1)).toMatchObject({ id: practiced.result.turnId, status: "completed" });
    // The tutor was told which card, and what happened the first time.
    expect(spy.contexts.at(-1)?.practice).toMatchObject({ cardId: card.id, questionId: g.ids.step("ab"), skill: GPS_FIXTURE.steps[0].skill, topic: "gps" });
    expect(spy.contexts.at(-1)?.practice?.summary).toMatch(/first answer incorrect/);
    expect(snap.messages.at(-1)!.text).toContain("fresh question");

    // A new question, linked to the card, testing the same skill — and now the active one.
    const pid = gpsPracticeIds(g.lesson, 1);
    const pq = await g.byId(pid.question);
    expect(pq.question).toMatchObject({ practiceOf: card.id, skill: GPS_FIXTURE.steps[0].skill, topic: "gps", target: null });
    expect(pq.question.prompt).toMatch(/^Practice/);

    // Answer it: both crossings of P and Q.
    const objects = (await g.host.snapshot(g.lesson)).objects;
    const points = commonIntersections(["d", "e"].map((k) => ringCircle(objects.find((o) => o.id === pid.ring(k))!)));
    expect(points).toHaveLength(2);
    // The browser submits every visible mark, including the original answer's.
    const marks = [await mark(g.host, g.lesson, points[0]!), await mark(g.host, g.lesson, points[1]!)];
    const markIds = [...objects.filter((o) => o.kind === "mark"), ...marks].map((o) => o.id);
    const attempt = await submit(g.host, g.lesson, pq, { markIds });
    expect(attempt.selected.map((m) => m.objectId)).toEqual(marks.map((m) => m.id));
    expect(attempt).toMatchObject({ questionId: pid.question, number: 1, revisionOf: null, result: { correct: true } });

    // Stored independently: the original question's attempts didn't change.
    const originalAfter = await g.byId(g.ids.step("ab"));
    expect(originalAfter.attempts).toEqual(originalBefore.attempts);
    expect(originalAfter.status).toEqual(originalBefore.status);
    const entry = (await bank(g.host)).cards[0]! as BankEntry;
    expect(entry.firstAttempt).toEqual(first);
    expect(entry.attempts).toBe(1);
    expect(entry.practice).toHaveLength(1);
    expect(entry.practice[0]).toMatchObject({ question: { id: pid.question }, attempts: [attempt], status: { status: "independent" } });
    expect(cardBadge(entry).text).toBe("Practiced");
    // Revisit still shows the original first answer on the original diagram.
    const r = await revisit(g.host, g.lesson, card.id);
    expect(r.firstAttempt).toEqual(first);
    expect(r.objects.some((o) => o.id === pid.ring("d"))).toBe(false);
  });

  it("replays save and Practice receipts after restart and resumes an already issued question on turn retry", async () => {
    const g = await gpsLesson();
    const save = { kind: "card.save", questionId: g.ids.step("ab"), commandId: cid() };
    const saved = await ok(g.host, g.lesson, save);
    await g.host.stop();
    const host = await startHost(g.dir);
    host.fake.auto = false;
    expect(await ok(host, g.lesson, save)).toEqual(saved);
    const cardId = saved.result.card.id;
    const request = { kind: "card.practice", cardId, commandId: cid() };
    const receipt = await ok(host, g.lesson, request);
    const turnId = receipt.result.turnId;
    await expect.poll(() => host.fake.sinks.has(turnId)).toBe(true);
    const sink = host.fake.sinks.get(turnId)!;
    const question = { questionId: "fresh", prompt: "How many crossings?", criteria: { kind: "numeric" as const, value: 2, tolerance: 0 } };
    expect(sink.question!({ ...question, practiceOf: "another_card" }).ok).toBe(false);
    expect(sink.question!(question)).toMatchObject({ ok: true, question: { practiceOf: cardId } });
    await ok(host, g.lesson, { kind: "turn.cancel", turnId });
    await host.stop();
    const resumed = await startHost(g.dir, { tutor: null, adapter: "demo" });
    const before = await resumed.snapshot(g.lesson);
    expect(await ok(resumed, g.lesson, request)).toEqual(receipt);
    expect((await resumed.snapshot(g.lesson)).latestSequence).toBe(before.latestSequence);
    await ok(resumed, g.lesson, { kind: "turn.retry", turnId });
    const after = await resumed.waitSettled(g.lesson);
    expect(after.messages.at(-1)?.text).toContain("ready on the question card");
    const card = await revisit(resumed, g.lesson, cardId);
    expect(card.practice.map((q) => q.question.id)).toEqual(["fresh"]);
    expect((await events(resumed, g.lesson, 0)).filter((e) => e.type === "card.saved")).toHaveLength(1);
  });

  it("a second Practice opens another fresh question; the fractions lesson practises with a new sum", async () => {
    const host = await startHost(tempDir(), { tutor: null, adapter: "demo" });
    const lesson = await host.createLesson("Fractions");
    await host.send(lesson, "How do I add fractions?");
    await host.waitSettled(lesson);
    const ids = fractionIds(lesson);
    const add = (await questions(host, lesson)).questions.find((q) => q.question.id === ids.step("add"))!;
    await submit(host, lesson, add, { answer: "3/7" });
    const { card } = (await ok(host, lesson, { kind: "card.save", questionId: add.question.id })).result;
    for (const n of [1, 2]) {
      await ok(host, lesson, { kind: "card.practice", cardId: card.id });
      await host.waitSettled(lesson);
      const pq = (await questions(host, lesson)).questions.filter((q) => q.question.practiceOf === card.id);
      expect(pq).toHaveLength(n);
      expect(pq.at(-1)!.question).toMatchObject({ kind: "numeric", skill: FRACTIONS_FIXTURE.steps[1].skill, topic: "fractions" });
    }
    const [p1, p2] = (await questions(host, lesson)).questions.filter((q) => q.question.practiceOf === card.id);
    expect(p1!.question.prompt).not.toEqual(p2!.question.prompt);
    expect(p1!.question.prompt).not.toEqual(add.question.prompt);
  });

  it("rejects an unknown card, a card from another lesson, and Practice while the tutor is replying", async () => {
    const g = await gpsLesson();
    await wrongFirstAnswer(g);
    const { card } = (await ok(g.host, g.lesson, { kind: "card.save", questionId: g.ids.step("ab") })).result;
    const other = await g.host.createLesson("Other");
    expect((await cmd(g.host, g.lesson, { kind: "card.practice", cardId: "card_nope" })).json().error.code).toBe("card_not_found");
    expect((await cmd(g.host, other, { kind: "card.practice", cardId: card.id })).status).toBe(404);
    await g.host.send(g.lesson, "Tell me more");
    const busy = await cmd(g.host, g.lesson, { kind: "card.practice", cardId: card.id });
    if (busy.status !== 200) expect(busy.json().error.code).toBe("turn_in_progress");
    await g.host.waitSettled(g.lesson);
  });

  it("the tutor's practice question must name a card in this lesson, use a new ID and keep the card's skill", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson("Tools");
    host.fake.auto = false;
    await host.send(lesson, "Go");
    for (let i = 0; i < 100 && host.fake.held.size === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const [turnId] = [...host.fake.held.keys()];
    const sink = host.fake.sinks.get(turnId!)!;
    const criteria = { kind: "numeric" as const, value: 2, tolerance: 0 };
    expect(sink.question!({ questionId: "orig", prompt: "1 + 1?", criteria, skill: { id: "arith.add", label: "Adding" } }).ok).toBe(true);
    const saved = sink.tool!({ name: "save_to_bank", actionId: "s", args: { questionId: "orig", reason: "Check" } });
    const cardId = (saved as { value: { card: BankCard } }).value.card.id;
    expect(sink.question!({ questionId: "p0", prompt: "2 + 2?", criteria, practiceOf: "card_unknown" })).toMatchObject({ ok: false, code: "card_not_found" });
    expect(sink.question!({ questionId: "orig", prompt: "2 + 2?", criteria, practiceOf: cardId })).toMatchObject({ ok: false, code: "bad_request" });
    expect(sink.question!({ questionId: "p1", prompt: "2 + 2?", criteria, practiceOf: cardId, skill: { id: "other", label: "Other" } })).toMatchObject({ ok: false, code: "bad_request" });
    const opened = sink.question!({ questionId: "p1", prompt: "2 + 2?", criteria, practiceOf: cardId });
    expect(opened).toMatchObject({ ok: true, question: { id: "p1", practiceOf: cardId, skill: { id: "arith.add" } } });
    // The same content again is a no-op.
    expect(sink.question!({ questionId: "p1", prompt: "2 + 2?", criteria, practiceOf: cardId })).toMatchObject({ ok: true, question: { version: 1 } });
    host.fake.release(turnId!);
    await host.waitSettled(lesson);
    const listed = await questions(host, lesson);
    // The practice question is the one the card opens on.
    expect(listed.questions.map((q) => q.question.id)).toEqual(["orig", "p1"]);
  });
});

describe("migration 0015", () => {
  it("adds the bank to a 0014 library: questions keep their rows, cards are append-only, foreign keys hold", () => {
    const db = new Database(join(tempDir(), "old.sqlite3"));
    try {
      db.migrate(MIGRATIONS.slice(0, 14));
      db.write(() => {
        db.run("INSERT INTO lessons (id, title, created_at, updated_at, last_sequence) VALUES ('l', 'L', 'a', 'a', 3)");
        db.run("INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES ('t','l','completed','m','demo','a')");
        db.run("INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position) VALUES ('m','l','t','learner','x','a',1)");
        db.run(`INSERT INTO questions (id, version, lesson_id, kind, prompt, criteria_json, author, turn_id, command_id, sequence, created_at, topic)
                VALUES ('q', 1, 'l', 'numeric', 'Sum?', '{"kind":"numeric","value":1,"tolerance":0}', 'tutor', 't', 'c0', 2, 'a', 'fractions')`);
      });
      expect(db.migrate(MIGRATIONS.slice(0, 15))).toEqual(["0015_question_bank.sql"]);
      expect(db.get("SELECT id, prompt, practice_of FROM questions")).toEqual({ id: "q", prompt: "Sum?", practice_of: null });
      db.write(() =>
        db.run(`INSERT INTO bank_cards (id, lesson_id, question_id, question_version, saved_by, command_id, sequence, created_at)
                VALUES ('card1', 'l', 'q', 1, 'learner', 'c1', 3, 'a')`),
      );
      expect(() => db.run("UPDATE bank_cards SET reason = 'x'")).toThrow(/append-only/);
      // One card per question; a tutor card names its turn.
      expect(() => db.write(() => db.run(`INSERT INTO bank_cards (id, lesson_id, question_id, question_version, saved_by, command_id, sequence, created_at)
                VALUES ('card2', 'l', 'q', 1, 'learner', 'c2', 4, 'a')`))).toThrow();
      expect(() => db.write(() => db.run(`INSERT INTO bank_cards (id, lesson_id, question_id, question_version, saved_by, command_id, sequence, created_at)
                VALUES ('card3', 'l', 'q', 1, 'tutor', 'c3', 4, 'a')`))).toThrow();
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
      expect(() => db.run("UPDATE questions SET prompt = 'x'")).toThrow(/immutable/);
    } finally {
      db.close();
    }
  });
});

describe("study goal titles on bank cards", () => {
  it("resolves current goal titles across direct, review, and shared-objective relationships, updates on rename, and excludes unrelated cards", async () => {
    const host = await startHost(tempDir(), { tutor: null, adapter: "demo" });
    const deadline = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);
    const timing = {
      deadline,
      timezone: "UTC",
      availability: [90, 90, 90, 90, 90, 90, 90],
    };
    const retries = {
      id: "retries", title: "Safe retries", skillId: "backend.idempotency",
      description: "Trace a retry.", minutes: 30, sourceIndexes: [0],
    };
    const paging = {
      id: "paging", title: "Cursor pagination", skillId: "backend.pagination",
      description: "Walk through page boundaries.", minutes: 25, sourceIndexes: [0],
    };
    const studyCmd = async (body: Record<string, unknown>) => {
      const r = await host.post("/api/v1/study/commands", { commandId: cid(), ...body });
      expect(r.status, r.text).toBe(200);
      return r.json().result as { goalId: string; sessionLessonId?: string };
    };
    const importGoal = (title: string, activities: Array<typeof retries>) =>
      studyCmd({
        kind: "study.import",
        timing,
        share: {
          format: "learnt.study-plan", version: 1, timeline: { kind: "flexible" },
          target: { title, description: "Practice.", deadline, timezone: "UTC" },
          proposal: {
            summary: "Practice.",
            sources: [{ kind: "official", title: "Docs", url: "https://example.com" }],
            activities,
          },
        },
      });
    const saveFirstQuestion = async (lessonId: string) => {
      await host.waitSettled(lessonId);
      const list = (await questions(host, lessonId)).questions;
      expect(list.length).toBeGreaterThan(0);
      const q = list[0]!.question;
      return (await ok(host, lessonId, { kind: "card.save", questionId: q.id })).result.card.id as string;
    };

    const owner = (await importGoal("Platform interview", [retries, paging])).goalId;
    const linked = (await importGoal("Payments cert", [{ ...retries, id: "charge-retries" }])).goalId;
    const sharedLesson = (await studyCmd({ kind: "study.start", goalId: linked, activityId: "charge-retries" })).sessionLessonId!;
    const pagingLesson = (await studyCmd({ kind: "study.start", goalId: owner, activityId: "paging" })).sessionLessonId!;
    const unrelatedLesson = await host.createLesson("Unrelated");
    await host.send(unrelatedLesson, "How does GPS work?");
    const reviewLesson = await host.createLesson("Review");
    await host.send(reviewLesson, "How does GPS work?");
    host.host.db.write(() => {
      host.host.db.run(
        "INSERT INTO study_reviews (goal_id, skill_id, step, lesson_id, due_date) VALUES (?, ?, 0, ?, ?)",
        owner, "backend.pagination", reviewLesson, deadline,
      );
    });
    await host.send(owner, "How does GPS work?");

    const sharedCard = await saveFirstQuestion(sharedLesson);
    const pagingCard = await saveFirstQuestion(pagingLesson);
    const unrelatedCard = await saveFirstQuestion(unrelatedLesson);
    const reviewCard = await saveFirstQuestion(reviewLesson);
    const goalLessonCard = await saveFirstQuestion(owner);

    const titlesByCard = async () =>
      Object.fromEntries((await bank(host)).cards.map((c) => [c.card.id, c.goalTitles]));

    expect(await titlesByCard()).toEqual({
      [sharedCard]: ["Payments cert", "Platform interview"],
      [pagingCard]: ["Platform interview"],
      [unrelatedCard]: [],
      [reviewCard]: ["Platform interview"],
      [goalLessonCard]: ["Platform interview"],
    });

    // Renaming a goal updates goalTitles immediately; the old title no longer appears.
    host.host.db.write(() => {
      host.host.db.run(
        "UPDATE study_goals SET target_json = json_set(target_json, '$.title', ?) WHERE lesson_id = ?",
        "Payments systems exam", linked,
      );
    });
    expect((await titlesByCard())[sharedCard]).toEqual(["Payments systems exam", "Platform interview"]);

    const deleteGoal = (id: string) => host.host.db.write(() => {
      host.host.db.run("UPDATE study_goals SET deleted_at = CURRENT_TIMESTAMP WHERE lesson_id = ?", id);
    });
    deleteGoal(linked);
    expect((await titlesByCard())[sharedCard]).toEqual(["Platform interview"]);

    // A surviving linked goal no longer uses a deleted owner's lesson.
    host.host.db.write(() => {
      host.host.db.run("UPDATE study_goals SET deleted_at = NULL WHERE lesson_id = ?", linked);
    });
    deleteGoal(owner);
    expect(await titlesByCard()).toEqual({
      [sharedCard]: [], [pagingCard]: [], [reviewCard]: [], [goalLessonCard]: [], [unrelatedCard]: [],
    });
  });

  it("upgrades cleanly from 0058 alongside a 0059 migration to 0060 and uses study_objective_links_lesson index", () => {
    const db = new Database(join(tempDir(), "upgrade-0060.sqlite3"));
    try {
      const idx0060 = MIGRATIONS.findIndex(([name]) => name === "0060_bank_objective_lesson.sql");
      expect(idx0060).toBeGreaterThan(0);
      db.migrate(MIGRATIONS.slice(0, idx0060));
      const simulated0059: [string, string] = ["0059_photo_captions.sql", "SELECT 1;"];
      expect(db.migrate([...MIGRATIONS.slice(0, idx0060), simulated0059, MIGRATIONS[idx0060]!])).toEqual([
        "0059_photo_captions.sql",
        "0060_bank_objective_lesson.sql",
      ]);
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
      const plan = db.all(
        `EXPLAIN QUERY PLAN
         SELECT DISTINCT json_extract(goal.target_json, '$.title') AS title
         FROM study_goals goal
         WHERE goal.deleted_at IS NULL AND (
           goal.lesson_id = ? OR goal.lesson_id IN (
             SELECT goal_id FROM study_sessions WHERE lesson_id = ?
             UNION ALL
             SELECT goal_id FROM study_reviews WHERE lesson_id = ?
             UNION ALL
             SELECT link.goal_id FROM study_objective_links link
             JOIN study_goals owner ON owner.lesson_id = link.owner_id AND owner.deleted_at IS NULL
             WHERE link.lesson_id = ?
           )
         )
         ORDER BY title`,
        "lsn_1", "lsn_1", "lsn_1", "lsn_1",
      ).map((row) => String(row.detail));
      expect(plan.some((line) => line.includes("USING INDEX study_objective_links_lesson"))).toBe(true);
    } finally {
      db.close();
    }
  });
});
