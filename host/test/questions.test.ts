/** S10: GPS distance rings, candidate marks, questions and attempts pinned to the exact canvas revision. */
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  commonIntersections,
  markBox,
  ringCircle,
  type Attempt,
  type CanvasHistory,
  type CanvasObject,
  type LessonQuestions,
  type Point,
  type ServerFrame,
} from "@learnt/protocol";
import { GPS_FIXTURE, gpsIds } from "@learnt/bridge";
import { backupLibrary } from "../src/backup.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { attempt as attemptCheck, commandReceipt, lessonEvent, lessonQuestions } from "../src/protocol.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

process.env.LEARNT_DEMO_DELAY_MS = "0";

function cmd(host: Running, lessonId: string, body: Record<string, unknown>) {
  return host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), ...body });
}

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

async function history(host: Running, lessonId: string): Promise<CanvasHistory> {
  return (await host.get(`/api/v1/lessons/${lessonId}/history`)).json();
}

async function mark(host: Running, lessonId: string, p: Point, gestureId = `g_${cid()}`): Promise<CanvasObject> {
  return (await ok(host, lessonId, { kind: "object.create", object: { kind: "mark", ...markBox(p), text: "" }, gestureId })).result.object;
}

const live = async (host: Running, lessonId: string) => (await host.snapshot(lessonId)).objects;

/** Start the GPS lesson the way a learner does: ask the demo tutor about GPS. */
async function gpsLesson(dir = tempDir()) {
  const host = await startHost(dir, { tutor: null, adapter: "demo" });
  const lesson = await host.createLesson("GPS");
  await host.send(lesson, "How does GPS find my position?");
  await host.waitSettled(lesson);
  return { host, lesson, dir, ids: gpsIds(lesson) };
}

describe("the GPS lesson fixture (demo tutor)", () => {
  it("keeps the exact submitted geometry when undo removes the tutor's live rings", async () => {
    const { host, lesson, ids } = await gpsLesson();
    const candidate = await mark(host, lesson, GPS_FIXTURE.receiver);
    const { attempt } = (await ok(host, lesson, {
      kind: "question.submit", questionId: ids.question, questionVersion: 1, markIds: [candidate.id],
    })).result;
    const route = `/api/v1/lessons/${lesson}/attempts/${attempt.id}`;
    const submitted = (await host.get(route)).json();
    expect(submitted.objects.filter((o: CanvasObject) => o.kind === "ring")).toHaveLength(3);
    const gestureId = (await history(host, lesson)).steps.find((step) => step.author === "tutor")!.gestureId;
    const preview = await host.get(`/api/v1/lessons/${lesson}/history/tutor-undo?gestureId=${encodeURIComponent(gestureId)}`);
    expect(preview.status, preview.text).toBe(200);
    await ok(host, lesson, { kind: "canvas.undo_tutor", gestureId, previewToken: preview.json().previewToken });
    expect(await live(host, lesson)).toEqual([candidate]);
    expect((await host.get(route)).json()).toEqual(submitted);
  });

  it("draws three labelled rings and asks one question, deterministically", async () => {
    const { host, lesson, ids } = await gpsLesson();
    const objects = await live(host, lesson);
    const rings = objects.filter((o) => o.kind === "ring");
    expect(rings.map((o) => [o.id, o.text, o.createdBy])).toEqual(
      GPS_FIXTURE.rings.map((r) => [ids.ring(r.key), r.name, "tutor"]),
    );
    // Labels state the distance each radius represents and are attached to their ring.
    expect(objects.filter((o) => o.anchorId).map((o) => [o.anchorId, o.text])).toEqual([
      [ids.ring("a"), "$r_A = 15{,}000\\,\\text{km}$"],
      [ids.ring("b"), "$r_B = 12{,}500\\,\\text{km}$"],
      [ids.ring("c"), "$r_C = 10{,}000\\,\\text{km}$"],
    ]);
    // The distance labels are math (S43): rendered by the math renderer and found by equation search.
    const found = (await host.get(`/api/v1/lessons/${lesson}/equations?q=${encodeURIComponent("$r_B = 12{,}500\\,\\text{km}$")}`)).json();
    expect(found.matches).toEqual([{ kind: "canvas", id: ids.label("b"), latex: "r_B = 12{,}500\\,\\text{km}", display: false }]);
    // Their geometry is the fixture: all three rings meet only at the receiver.
    const fix = commonIntersections(rings.map(ringCircle), 1e-6);
    expect(fix).toHaveLength(1);
    expect(fix[0]!.x).toBeCloseTo(GPS_FIXTURE.receiver.x, 6);
    expect(fix[0]!.y).toBeCloseTo(GPS_FIXTURE.receiver.y, 6);

    const q = await questions(host, lesson);
    // Three steps (S11): where A and B cross, the receiver (S10's question), and an optional bonus.
    expect(q.questions.map((x) => x.question.id)).toEqual(["ab", "receiver", "bc"].map(ids.step));
    expect(q.questions.find((x) => x.question.id === ids.question)).toMatchObject({
      question: {
        id: ids.question,
        version: 1,
        kind: "diagram_selection",
        prompt: GPS_FIXTURE.prompt,
        author: "tutor",
        criteria: { kind: "ring_intersection", ringIds: ["a", "b", "c"].map(ids.ring), tolerance: GPS_FIXTURE.tolerance },
      },
      attempts: [],
    });
    // The whole setup is one tutor history step; asking about GPS again changes nothing.
    expect((await history(host, lesson)).steps.map((s) => s.author)).toEqual(["tutor"]);
    await host.send(lesson, "Tell me about GPS satellites again");
    await host.waitSettled(lesson);
    expect(await live(host, lesson)).toHaveLength(6);
    expect((await questions(host, lesson)).questions.find((x) => x.question.id === ids.question)!.question.version).toBe(1);
  });

  it("whole flow: drag, undo, mark, check, edit again, reopen the exact submitted revision, restart", async () => {
    const { host, lesson, ids, dir } = await gpsLesson();
    const ws = await host.connect();
    await ws.subscribe(lesson, (await host.snapshot(lesson)).latestSequence);
    const R = GPS_FIXTURE.receiver;
    const ringC = (await live(host, lesson)).find((o) => o.id === ids.ring("c"))!;

    // Drag satellite C (one gesture of several moves): the rings stop sharing a point.
    const g = "g_drag_c";
    await ok(host, lesson, { kind: "object.update", objectId: ringC.id, expectedRevision: 1, patch: { x: ringC.x + 20 }, gestureId: g });
    await ok(host, lesson, { kind: "object.update", objectId: ringC.id, expectedRevision: 2, patch: { x: ringC.x + 60, y: ringC.y - 10 }, gestureId: g });
    let rings = (await live(host, lesson)).filter((o) => o.kind === "ring");
    expect(commonIntersections(rings.map(ringCircle), 1)).toEqual([]);
    const h = await history(host, lesson);
    expect(h.steps.at(-1)).toMatchObject({ gestureId: g, summary: "Moved Satellite C's center" });
    // Draft manipulations are experiments: Undo reverts the whole drag in one step.
    await ok(host, lesson, { kind: "canvas.undo", expectedGestureId: g });
    rings = (await live(host, lesson)).filter((o) => o.kind === "ring");
    expect(rings.find((o) => o.id === ringC.id)).toMatchObject({ x: ringC.x, y: ringC.y, revision: 4 });

    // Mark the fix and a decoy where only A and B cross.
    const decoy = commonIntersections(rings.filter((o) => o.id !== ringC.id).map(ringCircle)).find((p) => Math.hypot(p.x - R.x, p.y - R.y) > 1)!;
    const m1 = await mark(host, lesson, { x: R.x + 3, y: R.y - 2 });
    const m2 = await mark(host, lesson, decoy);
    expect((await history(host, lesson)).steps.at(-1)!.summary).toBe("Marked a candidate");

    const question = (await questions(host, lesson)).questions.find((x) => x.question.id === ids.question)!.question;
    const omitted = await cmd(host, lesson, { kind: "question.submit", questionId: question.id, questionVersion: 1, markIds: [m1.id] });
    expect([omitted.status, omitted.json().error.code]).toEqual([409, "marks_changed"]);

    // Check my answer #1: partial. One attempt, graded by the host.
    const q = (await questions(host, lesson)).questions.find((x) => x.question.id === ids.question)!.question;
    const submit1 = { commandId: cid(), kind: "question.submit", questionId: q.id, questionVersion: q.version, markIds: [m1.id, m2.id] };
    const expectedRevisions = Object.fromEntries((await live(host, lesson)).map((o) => [o.id, o.revision]));
    const staleCanvas = await cmd(host, lesson, { ...submit1, expectedRevisions: { ...expectedRevisions, [ringC.id]: 1 } });
    expect([staleCanvas.status, staleCanvas.json().error.code]).toEqual([409, "canvas_changed"]);
    const before1 = (await host.snapshot(lesson)).latestSequence;
    const r1 = await host.post(`/api/v1/lessons/${lesson}/commands`, submit1);
    expect(r1.status, r1.text).toBe(200);
    const a1: Attempt = r1.json().result.attempt;
    expectValid(attemptCheck, a1);
    expect(a1).toMatchObject({ number: 1, questionVersion: 1, canvasSequence: before1, assistance: [] });
    expect(r1.json().sequence).toBe(before1 + 1);
    expect(a1.result).toMatchObject({ status: "partial", correct: false, found: 1, extra: 1, marks: [true, false] });
    expect(a1.selected.map((s) => [s.objectId, s.revision, s.x, s.y])).toEqual([
      [m1.id, 1, R.x + 3, R.y - 2],
      [m2.id, 1, decoy.x, decoy.y],
    ]);

    // Idempotent: the same command again returns the same receipt and records nothing.
    expect(a1.objectRevisions).toEqual(expectedRevisions);
    const again = await host.post(`/api/v1/lessons/${lesson}/commands`, submit1);
    expect(again.json()).toEqual(r1.json());
    expect((await questions(host, lesson)).questions.find((x) => x.question.id === ids.question)!.attempts).toHaveLength(1);
    // The same ID with different content is refused.
    const reused = await host.post(`/api/v1/lessons/${lesson}/commands`, { ...submit1, markIds: [m1.id] });
    expect(reused.status).toBe(409);
    expect(reused.json().error.code).toBe("command_id_reused");

    // Revise: remove the decoy, check again → correct, with the earlier feedback recorded as help seen.
    await ok(host, lesson, { kind: "object.delete", objectId: m2.id, expectedRevision: 1, gestureId: "g_remove" });
    const a2: Attempt = (await ok(host, lesson, { kind: "question.submit", questionId: q.id, questionVersion: 1, markIds: [m1.id] })).result.attempt;
    expect(a2).toMatchObject({ number: 2, result: { status: "correct", correct: true }, assistance: [{ kind: "feedback", attemptId: a1.id, status: "partial" }] });
    const submitted = await live(host, lesson);
    expect(a2.objectRevisions).toEqual(Object.fromEntries(submitted.map((o) => [o.id, o.revision])));

    // Edit again after submitting: new revisions, the attempt doesn't change.
    const ringA = submitted.find((o) => o.id === ids.ring("a"))!;
    await ok(host, lesson, { kind: "object.update", objectId: ringA.id, expectedRevision: ringA.revision, patch: { x: ringA.x - 40 }, gestureId: "g_after" });
    await ok(host, lesson, { kind: "object.update", objectId: m1.id, expectedRevision: 1, patch: { x: m1.x + 70 }, gestureId: "g_after2" });
    const m3 = await mark(host, lesson, { x: 10, y: 10 });
    const after = await live(host, lesson);
    expect(after.find((o) => o.id === ringA.id)!.revision).toBe(ringA.revision + 1);

    // Reopen attempt 2: the exact submitted geometry and marks, at their submitted revisions.
    const reopened = await host.get(`/api/v1/lessons/${lesson}/attempts/${a2.id}`);
    expect(reopened.status, reopened.text).toBe(200);
    const body = reopened.json() as { attempt: Attempt; objects: CanvasObject[] };
    expect(body.attempt).toEqual(a2);
    expect(body.objects.map(strip)).toEqual(submitted.map(strip));
    expect(Object.fromEntries(body.objects.map((o) => [o.id, o.revision]))).toEqual(a2.objectRevisions);
    expect(body.objects.find((o) => o.id === m3.id)).toBeUndefined();
    // …which is the S08 history version at the attempt's canvas sequence.
    const atSeq = (await host.get(`/api/v1/lessons/${lesson}/canvas?atSequence=${a2.canvasSequence}`)).json().objects;
    expect(atSeq).toEqual(body.objects);
    // Attempt 1 still shows its decoy mark.
    const first = (await host.get(`/api/v1/lessons/${lesson}/attempts/${a1.id}`)).json();
    // Objects created in the same second sort by ID, so compare as a set.
    expect(first.objects.filter((o: CanvasObject) => o.kind === "mark").map((o: CanvasObject) => o.id).sort()).toEqual([m1.id, m2.id].sort());

    // Events: attempt.submitted is a sequenced lesson event, validated.
    const events: ServerFrame[] = [];
    for (let i = 0; i < 40; i++) {
      const f = await ws.next();
      events.push(f);
      if (f.kind === "event" && f.event.type === "attempt.submitted" && f.event.result.attempt.id === a2.id) break;
    }
    const submittedEvents = events.filter((f) => f.kind === "event" && f.event.type === "attempt.submitted");
    expect(submittedEvents).toHaveLength(2);
    for (const f of submittedEvents) if (f.kind === "event") expectValid(lessonEvent, f.event);
    await ws.close();

    // Resume: after a restart the attempts, the working diagram and the reopened version are unchanged.
    const working = await live(host, lesson);
    const listed = await questions(host, lesson);
    await host.stop();
    const restarted = await startHost(dir, { tutor: null, adapter: "demo" });
    expect(await live(restarted, lesson)).toEqual(working);
    expect(await questions(restarted, lesson)).toEqual(listed);
    expect((await restarted.get(`/api/v1/lessons/${lesson}/attempts/${a2.id}`)).json().objects).toEqual(body.objects);
    // A retried pre-restart submit still returns its first receipt.
    expect((await restarted.post(`/api/v1/lessons/${lesson}/commands`, submit1)).json()).toEqual(r1.json());
  });

  it("replays an unacknowledged submission once and restores its historical diagram from a separate backup", async () => {
    const { host, lesson, ids } = await gpsLesson();
    const candidate = await mark(host, lesson, GPS_FIXTURE.receiver);
    const commands = `/api/v1/lessons/${lesson}/commands`;
    const before = await host.snapshot(lesson);
    const submission = {
      commandId: cid(), kind: "question.submit", questionId: ids.question, questionVersion: 1,
      markIds: [candidate.id], expectedRevisions: Object.fromEntries(before.objects.map((o) => [o.id, o.revision])),
    };

    const initialFeed = await host.connect();
    await initialFeed.subscribe(lesson, before.latestSequence);
    await initialFeed.close();
    // The write reaches the host while the feed is disconnected. The retrying client never uses its HTTP receipt.
    expect((await host.post(commands, submission)).status).toBe(200);

    const recoveredFeed = await host.connect();
    const replay = await recoveredFeed.subscribe(lesson, before.latestSequence);
    const receipt = (await host.post(commands, submission)).json();
    const attempt: Attempt = receipt.result.attempt;
    expect(replay).toEqual([
      expect.objectContaining({ kind: "event", event: expect.objectContaining({
        type: "attempt.submitted", commandId: submission.commandId, sequence: receipt.sequence,
        result: { attempt },
      }) }),
      expect.objectContaining({ kind: "subscribed" }),
    ]);
    expect((await host.snapshot(lesson)).latestSequence).toBe(receipt.sequence);
    expect((await questions(host, lesson)).questions.find((q) => q.question.id === ids.question)?.attempts).toEqual([attempt]);
    await recoveredFeed.close();

    await ok(host, lesson, {
      kind: "object.update", objectId: candidate.id, expectedRevision: candidate.revision,
      patch: { x: candidate.x + 40 }, gestureId: "g_after_backup_attempt",
    });
    const destination = join(tempDir(), "restored");
    await backupLibrary(host.host.settings, destination);
    const restored = await startHost(destination, { tutor: null, adapter: "demo" });
    const historical = await restored.get(`/api/v1/lessons/${lesson}/attempts/${attempt.id}`);
    expect(historical.status, historical.text).toBe(200);
    expect(historical.json()).toMatchObject({ attempt, objects: before.objects, question: { id: ids.question, version: 1 } });
    expect((await restored.snapshot(lesson)).objects.find((o) => o.id === candidate.id)).toMatchObject({
      x: candidate.x + 40, revision: candidate.revision + 1,
    });
  });
});

/** Fields that describe the drawn geometry (updatedAt differs only by clock). */
const strip = (o: CanvasObject) => ({ id: o.id, kind: o.kind, x: o.x, y: o.y, width: o.width, height: o.height, text: o.text, anchorId: o.anchorId, revision: o.revision });

describe("rings, marks and question rules", () => {
  it("a ring's box must be square; marks and rings take labels", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const bad = await cmd(host, lesson, { kind: "object.create", object: { kind: "ring", x: 0, y: 0, width: 100, height: 90 } });
    expect(bad.status).toBe(400);
    const ring = (await ok(host, lesson, { kind: "object.create", objectId: "r1", object: { kind: "ring", x: 0, y: 0, width: 100, height: 100, text: "A" } })).result.object;
    expect(ring).toMatchObject({ kind: "ring", width: 100, height: 100 });
    const squash = await cmd(host, lesson, { kind: "object.update", objectId: "r1", expectedRevision: 1, patch: { width: 120 } });
    expect(squash.status).toBe(400);
    await ok(host, lesson, { kind: "object.update", objectId: "r1", expectedRevision: 1, patch: { width: 120, height: 120 } });
    await ok(host, lesson, { kind: "object.create", object: { kind: "text", anchorId: "r1", x: 10, y: -30, width: 100, height: 30, text: "r" } });
    await mark(host, lesson, { x: 5, y: 5 });
  });

  it("rolls back the attempt and event together when saving its receipt fails", async () => {
    const { host, lesson, ids } = await gpsLesson();
    const q = (await questions(host, lesson)).questions.find((x) => x.question.id === ids.question)!.question;
    const submit = { commandId: cid(), kind: "question.submit" as const, questionId: q.id, questionVersion: 1, markIds: [] };
    const before = await host.snapshot(lesson);
    const db = host.host.db;
    db.run("CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON command_receipts BEGIN SELECT RAISE(ABORT, 'receipt failed'); END");
    expect(() => host.host.questions.apply(lesson, submit, { author: "learner" })).toThrow(/receipt failed/);
    expect(await host.snapshot(lesson)).toEqual(before);
    expect((await questions(host, lesson)).questions.find((x) => x.question.id === ids.question)!.attempts).toEqual([]);
    db.run("DROP TRIGGER fail_receipt");
    expect((await cmd(host, lesson, submit)).json().result.attempt.number).toBe(1);
  });

  it("only the tutor asks; the learner submits live marks for the latest version", async () => {
    const { host, lesson, ids } = await gpsLesson();
    const q = (await questions(host, lesson)).questions.find((x) => x.question.id === ids.question)!.question;
    const open = await cmd(host, lesson, { kind: "question.open", questionId: "mine", prompt: "?", criteria: q.criteria });
    expect(open.status).toBe(403);

    const notMark = await cmd(host, lesson, { kind: "question.submit", questionId: q.id, questionVersion: 1, markIds: [ids.ring("a")] });
    expect([notMark.status, notMark.json().error.code]).toEqual([409, "not_a_mark"]);
    const missing = await cmd(host, lesson, { kind: "question.submit", questionId: q.id, questionVersion: 1, markIds: ["nope"] });
    expect(missing.status).toBe(404);
    const unknown = await cmd(host, lesson, { kind: "question.submit", questionId: "nope", questionVersion: 1, markIds: [] });
    expect([unknown.status, unknown.json().error.code]).toEqual([404, "question_not_found"]);
    const dup = await cmd(host, lesson, { kind: "question.submit", questionId: q.id, questionVersion: 1, markIds: ["x", "x"] });
    expect(dup.status).toBe(400);

    // A submission with no marks is a valid (incorrect) attempt: an explicit answer, not a skip.
    const empty = (await ok(host, lesson, { kind: "question.submit", questionId: q.id, questionVersion: 1, markIds: [] })).result.attempt;
    expect(empty.result.status).toBe("incorrect");

    // The tutor revises the prompt: a new version. Submitting against v1 is stale; the attempt history stays.
    const turnId = (await host.snapshot(lesson)).turns[0]!.id;
    const actor = { author: "tutor" as const, turnId };
    const qs = host.host.questions;
    const step = GPS_FIXTURE.steps[1];
    if (q.criteria.kind !== "ring_intersection") throw new Error("Expected a diagram question");
    const same = qs.apply(
      lesson,
      { commandId: cid(), kind: "question.open", questionId: q.id, prompt: q.prompt, criteria: q.criteria, skill: q.skill, hints: [...step.hints], solution: step.solution },
      actor,
    );
    expect(same.events).toHaveLength(0);
    expect((same.receipt.result as { question: { version: number } }).question.version).toBe(1);
    await ok(host, lesson, { kind: "question.record", questionId: q.id, evidence: { kind: "hint" } });
    const v2 = qs.apply(lesson, { commandId: cid(), kind: "question.open", questionId: q.id, prompt: `${q.prompt} (Hint: three rings.)`, criteria: q.criteria }, actor);
    expect(v2.events.map((e) => e.type)).toEqual(["question.opened"]);
    expectValid(lessonEvent, v2.events[0]);
    const stale = await cmd(host, lesson, { kind: "question.submit", questionId: q.id, questionVersion: 1, markIds: [] });
    expect([stale.status, stale.json().error.code]).toEqual([409, "question_version_stale"]);
    const listed = (await questions(host, lesson)).questions.find((x) => x.question.id === ids.question)!;
    expect(listed.question.version).toBe(2);
    const staleHint = await cmd(host, lesson, { kind: "question.record", questionId: q.id, questionVersion: 1, evidence: { kind: "hint" } });
    expect([staleHint.status, staleHint.json().error.code]).toEqual([409, "question_version_stale"]);
    expect(listed.status.status).toBe("unknown");
    expect(qs.skills(lesson).skills).toEqual(expect.arrayContaining([
      expect.objectContaining({ skill: q.skill, status: "difficulty", attempts: 1 }),
      expect.objectContaining({ skill: listed.question.skill, status: "unknown", attempts: 0 }),
    ]));
    const hint = await ok(host, lesson, { kind: "question.record", questionId: q.id, evidence: { kind: "hint" } });
    expect(hint.result.evidence).toMatchObject({ questionVersion: 2, level: 1 });
    expect(listed.attempts.map((a) => [a.number, a.questionVersion])).toEqual([[1, 1]]);
    const a2 = (await ok(host, lesson, { kind: "question.submit", questionId: q.id, questionVersion: 2, markIds: [] })).result.attempt;
    expect(a2).toMatchObject({ number: 2, questionVersion: 2 });

    // Criteria must name rings in this lesson.
    expect(() => qs.apply(lesson, { commandId: cid(), kind: "question.open", questionId: "q2", prompt: "?", criteria: { kind: "ring_intersection", ringIds: [ids.ring("a"), ids.label("a")], tolerance: 5 } }, actor)).toThrow(/not a ring/);
    await ok(host, lesson, { kind: "object.delete", objectId: ids.ring("c"), expectedRevision: 1 });
    const reduced = await cmd(host, lesson, { kind: "question.submit", questionId: q.id, questionVersion: 2, markIds: [] });
    expect([reduced.status, reduced.json().error.code]).toEqual([409, "ring_missing"]);
    expect((await questions(host, lesson)).questions.find((x) => x.question.id === ids.question)!.attempts).toHaveLength(2);
    // Attempts are append-only evidence.
    expect(() => host.host.db.write(() => host.host.db.run("UPDATE attempts SET number = 9"))).toThrow(/append-only/);
    expect(() => host.host.db.write(() => host.host.db.run("DELETE FROM attempts"))).toThrow(/append-only/);
  });
});

describe("migration 0008", () => {
  it("keeps S08 objects and revisions and accepts rings and marks", () => {
    const db = new Database(join(tempDir(), "old.sqlite3"));
    try {
      db.migrate(MIGRATIONS.slice(0, 7));
      db.write(() => {
        db.run("INSERT INTO lessons (id, title, created_at, updated_at, last_sequence) VALUES ('l', 'L', 'a', 'a', 2)");
        db.run("INSERT INTO reading_state (client_id,lesson_id,draft,updated_at) VALUES ('client','l','my draft','b')");
        db.run("INSERT INTO view_states VALUES ('client','l',10,20,1.5,'o',0.4,'b')");
        db.run("INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES ('t','l','completed','m','demo','a')");
        db.run("INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position, purpose) VALUES ('m','l','t','learner','x','a',1,'math_answer')");
        db.run(`INSERT INTO canvas_objects (id, lesson_id, kind, state_json, revision, deleted, author, created_by, created_at, updated_at)
                VALUES ('o', 'l', 'pen', '{"x":1,"y":2,"width":3,"height":4,"text":"","points":[{"x":0,"y":0},{"x":3,"y":4}]}', 1, 0, 'learner', 'learner', 'a', 'b')`);
        db.run(`INSERT INTO object_revisions (object_id, revision, lesson_id, parent_revision, op, author, turn_id, gesture_id, gesture_key, command_id, sequence, payload_json, state_json, created_at)
                VALUES ('o', 1, 'l', NULL, 'create', 'learner', NULL, 'g', 'g', 'c1', 2, '{}', '{}', 'a')`);
      });
      expect(db.migrate(MIGRATIONS.slice(0, 8))).toEqual(["0008_rings_questions.sql"]);
      expect(db.get("SELECT kind, created_by FROM canvas_objects WHERE id = 'o'")).toMatchObject({ kind: "pen", created_by: "learner" });
      expect(db.get("SELECT gesture_key FROM object_revisions WHERE object_id = 'o'")?.gesture_key).toBe("g");
      expect(() => db.write(() => db.run("INSERT INTO canvas_objects (id, lesson_id, kind, state_json, revision, author, created_by, created_at, updated_at) VALUES ('r', 'l', 'ring', '{}', 1, 'learner', 'learner', 'a', 'a')"))).not.toThrow();
      expect(() => db.write(() => db.run("DELETE FROM object_revisions"))).toThrow(/append-only/);
      expect(db.get("SELECT draft FROM reading_state")?.draft).toBe("my draft");
      expect(db.get("SELECT * FROM view_states")).toMatchObject({ viewport_x: 10, viewport_y: 20, viewport_zoom: 1.5, selected_object_id: "o" });
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
      expect(db.get("SELECT purpose FROM messages WHERE id = 'm'")?.purpose).toBe("math_answer");
      expect(() => db.write(() => db.run("UPDATE object_revisions SET gesture_key = 'changed'"))).toThrow(/append-only/);
      expect(db.all("PRAGMA foreign_key_list(object_revisions)").map((r) => r.table).sort()).toEqual(["canvas_objects", "lessons", "turns"]);
    } finally {
      db.close();
    }
  });
});
