/**
 * Questions and attempts (S10).
 *
 * `question.open` (a tutor turn) stores a question version: prompt plus answer
 * criteria. Re-opening the same question ID with different content adds a
 * version; the same content changes nothing.
 *
 * `question.submit` (Check my answer) records one attempt in one serialized
 * transaction: the submitted marks' positions and revisions, the canvas
 * version they were on (the lesson sequence before the attempt, plus every
 * live object's revision), the help already seen, the host's grading and the
 * ordered `attempt.submitted` event. The grade is computed here from the
 * rings' parameters, never taken from the client. A retried command ID
 * returns the stored receipt, so a double-clicked or retried submit records
 * one attempt.
 */
import {
  gradeRingAnswer,
  markPoint,
  ringCircle,
  type AnswerCriteria,
  type AssistanceSeen,
  type Attempt,
  type CanvasObject,
  type LessonQuestions,
  type OpenQuestionCommand,
  type OpenQuestionResult,
  type Question,
  type QuestionCommand,
  type RingAnswerResult,
  type SelectedPosition,
  type SubmitAnswerCommand,
  type SubmitAnswerResult,
} from "@learnt/protocol";
import type { Actor, CanvasStore } from "./canvas.ts";
import { toCanvasObject } from "./canvas.ts";
import { utcnow, type Row } from "./db.ts";
import { InvalidPayload, objectIdCheck, parseLessonCommand } from "./protocol.ts";
import { canonicalJson, CommandRejected, newId, payloadHash, type Outcome, type Receipt, type Store } from "./store.ts";

const s = (v: unknown) => v as string;
const sn = (v: unknown) => (v ?? null) as string | null;

function toQuestion(row: Row): Question {
  return {
    id: s(row.id),
    lessonId: s(row.lesson_id),
    version: Number(row.version),
    kind: s(row.kind) as Question["kind"],
    prompt: s(row.prompt),
    criteria: JSON.parse(s(row.criteria_json)) as AnswerCriteria,
    author: s(row.author) as Question["author"],
    turnId: sn(row.turn_id),
    createdAt: s(row.created_at),
  };
}

function toAttempt(row: Row): Attempt {
  return {
    id: s(row.id),
    lessonId: s(row.lesson_id),
    questionId: s(row.question_id),
    questionVersion: Number(row.question_version),
    number: Number(row.number),
    selected: JSON.parse(s(row.selected_json)) as SelectedPosition[],
    canvasSequence: Number(row.canvas_sequence),
    objectRevisions: JSON.parse(s(row.object_revisions_json)) as Record<string, number>,
    assistance: JSON.parse(s(row.assistance_json)) as AssistanceSeen[],
    result: JSON.parse(s(row.result_json)) as RingAnswerResult,
    submittedAt: s(row.submitted_at),
  };
}

export class QuestionStore {
  constructor(
    readonly store: Store,
    readonly canvas: CanvasStore,
  ) {}

  private get db() {
    return this.store.db;
  }

  // ------------------------------------------------------------ reads

  /** Each question's latest version with all of its attempts, in the order the questions were asked. */
  list(lessonId: string): LessonQuestions {
    return this.db.read(() => {
      this.store.lessonRow(lessonId);
      const rows = this.db.all(
        `SELECT q.* FROM questions q
          WHERE q.lesson_id = ? AND q.version = (SELECT MAX(version) FROM questions WHERE id = q.id)
          ORDER BY q.sequence, q.id`,
        lessonId,
      );
      return {
        lessonId,
        questions: rows.map((r) => ({
          question: toQuestion(r),
          attempts: this.db.all("SELECT * FROM attempts WHERE question_id = ? ORDER BY number", s(r.id)).map(toAttempt),
        })),
      };
    });
  }

  /** The latest exercise and its recent submissions for this lesson's tutor. */
  tutorExercise(lessonId: string) {
    const row = this.db.get("SELECT * FROM questions WHERE lesson_id = ? ORDER BY sequence DESC LIMIT 1", lessonId);
    if (!row) return;
    const question = toQuestion(row);
    const recentAttempts = this.db.all(
      "SELECT * FROM attempts WHERE lesson_id = ? AND question_id = ? ORDER BY number DESC LIMIT 3", lessonId, question.id,
    ).reverse().map((r) => {
      const { id, number, selected, result, questionVersion } = toAttempt(r);
      return { id, number, selected, result, questionVersion };
    });
    return { question, recentAttempts };
  }

  /** One attempt with the canvas exactly as it was submitted. */
  attempt(lessonId: string, attemptId: string): { attempt: Attempt; question: Question; objects: CanvasObject[] } {
    const { attempt, question } = this.db.read(() => {
      const row = this.db.get("SELECT * FROM attempts WHERE id = ? AND lesson_id = ?", attemptId, lessonId);
      if (!row) throw new CommandRejected("not_found", "Attempt not found in this lesson", 404);
      const attempt = toAttempt(row);
      const q = this.db.get("SELECT * FROM questions WHERE id = ? AND version = ?", attempt.questionId, attempt.questionVersion)!;
      return { attempt, question: toQuestion(q) };
    });
    return { attempt, question, objects: this.canvas.objectsAt(lessonId, attempt.canvasSequence) };
  }

  // ------------------------------------------------------------ commands

  apply(lessonId: string, cmd: QuestionCommand, actor: Actor): Outcome {
    parseLessonCommand(cmd); // tutor callers share the HTTP checks
    return cmd.kind === "question.open" ? this.open(lessonId, cmd, actor) : this.submit(lessonId, cmd, actor);
  }

  private open(lessonId: string, cmd: OpenQuestionCommand, actor: Actor): Outcome {
    const turnId = actor.author === "tutor" ? actor.turnId : null;
    const digest = payloadHash(`lesson:${lessonId}`, { ...cmd, author: actor.author, turnId });
    return this.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      const lesson = this.store.lessonRow(lessonId);
      if (actor.author !== "tutor") throw new CommandRejected("forbidden", "Only the tutor asks questions.", 403);
      if (!this.db.get("SELECT 1 FROM turns WHERE id = ? AND lesson_id = ?", turnId, lessonId)) {
        throw new CommandRejected("not_found", "Turn not found in this lesson", 404);
      }
      for (const id of cmd.criteria.ringIds) {
        const row = this.db.get("SELECT kind FROM canvas_objects WHERE id = ? AND lesson_id = ? AND deleted = 0", id, lessonId);
        if (!row) throw new CommandRejected("not_found", `criteria.ringIds: object ${id} not found in this lesson`, 404);
        if (row.kind !== "ring") throw new InvalidPayload(`criteria.ringIds: ${id} is not a ring`);
      }
      const latest = this.db.get("SELECT * FROM questions WHERE id = ? ORDER BY version DESC LIMIT 1", cmd.questionId);
      if (latest && latest.lesson_id !== lessonId) {
        throw new CommandRejected("question_exists", "A question with this ID belongs to another lesson.", 409);
      }
      const same = latest && s(latest.prompt) === cmd.prompt && canonicalJson(JSON.parse(s(latest.criteria_json))) === canonicalJson(cmd.criteria);
      let question: Question;
      let events: Outcome["events"] = [];
      let sequence = Number(lesson.last_sequence);
      if (same) {
        question = toQuestion(latest);
      } else {
        const now = utcnow();
        const version = latest ? Number(latest.version) + 1 : 1;
        question = {
          id: cmd.questionId,
          lessonId,
          version,
          kind: "diagram_selection",
          prompt: cmd.prompt,
          criteria: cmd.criteria,
          author: actor.author,
          turnId,
          createdAt: now,
        };
        const event = this.store.appendEvent(lessonId, "question.opened", cmd.commandId, { question }, now);
        sequence = event.sequence;
        events = [event];
        this.db.run(
          `INSERT INTO questions (id, version, lesson_id, kind, prompt, criteria_json, author, turn_id, command_id, sequence, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          question.id,
          version,
          lessonId,
          question.kind,
          question.prompt,
          JSON.stringify(question.criteria),
          actor.author,
          turnId,
          cmd.commandId,
          sequence,
          now,
        );
      }
      const result: OpenQuestionResult = { question };
      const receipt: Receipt = { commandId: cmd.commandId, lessonId, sequence, result: result as unknown as Record<string, unknown> };
      this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events, fresh: true };
    });
  }

  private submit(lessonId: string, cmd: SubmitAnswerCommand, actor: Actor): Outcome {
    const digest = payloadHash(`lesson:${lessonId}`, { ...cmd, author: actor.author });
    return this.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      const lesson = this.store.lessonRow(lessonId);
      if (actor.author !== "learner") throw new CommandRejected("forbidden", "Only the learner submits an answer.", 403);
      const qrow = this.db.get("SELECT * FROM questions WHERE id = ? AND version = ? AND lesson_id = ?", cmd.questionId, cmd.questionVersion, lessonId);
      if (!qrow) throw new CommandRejected("question_not_found", "Question not found in this lesson", 404);
      const latest = Number(this.db.get("SELECT MAX(version) AS v FROM questions WHERE id = ?", cmd.questionId)!.v);
      if (latest !== cmd.questionVersion) {
        throw new CommandRejected("question_version_stale", `The question changed (now version ${latest}). Read it again before checking your answer.`, 409);
      }
      const question = toQuestion(qrow);

      // The canvas as submitted: every live object now (writes are serialized, so this is the version at last_sequence).
      const live = this.db
        .all("SELECT * FROM canvas_objects WHERE lesson_id = ? AND deleted = 0 ORDER BY created_at, id", lessonId)
        .map(toCanvasObject);
      const objectRevisions = Object.fromEntries(live.map((o) => [o.id, o.revision]));
      if (cmd.expectedRevisions && canonicalJson(cmd.expectedRevisions) !== canonicalJson(objectRevisions)) {
        throw new CommandRejected("canvas_changed", "The diagram changed. Review the latest canvas and check again.", 409);
      }
      const byId = new Map(live.map((o) => [o.id, o]));
      const selected: SelectedPosition[] = cmd.markIds.map((id) => {
        const o = byId.get(id);
        if (!o) throw new CommandRejected("not_found", `markIds: mark ${id} not found on this canvas`, 404);
        if (o.kind !== "mark") throw new CommandRejected("not_a_mark", `markIds: ${id} is not a candidate mark`, 409);
        const p = markPoint(o);
        return { objectId: id, revision: o.revision, x: p.x, y: p.y };
      });
      if (selected.length !== live.filter((o) => o.kind === "mark").length) {
        throw new CommandRejected("marks_changed", "The candidate marks changed. Review the canvas and check again.", 409);
      }
      const rings = question.criteria.ringIds.map((id) => {
        const ring = byId.get(id);
        if (ring?.kind !== "ring") throw new CommandRejected("ring_missing", "Restore the missing question ring before checking your answer.", 409);
        return ring;
      });
      const result = gradeRingAnswer(rings.map(ringCircle), selected, question.criteria.tolerance);

      const prior = this.db.all("SELECT id, result_json FROM attempts WHERE question_id = ? ORDER BY number", cmd.questionId);
      const assistance: AssistanceSeen[] = prior.map((r) => ({
        kind: "feedback",
        attemptId: s(r.id),
        status: (JSON.parse(s(r.result_json)) as RingAnswerResult).status,
      }));
      const now = utcnow();
      const attempt: Attempt = {
        id: newId("att"),
        lessonId,
        questionId: question.id,
        questionVersion: question.version,
        number: prior.length + 1,
        selected,
        canvasSequence: Number(lesson.last_sequence),
        objectRevisions,
        assistance,
        result,
        submittedAt: now,
      };
      const event = this.store.appendEvent(lessonId, "attempt.submitted", cmd.commandId, { attempt }, now);
      this.db.run(
        `INSERT INTO attempts (id, lesson_id, question_id, question_version, number, canvas_sequence, object_revisions_json,
           selected_json, assistance_json, result_json, command_id, sequence, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        attempt.id,
        lessonId,
        attempt.questionId,
        attempt.questionVersion,
        attempt.number,
        attempt.canvasSequence,
        JSON.stringify(attempt.objectRevisions),
        JSON.stringify(selected),
        JSON.stringify(assistance),
        JSON.stringify(result),
        cmd.commandId,
        event.sequence,
        now,
      );
      const body: SubmitAnswerResult = { attempt };
      const receipt: Receipt = { commandId: cmd.commandId, lessonId, sequence: event.sequence, result: body as unknown as Record<string, unknown> };
      this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events: [event], fresh: true };
    });
  }
}

/**
 * Question reads. Returns null when the route isn't a question route.
 *   GET /lessons/{id}/questions
 *   GET /lessons/{id}/attempts/{attemptId}   → { attempt, question, objects } (the submitted canvas)
 */
export function questionRoute(questions: QuestionStore, method: string, route: string): { status: number; body: unknown } | null {
  const m = /^\/lessons\/([^/]+)\/(questions|attempts)(?:\/([^/]+))?$/.exec(route);
  if (!m) return null;
  const lessonId = decodeURIComponent(m[1]!);
  if (method !== "GET" && method !== "HEAD") return { status: 405, body: { error: { code: "bad_request", message: "Method not allowed" } } };
  if (m[2] === "questions" && m[3] === undefined) return { status: 200, body: questions.list(lessonId) };
  if (m[2] === "attempts" && m[3] !== undefined) {
    const id = decodeURIComponent(m[3]);
    const err = objectIdCheck(id, "attemptId");
    if (err) throw new InvalidPayload(err);
    return { status: 200, body: questions.attempt(lessonId, id) };
  }
  return null;
}
