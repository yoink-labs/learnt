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
 * one attempt. Every attempt after the first is a revision linked to the one
 * before it; earlier attempts never change.
 *
 * `question.record` (S11) appends one learner-evidence record — clarification,
 * thought, hint, reveal, skip or correction — with its ordered
 * `evidence.recorded` event. Hint and reveal text is chosen here and stored
 * in the record, so it is recorded before any client can show it. A
 * correction re-reads an attempt (superseding the attempt's previous
 * correction) without touching the attempt. Drafts are separate: latest only,
 * no event, never evidence.
 */
import { CURRENT_OBSERVATION } from "./observationState.ts";
import {
  activeQuestion,
  commonIntersections,
  gradeRingAnswer,
  questionStatus,
  questionOptions,
  strongest,
  type Evidence,
  type EvidenceInput,
  type LessonSkills,
  type QuestionDraft,
  type QuestionSkill,
  type QuestionState,
  type RecordEvidenceCommand,
  type RecordEvidenceResult,
  type SkillState,
  markBox,
  markPoint,
  ringCircle,
  type AnswerCriteria,
  type AnswerInput,
  type AssistanceSeen,
  type Attempt,
  type Message,
  type PhotoAnswerTarget,
  type CanvasObject,
  type LessonEvent,
  type LessonQuestions,
  type OpenQuestionCommand,
  type OpenQuestionResult,
  type Question,
  type PracticeUpload,
  type QuestionCommand,
  type AnswerResult,
  gradeNumericAnswer,
  parseNumberAnswer,
  type SelectedPosition,
  type SubmitAnswerCommand,
  type SubmitAnswerResult,
} from "@learnt/protocol";
import type { Actor, CanvasStore } from "./canvas.ts";
import { toCanvasObject } from "./canvas.ts";
import { utcnow, type Row } from "./db.ts";
import { answerDraftRequest, InvalidPayload, objectIdCheck, parseLessonCommand, parseSaveDraft } from "./protocol.ts";
import { canonicalJson, CommandRejected, newId, payloadHash, type Outcome, type Receipt, type Store } from "./store.ts";

const s = (v: unknown) => v as string;
const sn = (v: unknown) => (v ?? null) as string | null;

/** General progressive hints for a ring question that brings none of its own. */
export const DEFAULT_RING_HINTS = [
  "A position that fits must be the measured distance from every satellite at once, so it lies on every ring in the question.",
  "Start where two rings cross — two rings meet at most twice. Keep only the crossings that also lie on any other ring.",
];

/** General hints for a typed-answer question that brings none of its own. */
export const DEFAULT_NUMERIC_HINTS = ["Write down what the question gives you and what it asks for, then do one step at a time."];

export function hintsOf(row: Row): string[] {
  const own = JSON.parse(s(row.hints_json ?? "[]")) as string[];
  if (own.length) return own;
  if (row.kind === "numeric") return DEFAULT_NUMERIC_HINTS;
  return row.kind === "diagram_selection" ? DEFAULT_RING_HINTS : [];
}

const fmt = (n: number) => String(Math.round(n));
const fmtNumber = (n: number) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1e4) / 1e4));

/** Where a question's evidence is filed: its own topic, else its skill ID's prefix ("gps" for "gps.two-rings"). */
export function topicOf(skillId: string | null, topic: string | null = null): string | null {
  if (topic) return topic;
  return skillId && skillId.includes(".") ? skillId.slice(0, skillId.indexOf(".")) : null;
}

export function criteriaOf(row: Row): AnswerCriteria {
  return JSON.parse(s(row.criteria_json)) as AnswerCriteria;
}

export function choiceKey(criteria: Extract<AnswerCriteria, { key: unknown }>): number[] {
  return criteria.kind === "true_false" ? [criteria.key ? 0 : 1] : criteria.key;
}

function gradeChoiceAnswer(criteria: Extract<AnswerCriteria, { key: unknown }>, choices: number[]): AnswerResult {
  const options = questionOptions(criteria)!;
  const key = choiceKey(criteria);
  const correct = choices.length === key.length && key.every((index) => choices.includes(index));
  return { kind: "choice", status: correct ? "correct" : "incorrect", correct, choices,
    labels: choices.map((index) => options[index]!),
    feedback: correct ? "Your selection is correct." : "Check the options and try again." };
}

export function toQuestion(row: Row): Question {
  const criteria = criteriaOf(row);
  let presentation: Question["criteria"];
  switch (criteria.kind) {
    case "numeric": presentation = { kind: criteria.kind, tolerance: criteria.tolerance, unit: criteria.unit }; break;
    case "ring_intersection": presentation = criteria; break;
    case "single_choice":
    case "multiple_choice": presentation = { kind: criteria.kind, options: criteria.options }; break;
    default: presentation = { kind: criteria.kind };
  }
  const skill: QuestionSkill = row.skill_id
    ? { id: s(row.skill_id), label: s(row.skill_label) }
    : { id: s(row.id), label: s(row.prompt).length > 80 ? `${s(row.prompt).slice(0, 77)}…` : s(row.prompt) };
  return {
    id: s(row.id),
    lessonId: s(row.lesson_id),
    version: Number(row.version),
    kind: s(row.kind) as Question["kind"],
    prompt: s(row.prompt),
    criteria: presentation,
    ...((criteria.kind === "open_text" || criteria.kind === "code") && { canReveal: !!row.solution }),
    author: s(row.author) as Question["author"],
    turnId: sn(row.turn_id),
    createdAt: s(row.created_at),
    skill,
    hintCount: hintsOf(row).length,
    topic: topicOf(sn(row.skill_id), sn(row.topic)),
    target: row.target_observation_id
      ? { observationId: s(row.target_observation_id), step: s(row.target_step), freshFor: sn(row.fresh_for) }
      : null,
    // Only on practice questions (S13), so questions recorded before it read the same as their stored events.
    ...(row.practice_of ? { practiceOf: s(row.practice_of) } : {}),
  };
}

export function toEvidence(row: Row): Evidence {
  const base = {
    id: s(row.id),
    lessonId: s(row.lesson_id),
    questionId: s(row.question_id),
    questionVersion: Number(row.question_version),
    author: s(row.author) as Evidence["author"],
    turnId: sn(row.turn_id),
    messageId: sn(row.message_id),
    sequence: Number(row.sequence),
    createdAt: s(row.created_at),
  };
  switch (s(row.kind) as Evidence["kind"]) {
    case "clarification":
      return { ...base, kind: "clarification", text: s(row.text) };
    case "thought":
      return { ...base, kind: "thought", text: s(row.text) };
    case "hint":
      return { ...base, kind: "hint", level: Number(row.hint_level), text: s(row.text) };
    case "reveal":
      return { ...base, kind: "reveal", text: s(row.text) };
    case "skip":
      return { ...base, kind: "skip", reason: sn(row.reason) };
    case "correction":
      return {
        ...base,
        kind: "correction",
        attemptId: s(row.attempt_id),
        text: s(row.text),
        interpretation: s(row.interpretation) as SkillState["status"],
        supersedes: sn(row.supersedes_id),
      };
  }
}

export function toAttempt(row: Row): Attempt {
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
    result: JSON.parse(s(row.result_json)) as AnswerResult,
    answer: sn(row.answer),
    submittedAt: s(row.submitted_at),
    revisionOf: sn(row.revision_of),
    ...(row.offline_json ? { offline: JSON.parse(s(row.offline_json)) as NonNullable<Attempt["offline"]> } : {}),
    sequence: Number(row.sequence),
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
    return this.db.read(() => this.listIn(lessonId));
  }

  /** `list` inside the caller's transaction (the classroom tools run in one). */
  listIn(lessonId: string): LessonQuestions {
    {
      this.store.lessonRow(lessonId);
      const feedback = new Map(this.db.all(`SELECT json_extract(result_json, '$.attemptId') AS attempt_id,
        json_extract(result_json, '$.feedback') AS feedback FROM events
        WHERE lesson_id = ? AND type = 'attempt.feedback'`, lessonId).map((row) => [s(row.attempt_id), s(row.feedback)]));
      const rows = this.db.all(
        `SELECT q.* FROM questions q
          WHERE q.lesson_id = ? AND q.version = (SELECT MAX(version) FROM questions WHERE id = q.id)
          ORDER BY q.sequence, q.id`,
        lessonId,
      );
      return {
        lessonId,
        questions: rows.map((r): QuestionState => {
          const attempts = this.db.all("SELECT * FROM attempts WHERE question_id = ? ORDER BY number", s(r.id)).map(toAttempt);
          for (const attempt of attempts) {
            const review = feedback.get(attempt.id);
            if (review && attempt.offline) attempt.offline.feedback = review;
          }
          const evidence = this.db.all("SELECT * FROM question_evidence WHERE question_id = ? ORDER BY sequence", s(r.id)).map(toEvidence);
          const d = this.db.get("SELECT * FROM question_drafts WHERE question_id = ?", s(r.id));
          const draft: QuestionDraft | null = d ? { questionId: s(r.id), text: s(d.text), updatedAt: s(d.updated_at) } : null;
          const answerDraft = this.db.get(
            "SELECT answer_json FROM question_answer_drafts WHERE question_id = ? AND question_version = ?", s(r.id), Number(r.version),
          );
          return { question: toQuestion(r), attempts, evidence, status: questionStatus(attempts, evidence, Number(r.version)), draft,
            ...(answerDraft && { answerDraft: JSON.parse(s(answerDraft.answer_json)) as AnswerInput }) };
        }),
      };
    }
  }

  /** The latest exercise and its recent submissions for this lesson's tutor. */
  tutorExercise(lessonId: string, linked?: { id: string; version: number }, attachmentMessageId?: string) {
    // The question the learner is on (S11: the first not yet answered or skipped), its recent
    // submissions with the help seen before each, what else happened on it, and every skill's status.
    return this.db.read(() => {
      const photo = attachmentMessageId && this.db.get(
        "SELECT question_id, question_version FROM attempts WHERE lesson_id = ? AND json_extract(result_json, '$.messageId') = ?",
        lessonId, attachmentMessageId,
      );
      return this.tutorExerciseIn(lessonId, photo ? { id: s(photo.question_id), version: Number(photo.question_version) } : linked, !!photo);
    });
  }

  private tutorExerciseIn(lessonId: string, linked?: { id: string; version: number }, historical = false) {
    const { questions } = this.listIn(lessonId);
    let active = linked
      ? questions.find(({ question }) => question.id === linked.id && (historical || question.version === linked.version))
      : activeQuestion(questions);
    if (linked && active && active.question.version !== linked.version) {
      const row = this.db.get("SELECT * FROM questions WHERE lesson_id = ? AND id = ? AND version = ?", lessonId, linked.id, linked.version);
      if (!row) return;
      active = { ...active, question: toQuestion(row), status: questionStatus(active.attempts, active.evidence, linked.version) };
    }
    if (!active) return;
    const recentAttempts = active.attempts.slice(-3).map(({ id, number, answer, selected, result, questionVersion, assistance, revisionOf }) => ({
      id, number, answer, selected, result, questionVersion, assistance, revisionOf,
    }));
    const evidence = active.evidence.slice(-6);
    const skills = this.skillsIn(lessonId).skills.map(({ skill, status, questionIds }) => ({ skill, status, questionIds }));
    const gradingCriteria = this.gradingCriteriaIn(active.question);
    return { question: active.question, gradingCriteria, recentAttempts, evidence, status: active.status, skills };
  }

  gradingCriteriaIn(question: Question): AnswerCriteria {
    return criteriaOf(this.db.get("SELECT criteria_json FROM questions WHERE id = ? AND version = ?", question.id, question.version)!);
  }

  /**
   * Per skill: unknown until an attempt assesses it (a skip or a reveal alone
   * leaves it unknown), then the strongest reading across its questions.
   * The tutor reads this before a turn; S12's observations build on it.
   */
  skills(lessonId: string): LessonSkills {
    return this.db.read(() => this.skillsIn(lessonId));
  }

  /** `skills` inside the caller's transaction. */
  skillsIn(lessonId: string): LessonSkills {
    const { questions } = this.listIn(lessonId);
    const states = new Map(questions.map((q) => [q.question.id, q]));
    const versions = this.db.all("SELECT * FROM questions WHERE lesson_id = ? ORDER BY sequence", lessonId);
    const bySkill = new Map<string, SkillState>();
    for (const row of versions) {
      const question = toQuestion(row);
      const history = states.get(question.id)!;
      const attempts = history.attempts.filter((a) => a.questionVersion === question.version);
      const evidence = history.evidence.filter((e) => e.questionVersion === question.version);
      const q = { question, attempts, evidence, status: questionStatus(attempts, history.evidence) };
      const cur = bySkill.get(q.question.skill.id);
      const count = (k: Evidence["kind"]) => q.evidence.filter((e) => e.kind === k).length;
      if (!cur) {
        bySkill.set(q.question.skill.id, {
          skill: q.question.skill,
          status: q.status.status,
          questionIds: [q.question.id],
          attemptId: q.status.attemptId,
          correctionId: q.status.correctionId,
          attempts: q.attempts.length,
          hints: count("hint"),
          reveals: count("reveal"),
          skips: count("skip"),
        });
        continue;
      }
      const best = strongest(cur, q.status);
      Object.assign(cur, {
        status: best.status,
        attemptId: best.attemptId,
        correctionId: best.correctionId,
        questionIds: [...new Set([...cur.questionIds, q.question.id])],
        attempts: cur.attempts + q.attempts.length,
        hints: cur.hints + count("hint"),
        reveals: cur.reveals + count("reveal"),
        skips: cur.skips + count("skip"),
      });
    }
    return { lessonId, skills: [...bySkill.values()] };
  }

  /** The question a chat request ("can I have a hint?") applies to, inside the caller's transaction. */
  activeQuestionIdIn(lessonId: string): string | null {
    return activeQuestion(this.listIn(lessonId).questions)?.question.id ?? null;
  }

  /** Save (or, with empty text, clear) the learner's unsent text on a question. Latest only; not evidence, no event. */
  saveDraft(lessonId: string, questionId: string, text: string): QuestionDraft | null {
    return this.db.write(() => {
      this.store.lessonRow(lessonId);
      if (!this.db.get("SELECT 1 FROM questions WHERE id = ? AND lesson_id = ?", questionId, lessonId)) {
        throw new CommandRejected("question_not_found", "Question not found in this lesson", 404);
      }
      if (!text) {
        this.db.run("DELETE FROM question_drafts WHERE question_id = ?", questionId);
        return null;
      }
      const now = utcnow();
      this.db.run(
        `INSERT INTO question_drafts (question_id, lesson_id, text, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(question_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at`,
        questionId,
        lessonId,
        text,
        now,
      );
      return { questionId, text, updatedAt: now };
    });
  }

  saveAnswerDraft(lessonId: string, questionId: string, version: number, lastAttempt: number, input: AnswerInput): void {
    this.db.write(() => {
      const question = toQuestion(this.questionForSubmission(lessonId, { questionId, questionVersion: version }));
      const latest = this.db.get(
        "SELECT MAX(number) AS number FROM attempts WHERE question_id = ? AND question_version = ?", questionId, version,
      );
      if (Number(latest?.number ?? 0) !== lastAttempt) {
        throw new CommandRejected("answer_draft_stale", "An answer was submitted. Review its attempt before editing again.", 409);
      }
      const options = questionOptions(question.criteria);
      if ("choices" in input) {
        if (!options || input.choices.some((index) => index >= options.length)
          || new Set(input.choices).size !== input.choices.length
          || (question.kind !== "multiple_choice" && input.choices.length > 1)) {
          throw new InvalidPayload("Select valid choices for this question.");
        }
      } else if (question.kind !== "open_text" && question.kind !== "code") {
        throw new InvalidPayload("This question does not take a written draft.");
      }
      this.db.run(
        `INSERT INTO question_answer_drafts VALUES (?, ?, ?, ?)
         ON CONFLICT(question_id, question_version) DO UPDATE SET answer_json = excluded.answer_json`,
        lessonId, questionId, version, JSON.stringify(input),
      );
    });
  }

  /** One attempt with the canvas exactly as it was submitted. */
  attempt(lessonId: string, attemptId: string): { attempt: Attempt; question: Question; objects: CanvasObject[] } {
    const { attempt, question } = this.db.read(() => {
      const row = this.db.get("SELECT * FROM attempts WHERE id = ? AND lesson_id = ?", attemptId, lessonId);
      if (!row) throw new CommandRejected("not_found", "Attempt not found in this lesson", 404);
      const attempt = toAttempt(row);
      if (attempt.offline && "kind" in attempt.result && attempt.result.kind === "open_text") {
        const feedback = this.offlineFeedback(lessonId, attemptId);
        if (feedback) attempt.offline.feedback = feedback;
      }
      const q = this.db.get("SELECT * FROM questions WHERE id = ? AND version = ?", attempt.questionId, attempt.questionVersion)!;
      return { attempt, question: toQuestion(q) };
    });
    const objects = this.canvas.objectsAt(lessonId, attempt.canvasSequence);
    if (!attempt.offline) return { attempt, question, objects };
    const submittedMarks = attempt.selected.map((mark): CanvasObject => ({
      ...markBox(mark), id: mark.objectId, lessonId, kind: "mark", text: "", revision: mark.revision,
      deleted: false, author: "learner", createdBy: "learner", createdAt: attempt.submittedAt, updatedAt: attempt.submittedAt,
    }));
    return { attempt, question, objects: [...objects.filter((object) => object.kind !== "mark"), ...submittedMarks] };
  }

  offlineFeedback(lessonId: string, attemptId: string): string | null {
    const row = this.db.get(`SELECT json_extract(result_json, '$.feedback') AS feedback FROM events
      WHERE lesson_id = ? AND type = 'attempt.feedback' AND json_extract(result_json, '$.attemptId') = ?`, lessonId, attemptId);
    return sn(row?.feedback);
  }

  // ------------------------------------------------------------ commands

  apply(lessonId: string, cmd: QuestionCommand, actor: Actor): Outcome {
    parseLessonCommand(cmd); // tutor callers share the HTTP checks
    if (cmd.kind === "question.record") return this.record(lessonId, cmd, actor);
    return cmd.kind === "question.open" ? this.db.write(() => this.openIn(lessonId, cmd, actor)) : this.submit(lessonId, cmd, actor);
  }

  private requireDiagnosticOpen(lessonId: string): void {
    if (this.store.diagnosticIn(lessonId)?.finishedAt) {
      throw new CommandRejected("diagnostic_finished", "This diagnostic is finished.", 409);
    }
  }

  openIn(lessonId: string, asked: OpenQuestionCommand, actor: Actor): Outcome {
    const turnId = actor.author === "tutor" ? actor.turnId : null;
    const digest = payloadHash(`lesson:${lessonId}`, { ...asked, author: actor.author, turnId });
    const existing = this.store.existingReceipt(asked.commandId, digest);
    if (existing) return { receipt: existing, events: [], fresh: false };
    const lesson = this.store.lessonRow(lessonId);
    if (actor.author !== "tutor") throw new CommandRejected("forbidden", "Only the tutor asks questions.", 403);
    this.requireDiagnosticOpen(lessonId);
    if (!this.db.get("SELECT 1 FROM turns WHERE id = ? AND lesson_id = ?", turnId, lessonId)) {
      throw new CommandRejected("not_found", "Turn not found in this lesson", 404);
    }
    const practice = this.db.get(
      `SELECT cp.card_id, (
         SELECT q.id FROM questions q JOIN turns qt ON qt.id = q.turn_id
         WHERE qt.learner_message_id = current.learner_message_id AND q.practice_of = cp.card_id LIMIT 1
       ) AS question_id FROM turns current JOIN turns original ON original.learner_message_id = current.learner_message_id
       JOIN card_practice cp ON cp.turn_id = original.id WHERE current.id = ?`, turnId,
    );
    if (practice && asked.practiceOf && asked.practiceOf !== practice.card_id) {
      throw new InvalidPayload("practiceOf: this turn is for a different card");
    }
    if (practice?.question_id && asked.questionId !== practice.question_id) {
      throw new InvalidPayload("questionId: this Practice request already opened a question");
    }
    const practiceOf = asked.practiceOf ?? (practice && s(practice.card_id));
    const cmd = practiceOf ? this.practiceQuestion(lessonId, { ...asked, practiceOf }) : asked;
    if (cmd.criteria.kind === "ring_intersection") {
      for (const id of cmd.criteria.ringIds) {
        const row = this.db.get("SELECT kind FROM canvas_objects WHERE id = ? AND lesson_id = ? AND deleted = 0", id, lessonId);
        if (!row) throw new CommandRejected("not_found", `criteria.ringIds: object ${id} not found in this lesson`, 404);
        if (row.kind !== "ring") throw new InvalidPayload(`criteria.ringIds: ${id} is not a ring`);
      }
    }
    const latest = this.db.get("SELECT * FROM questions WHERE id = ? ORDER BY version DESC LIMIT 1", cmd.questionId);
    if (latest && latest.lesson_id !== lessonId) {
      throw new CommandRejected("question_exists", "A question with this ID belongs to another lesson.", 409);
    }
    const content = (prompt: string, criteria: unknown, skill: unknown, hints: unknown, solution: unknown, topic: unknown, target: unknown, practiceOf: unknown) =>
      canonicalJson({ prompt, criteria, skill: skill ?? null, hints: hints ?? [], solution: solution ?? null, topic: topic ?? null, target: target ?? null, practiceOf: practiceOf ?? null });
    const topic = topicOf(cmd.skill?.id ?? null, cmd.topic ?? null);
    const target = cmd.target
      ? { observationId: cmd.target.observationId, step: cmd.target.step, freshFor: cmd.target.freshFor ?? null }
      : cmd.followUpTo && !cmd.practiceOf ? this.followUpTarget(lessonId, cmd, topic, cmd.followUpTo) : null;
    const same =
      latest &&
      content(
        s(latest.prompt),
        JSON.parse(s(latest.criteria_json)),
        latest.skill_id ? { id: latest.skill_id, label: latest.skill_label } : null,
        JSON.parse(s(latest.hints_json)),
        latest.solution,
        latest.topic,
        latest.target_observation_id ? { observationId: latest.target_observation_id, step: latest.target_step, freshFor: latest.fresh_for ?? null } : null,
        latest.practice_of,
      ) === content(cmd.prompt, cmd.criteria, cmd.skill, cmd.hints, cmd.solution, topic, target, cmd.practiceOf);
    if (target && !same) {
      if (cmd.target) this.checkTarget(lessonId, cmd.target, topic);
      if (latest) throw new InvalidPayload("questionId: a fresh exercise needs a new question ID");
    }
    if (latest && (latest.practice_of || cmd.practiceOf)) {
      const sameRequest = this.db.get(
        "SELECT 1 FROM turns a JOIN turns b ON a.learner_message_id = b.learner_message_id WHERE a.id = ? AND b.id = ?",
        s(latest.turn_id), turnId,
      );
      if (!same || !sameRequest) throw new InvalidPayload("questionId: a practice question needs a new question ID");
    }
    let question: Question;
    let events: Outcome["events"] = [];
    let sequence = Number(lesson.last_sequence);
    if (same) {
      question = toQuestion(latest);
    } else {
      const now = utcnow();
      const version = latest ? Number(latest.version) + 1 : 1;
      const row: Row = {
        id: cmd.questionId,
        lesson_id: lessonId,
        version,
        kind: cmd.criteria.kind === "ring_intersection" ? "diagram_selection" : cmd.criteria.kind,
        prompt: cmd.prompt,
        criteria_json: JSON.stringify(cmd.criteria),
        author: actor.author,
        turn_id: turnId,
        created_at: now,
        skill_id: cmd.skill?.id ?? null,
        skill_label: cmd.skill?.label ?? null,
        hints_json: JSON.stringify(cmd.hints ?? []),
        solution: cmd.solution ?? null,
        topic,
        target_observation_id: target?.observationId ?? null,
        target_step: target?.step ?? null,
        fresh_for: target?.freshFor ?? null,
        practice_of: cmd.practiceOf ?? null,
      };
      question = toQuestion(row);
      const event = this.store.appendEvent(lessonId, "question.opened", cmd.commandId, { question }, now);
      sequence = event.sequence;
      events = [event];
      this.db.run(
        `INSERT INTO questions (id, version, lesson_id, kind, prompt, criteria_json, author, turn_id, command_id, sequence, created_at,
           skill_id, skill_label, hints_json, solution, topic, target_observation_id, target_step, fresh_for, practice_of)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        question.id,
        version,
        lessonId,
        question.kind,
        question.prompt,
        row.criteria_json!,
        actor.author,
        turnId,
        cmd.commandId,
        sequence,
        now,
        row.skill_id ?? null,
        row.skill_label ?? null,
        row.hints_json ?? "[]",
        cmd.solution ?? null,
        row.topic ?? null,
        row.target_observation_id ?? null,
        row.target_step ?? null,
        row.fresh_for ?? null,
        row.practice_of ?? null,
      );
    }
    const result: OpenQuestionResult = { question };
    const receipt: Receipt = { commandId: cmd.commandId, lessonId, sequence, result: result as unknown as Record<string, unknown> };
    this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
    return { receipt, events, fresh: true };
  }

  private submit(lessonId: string, cmd: SubmitAnswerCommand, actor: Actor): Outcome {
    const digest = payloadHash(`lesson:${lessonId}`, { ...cmd, author: actor.author });
    return this.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      const lesson = this.store.lessonRow(lessonId);
      if (actor.author !== "learner") throw new CommandRejected("forbidden", "Only the learner submits an answer.", 403);
      const qrow = this.questionForSubmission(lessonId, cmd);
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
      let selected: SelectedPosition[] = [];
      let answer: string | null = null;
      let result: AnswerResult;
      const criteria = criteriaOf(qrow);
      if ("key" in criteria) {
        if (cmd.answer !== undefined || cmd.markIds !== undefined) throw new InvalidPayload("This question takes a choice selection.");
        const options = questionOptions(question.criteria)!;
        const choices = cmd.choices;
        if (!choices || new Set(choices).size !== choices.length || choices.some((index) => index >= options.length)
          || (criteria.kind !== "multiple_choice" && choices.length !== 1)) {
          throw new InvalidPayload("Select valid choices for this question.");
        }
        result = gradeChoiceAnswer(criteria, choices);
      } else if (criteria.kind !== "ring_intersection") {
        if (cmd.choices !== undefined || cmd.markIds?.length) throw new InvalidPayload("This question takes a typed answer.");
        if (cmd.answer === undefined || !cmd.answer.trim()) throw new InvalidPayload("body.answer: type your answer first");
        if (criteria.kind === "numeric") {
          if ([...cmd.answer].length > 200) throw new InvalidPayload("body.answer: must have at most 200 characters");
          const value = parseNumberAnswer(cmd.answer);
          if (value === null) throw new CommandRejected("answer_unreadable", "Enter a number or a fraction such as 3/4.", 400);
          answer = cmd.answer;
          result = gradeNumericAnswer(criteria, answer, value);
        } else {
          answer = cmd.answer;
          result = { kind: criteria.kind, status: "ungraded", correct: false, feedback: "Your response was saved for tutor review." };
        }
      } else {
        if (cmd.answer !== undefined || cmd.choices !== undefined) throw new InvalidPayload("This question is answered by marking the diagram.");
        if (!cmd.markIds) throw new InvalidPayload("body.markIds: select the marks for this question");
        selected = cmd.markIds.map((id) => {
          const o = byId.get(id);
          if (!o) throw new CommandRejected("not_found", `markIds: mark ${id} not found on this canvas`, 404);
          if (o.kind !== "mark") throw new CommandRejected("not_a_mark", `markIds: ${id} is not a candidate mark`, 409);
          const p = markPoint(o);
          return { objectId: id, revision: o.revision, x: p.x, y: p.y };
        });
        if (selected.length !== live.filter((o) => o.kind === "mark").length) {
          throw new CommandRejected("marks_changed", "The candidate marks changed. Review the canvas and check again.", 409);
        }
        if (question.practiceOf) {
          // Clients submit the live canvas. Marks left untouched since this
          // example opened belong to earlier work and must not affect its grade.
          const changed = new Set(this.db.all(
            `SELECT DISTINCT r.object_id FROM object_revisions r JOIN canvas_objects o ON o.id = r.object_id
             WHERE r.lesson_id = ? AND r.sequence > ? AND o.kind = 'mark'`,
            lessonId, Number(qrow.sequence),
          ).map((r) => s(r.object_id)));
          selected = selected.filter((mark) => changed.has(mark.objectId));
        }
        const rings = criteria.ringIds.map((id) => {
          const ring = byId.get(id);
          if (ring?.kind !== "ring") throw new CommandRejected("ring_missing", "Restore the missing question ring before checking your answer.", 409);
          return ring;
        });
        result = gradeRingAnswer(rings.map(ringCircle), selected, criteria.tolerance);
      }

      const { attempt, event } = this.recordAttemptIn(question, Number(lesson.last_sequence), objectRevisions, selected, answer, result, cmd.commandId);
      const body: SubmitAnswerResult = { attempt };
      const receipt: Receipt = { commandId: cmd.commandId, lessonId, sequence: event.sequence, result: body as unknown as Record<string, unknown> };
      this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events: [event], fresh: true };
    });
  }

  private questionForSubmission(lessonId: string, target: PhotoAnswerTarget): Row {
    const qrow = this.db.get("SELECT * FROM questions WHERE id = ? AND version = ? AND lesson_id = ?", target.questionId, target.questionVersion, lessonId);
    if (!qrow) throw new CommandRejected("question_not_found", "Question not found in this lesson", 404);
    const latest = Number(this.db.get("SELECT MAX(version) AS v FROM questions WHERE id = ?", target.questionId)!.v);
    if (latest !== target.questionVersion) {
      throw new CommandRejected("question_version_stale", `The question changed (now version ${latest}). Read it again before checking your answer.`, 409);
    }
    return qrow;
  }

  /** Part of message.send's transaction, before its receipt is saved. */
  submitPhotoIn(message: Message, target: PhotoAnswerTarget, commandId: string) {
    const { lessonId, attachments } = message;
    if (!attachments?.length) throw new InvalidPayload("body.attachments: attach your answer first");
    const question = toQuestion(this.questionForSubmission(lessonId, target));
    const sequence = Number(this.store.lessonRow(lessonId).last_sequence);
    const revisions = this.db.all("SELECT id, revision FROM canvas_objects WHERE lesson_id = ? AND deleted = 0", lessonId);
    const objectRevisions = Object.fromEntries(revisions.map((row) => [s(row.id), Number(row.revision)]));
    return this.recordAttemptIn(question, sequence, objectRevisions, [], null, {
      kind: "photo", status: "ungraded", correct: false, feedback: "Your photo answer was saved.",
      messageId: message.id, attachments,
    }, commandId);
  }

  private recordAttemptIn(
    question: Question, canvasSequence: number, objectRevisions: Attempt["objectRevisions"],
    selected: SelectedPosition[], answer: string | null, result: AnswerResult, commandId: string,
  ) {
    const { lessonId } = question;
    const prior = this.db.all("SELECT id, result_json, sequence FROM attempts WHERE question_id = ? ORDER BY number", question.id);
    const help = this.db.all(
      "SELECT * FROM question_evidence WHERE question_id = ? AND kind IN ('hint', 'reveal', 'clarification') ORDER BY sequence",
      question.id,
    );
    const coaching = this.db.all(
      `SELECT json_extract(result_json, '$.coaching.note.id') AS id, MIN(sequence) AS sequence
       FROM events WHERE lesson_id = ? AND type = 'coaching.changed'
         AND json_extract(result_json, '$.coaching.question.id') = ?
         AND json_extract(result_json, '$.coaching.question.version') = ?
         AND json_extract(result_json, '$.coaching.note.id') IS NOT NULL
       GROUP BY id`,
      lessonId, question.id, question.version,
    );
    // Everything seen before this submission, in the order it was seen.
    const assistance: AssistanceSeen[] = [
      ...prior.flatMap((r) => {
        const { status } = JSON.parse(s(r.result_json)) as AnswerResult;
        return status === "ungraded" ? [] : [{ seq: Number(r.sequence), seen: { kind: "feedback", attemptId: s(r.id), status } as const }];
      }),
      ...coaching.map((r) => ({ seq: Number(r.sequence), seen: { kind: "coaching", noteId: s(r.id) } as const })),
      ...help.map((r) => ({
        seq: Number(r.sequence),
        seen: (r.kind === "hint"
          ? { kind: "hint", evidenceId: s(r.id), level: Number(r.hint_level) }
          : { kind: s(r.kind), evidenceId: s(r.id) }) as AssistanceSeen,
      })),
    ]
      .sort((a, b) => a.seq - b.seq)
      .map((x) => x.seen);
    const now = utcnow();
    const attempt: Attempt = {
      id: newId("att"),
      lessonId,
      questionId: question.id,
      questionVersion: question.version,
      number: prior.length + 1,
      selected,
      canvasSequence,
      objectRevisions,
      assistance,
      result,
      submittedAt: now,
      revisionOf: prior.length ? s(prior.at(-1)!.id) : null,
      sequence: canvasSequence + 1,
      answer,
    };
    return { attempt, event: this.insertAttemptIn(attempt, commandId) };
  }

  private insertAttemptIn(attempt: Attempt, commandId: string): LessonEvent {
    this.requireDiagnosticOpen(attempt.lessonId);
    const preservesDraft = attempt.offline && "kind" in attempt.result
      && (attempt.result.kind === "open_text" || attempt.result.kind === "choice");
    if (!preservesDraft) {
      this.db.run("DELETE FROM question_answer_drafts WHERE question_id = ? AND question_version = ?", attempt.questionId, attempt.questionVersion);
    }
    const event = this.store.appendEvent(attempt.lessonId, "attempt.submitted", commandId, { attempt });
    if (event.sequence !== attempt.sequence) throw new Error("attempt sequence out of order");
    this.db.run(
      `INSERT INTO attempts (id, lesson_id, question_id, question_version, number, canvas_sequence, object_revisions_json,
         selected_json, assistance_json, result_json, command_id, sequence, submitted_at, revision_of, answer, offline_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      attempt.id,
      attempt.lessonId,
      attempt.questionId,
      attempt.questionVersion,
      attempt.number,
      attempt.canvasSequence,
      JSON.stringify(attempt.objectRevisions),
      JSON.stringify(attempt.selected),
      JSON.stringify(attempt.assistance),
      JSON.stringify(attempt.result),
      commandId,
      event.sequence,
      attempt.submittedAt,
      attempt.revisionOf,
      attempt.answer,
      attempt.offline ? JSON.stringify(attempt.offline) : null,
    );
    return event;
  }

  /** Record a downloaded answer against its frozen question and diagram in the upload transaction. */
  recordOfflineIn(qrow: Row, objects: CanvasObject[], explanation: string | null, upload: PracticeUpload): LessonEvent[] {
    const question = toQuestion(qrow);
    const { lessonId } = question;
    const events: LessonEvent[] = [];
    const assistance: AssistanceSeen[] = [];
    const reveal = () => {
      if (explanation === null) throw new InvalidPayload("This downloaded question has no explanation to reveal.");
      const { evidence, event } = this.appendEvidenceIn(qrow, { kind: "reveal" }, { author: "learner" },
        newId("cmd"), null, null, { text: explanation });
      events.push(event);
      return evidence.id;
    };
    if (upload.revealOrder === "before") assistance.push({ kind: "reveal", evidenceId: reveal() });

    const previous = this.db.get("SELECT number FROM attempts WHERE question_id = ? ORDER BY number DESC LIMIT 1", question.id);
    const criteria = criteriaOf(qrow);
    const selected: SelectedPosition[] = "marks" in upload.answer
      ? upload.answer.marks.map((point) => ({ ...point, objectId: newId("mark"), revision: 1 })) : [];
    const answer = "text" in upload.answer ? upload.answer.text : null;
    let result: AnswerResult;
    if (criteria.kind === "numeric" && answer !== null) {
      result = gradeNumericAnswer(criteria, answer, parseNumberAnswer(answer)!);
    } else if (criteria.kind === "open_text" && answer !== null) {
      result = { kind: "open_text", status: "ungraded", correct: false, feedback: "Your response was saved for tutor review." };
    } else if ((criteria.kind === "single_choice" || criteria.kind === "multiple_choice") && "choices" in upload.answer) {
      result = gradeChoiceAnswer(criteria, upload.answer.choices);
    } else if (criteria.kind === "ring_intersection" && "marks" in upload.answer) {
      const rings = criteria.ringIds.map((id) => objects.find((object) => object.id === id)!);
      result = gradeRingAnswer(rings.map(ringCircle), selected, criteria.tolerance);
    } else {
      throw new InvalidPayload("The answer doesn't match the downloaded question.");
    }
    events.push(this.insertAttemptIn({
      id: upload.attemptId, lessonId, questionId: question.id, questionVersion: question.version,
      number: Number(previous?.number ?? 0) + 1, revisionOf: null,
      selected, answer, result, assistance, canvasSequence: Number(qrow.sequence),
      objectRevisions: Object.fromEntries(objects.map((o) => [o.id, o.revision])),
      submittedAt: upload.answeredAt, sequence: Number(this.store.lessonRow(lessonId).last_sequence) + 1,
      offline: { downloadId: upload.downloadId, revealOrder: upload.revealOrder },
    }, upload.attemptId));
    if (upload.revealOrder === "after") reveal();
    return events;
  }

  private record(lessonId: string, cmd: RecordEvidenceCommand, actor: Actor): Outcome {
    const turnId = actor.author === "tutor" ? actor.turnId : null;
    const digest = payloadHash(`lesson:${lessonId}`, { ...cmd, author: actor.author, turnId });
    return this.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      const { evidence, event } = this.recordIn(lessonId, cmd.questionId, cmd.evidence, actor, cmd.commandId, cmd.questionVersion);
      const body: RecordEvidenceResult = { evidence };
      const receipt: Receipt = { commandId: cmd.commandId, lessonId, sequence: event.sequence, result: body as unknown as Record<string, unknown> };
      this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events: [event], fresh: true };
    });
  }

  /**
   * Validate and append one evidence record with its event, inside the
   * caller's write transaction. The caller owns the receipt: `question.record`
   * saves a command receipt, the tutor's `record_evidence` tool a tool receipt.
   */
  recordIn(lessonId: string, questionId: string, input: EvidenceInput, actor: Actor, commandId: string, expectedVersion?: number): { evidence: Evidence; event: LessonEvent } {
    const turnId = actor.author === "tutor" ? actor.turnId : null;
    this.store.lessonRow(lessonId);
    let messageId: string | null = null;
    if (turnId !== null) {
      const turn = this.db.get("SELECT learner_message_id FROM turns WHERE id = ? AND lesson_id = ?", turnId, lessonId);
      if (!turn) throw new CommandRejected("not_found", "Turn not found in this lesson", 404);
      messageId = s(turn.learner_message_id);
    }
    const qrow = this.db.get("SELECT * FROM questions WHERE id = ? AND lesson_id = ? ORDER BY version DESC LIMIT 1", questionId, lessonId);
    if (!qrow) throw new CommandRejected("question_not_found", "Question not found in this lesson", 404);
    if (expectedVersion !== undefined && expectedVersion !== Number(qrow.version)) {
      throw new CommandRejected("question_version_stale", "The tutor changed this question. Read it again before continuing.", 409);
    }
    return this.appendEvidenceIn(qrow, input, actor, commandId, turnId, messageId, this.evidenceFields(lessonId, qrow, input));
  }

  private appendEvidenceIn(qrow: Row, input: EvidenceInput, actor: Actor, commandId: string, turnId: string | null, messageId: string | null, fields: Row) {
    const lessonId = s(qrow.lesson_id);
    // A correction reads an attempt that is already submitted, so review can still land after the finish.
    if (input.kind !== "correction") this.requireDiagnosticOpen(lessonId);
    const questionId = s(qrow.id);
    const now = utcnow();
    const row: Row = {
      id: newId("evd"),
      lesson_id: lessonId,
      question_id: questionId,
      question_version: Number(qrow.version),
      kind: input.kind,
      author: actor.author,
      turn_id: turnId,
      message_id: messageId,
      text: fields.text ?? null,
      hint_level: fields.hint_level ?? null,
      reason: fields.reason ?? null,
      attempt_id: fields.attempt_id ?? null,
      interpretation: fields.interpretation ?? null,
      supersedes_id: fields.supersedes_id ?? null,
      command_id: commandId,
      sequence: Number(this.store.lessonRow(lessonId).last_sequence) + 1,
      created_at: now,
    };
    const evidence = toEvidence(row);
    const event = this.store.appendEvent(lessonId, "evidence.recorded", commandId, { evidence }, now);
    if (event.sequence !== evidence.sequence) throw new Error("evidence sequence out of order");
    const cols = Object.keys(row);
    this.db.run(`INSERT INTO question_evidence (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => row[c] ?? null));
    // Text the learner sent from the card is no longer a draft.
    if (actor.author === "learner" && (input.kind === "clarification" || input.kind === "thought")) {
      this.db.run("DELETE FROM question_drafts WHERE question_id = ? AND text IN (?, ?)", questionId, input.text, input.text.trim());
    }
    return { evidence, event };
  }

  /** Validate one evidence input and choose what the host adds (hint level and text, reveal text, superseded correction). */
  private evidenceFields(lessonId: string, qrow: Row, input: EvidenceInput): Row {
    const questionId = s(qrow.id);
    switch (input.kind) {
      case "clarification":
      case "thought":
        return { text: input.text.trim() };
      case "skip":
        return { reason: input.reason?.trim() || null };
      case "hint": {
        const hints = hintsOf(qrow);
        const shown = Number(this.db.get("SELECT COUNT(*) AS n FROM question_evidence WHERE question_id = ? AND question_version = ? AND kind = 'hint'", questionId, Number(qrow.version))!.n);
        if (shown >= hints.length) {
          throw new CommandRejected("no_more_hints", "That was the last hint. Show answer reveals the solution.", 409);
        }
        return { hint_level: shown + 1, text: hints[shown]! };
      }
      case "reveal":
        return { text: this.revealText(lessonId, qrow) };
      case "correction": {
        const attempt = this.db.get("SELECT 1 FROM attempts WHERE id = ? AND question_id = ?", input.attemptId, questionId);
        if (!attempt) throw new CommandRejected("attempt_not_found", "That attempt isn't on this question.", 404);
        const previous = this.db.get(
          "SELECT id FROM question_evidence WHERE attempt_id = ? AND kind = 'correction' ORDER BY sequence DESC LIMIT 1",
          input.attemptId,
        );
        return { text: input.text.trim(), attempt_id: input.attemptId, interpretation: input.interpretation, supersedes_id: previous?.id ?? null };
      }
    }
  }

  /**
   * A practice question (S13) must name a card saved in this lesson. It tests
   * the same idea, so its skill and topic default to the card's question's.
   * A practice question may not practise another practice question's card
   * under a different skill.
   */
  private practiceQuestion(lessonId: string, cmd: OpenQuestionCommand): OpenQuestionCommand {
    const card = this.db.get(
      `SELECT q.* FROM bank_cards c JOIN questions q ON q.id = c.question_id AND q.version = c.question_version
       WHERE c.id = ? AND c.lesson_id = ?`,
      cmd.practiceOf!,
      lessonId,
    );
    if (!card) throw new CommandRejected("card_not_found", "practiceOf: no saved card with this ID in this lesson", 404);
    if (cmd.target) throw new InvalidPayload("practiceOf: a practice question doesn't also target an observation");
    if (cmd.questionId === card.id) throw new InvalidPayload("questionId: a practice question needs a new question ID");
    const original = toQuestion(card);
    if (cmd.skill && cmd.skill.id !== original.skill.id) {
      throw new InvalidPayload(`skill: practice tests the same idea as the card (${original.skill.id})`);
    }
    return { ...cmd, skill: cmd.skill ?? original.skill, topic: cmd.topic ?? original.topic ?? undefined };
  }

  private followUpTarget(lessonId: string, cmd: OpenQuestionCommand, topic: string | null, ref: NonNullable<OpenQuestionCommand["followUpTo"]>): Question["target"] {
    if (!topic || !cmd.skill) return null;
    const table = ref.kind === "attempt" ? "attempts" : "question_evidence";
    const source = this.db.get(`SELECT q.id, q.lesson_id FROM ${table} e
      JOIN questions q ON q.id = e.question_id AND q.version = e.question_version AND q.lesson_id = e.lesson_id
      WHERE e.id = ? AND q.topic = ? AND q.skill_id = ?`, ref.id, topic, cmd.skill.id);
    if (!source || source.id === cmd.questionId) return null;
    if (source.lesson_id !== lessonId && !this.hasTopic(lessonId, topic)) return null;

    const matches = this.db.all(`SELECT o.id, o.unresolved_step FROM observations o
      WHERE o.topic = ? AND o.skill_id = ?
        AND (o.question_id IS NULL OR o.question_id = ?) AND ${CURRENT_OBSERVATION}
        AND EXISTS (SELECT 1 FROM json_each(o.evidence_json) ref
          WHERE json_extract(ref.value, '$.kind') = ? AND json_extract(ref.value, '$.id') = ?)
      LIMIT 2`, topic, cmd.skill.id, s(source.id), ref.kind, ref.id);
    const match = matches[0];
    if (matches.length !== 1 || !match?.unresolved_step) return null;
    return { observationId: s(match.id), step: s(match.unresolved_step), freshFor: s(source.id) };
  }

  private hasTopic(lessonId: string, topic: string): boolean {
    return !!this.db.get(
      `SELECT 1 FROM observations WHERE lesson_id = ? AND topic = ?
       UNION SELECT 1 FROM questions WHERE lesson_id = ? AND topic = ?`,
      lessonId, topic, lessonId, topic,
    );
  }

  /**
   * A fresh exercise must target an observation this lesson can see: one of
   * its own, or one on the same topic from another lesson (the retrieval scope).
   */
  private checkTarget(lessonId: string, target: { observationId: string; step: string; freshFor?: string }, topic: string | null): void {
    const obs = this.db.get(`SELECT lesson_id, topic, unresolved_step FROM observations o WHERE id = ?
      AND ${CURRENT_OBSERVATION}`, target.observationId);
    if (!obs) throw new CommandRejected("observation_not_found", "target.observationId: no such observation", 404);
    if (obs.lesson_id !== lessonId && !this.hasTopic(lessonId, s(obs.topic))) {
      throw new CommandRejected("observation_not_found", "target.observationId: not an observation this lesson can use", 404);
    }
    if (!obs.unresolved_step) throw new InvalidPayload("target: observation has no unresolved step");
    if (topic !== obs.topic) throw new InvalidPayload("target: exercise and observation must have the same topic");
    if (target.freshFor) {
      const orig = this.db.get("SELECT topic FROM questions WHERE id = ? ORDER BY version DESC LIMIT 1", target.freshFor);
      if (!orig || orig.topic !== obs.topic) {
        throw new CommandRejected("question_not_found", "target.freshFor: question not found in this lesson or topic", 404);
      }
    }
  }

  /** The reveal for a ring question without an authored solution: where its rings meet on the canvas now. */
  private revealText(lessonId: string, qrow: Row): string {
    const criteria = criteriaOf(qrow);
    if (criteria.kind !== "ring_intersection") return this.practiceExplanation(qrow, []);
    const rings = criteria.ringIds
      .map((id) => this.db.get("SELECT * FROM canvas_objects WHERE id = ? AND lesson_id = ? AND deleted = 0", id, lessonId))
      .filter((r): r is Row => !!r)
      .map(toCanvasObject);
    if (rings.length !== criteria.ringIds.length || rings.some((r) => r.kind !== "ring")) {
      throw new CommandRejected("ring_missing", "A ring in this question was removed, so its answer can't be shown. Restore it first.", 409);
    }
    return this.practiceExplanation(qrow, rings);
  }

  practiceExplanation(qrow: Row, objects: CanvasObject[]): string {
    if (qrow.solution) return s(qrow.solution);
    const criteria = criteriaOf(qrow);
    if (criteria.kind === "numeric") return `The answer is ${fmtNumber(criteria.value)}${criteria.unit ? ` ${criteria.unit}` : ""}.`;
    if ("key" in criteria) {
      const options = questionOptions(toQuestion(qrow).criteria)!;
      return choiceKey(criteria).map((index) => options[index]!).join("\n\n");
    }
    if (criteria.kind !== "ring_intersection") {
      throw new CommandRejected("no_solution", "This question has no authored solution.", 409);
    }
    const rings = criteria.ringIds.map((id) => objects.find((o) => o.id === id && o.kind === "ring"));
    if (rings.some((ring) => !ring)) throw new CommandRejected("ring_missing", "A ring is missing from the saved diagram.", 409);
    const names = rings.map((r) => r!.text || r!.id).join(", ");
    const points = commonIntersections(rings.map((r) => ringCircle(r!)), Math.max(1e-6, criteria.tolerance / 4));
    if (!points.length) return `${names} don't all meet, so no position is on every ring.`;
    const list = points.map((p) => `(${fmt(p.x)}, ${fmt(p.y)})`).join(" and ");
    return `${names} all meet at ${points.length === 1 ? "one point" : `${points.length} points`}: ${list}. Mark ${points.length === 1 ? "it" : "each of them"}.`;
  }
}

/**
 * Question reads. Returns null when the route isn't a question route.
 *   GET /lessons/{id}/questions
 *   GET /lessons/{id}/skills                 → per-skill status (S11)
 *   GET /lessons/{id}/attempts/{attemptId}   → { attempt, question, objects } (the submitted canvas)
 *   PUT /lessons/{id}/questions/{qid}/draft  → { draft } (latest only; empty text clears it)
 */
export async function questionRoute(
  questions: QuestionStore,
  method: string,
  route: string,
  body: () => Promise<unknown>,
): Promise<{ status: number; body: unknown } | null> {
  const answerDraft = /^\/lessons\/([^/]+)\/questions\/([^/]+)\/answer-draft$/.exec(route);
  if (answerDraft && method === "PUT") {
    const request = await body();
    const questionId = decodeURIComponent(answerDraft[2]!);
    const error = objectIdCheck(questionId, "questionId") ?? answerDraftRequest(request, "body");
    if (error) throw new InvalidPayload(error);
    const { version, lastAttempt, input } = request as { version: number; lastAttempt: number; input: AnswerInput };
    questions.saveAnswerDraft(decodeURIComponent(answerDraft[1]!), questionId, version, lastAttempt, input);
    return { status: 200, body: {} };
  }
  const d = /^\/lessons\/([^/]+)\/questions\/([^/]+)\/draft$/.exec(route);
  if (d) {
    if (method !== "PUT") return { status: 405, body: { error: { code: "bad_request", message: "Method not allowed" } } };
    const qid = decodeURIComponent(d[2]!);
    const err = objectIdCheck(qid, "questionId");
    if (err) throw new InvalidPayload(err);
    const { text } = parseSaveDraft(await body());
    return { status: 200, body: { draft: questions.saveDraft(decodeURIComponent(d[1]!), qid, text) } };
  }
  const k = /^\/lessons\/([^/]+)\/skills$/.exec(route);
  if (k) {
    if (method !== "GET" && method !== "HEAD") return { status: 405, body: { error: { code: "bad_request", message: "Method not allowed" } } };
    return { status: 200, body: questions.skills(decodeURIComponent(k[1]!)) };
  }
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
