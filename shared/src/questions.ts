/**
 * Questions and attempts (S10): a versioned prompt with answer criteria, and
 * the learner's explicit submissions. Learner evidence (S11): every other
 * action on a question — clarification, thinking aloud, hint, reveal, skip and
 * a correction of how an attempt was read — as its own append-only record.
 *
 * Marking the diagram only changes the canvas (a draft). **Check my answer**
 * sends `question.submit`, which records one attempt: the selected positions,
 * the exact canvas version they were on (lesson sequence plus each object's
 * revision), the help already seen and the host's grading — in one
 * transaction. Later edits make new revisions; the attempt keeps pointing at
 * the version it was graded on, which the history preview can reopen.
 */
import type { SCHEMA_VERSION } from "./host.ts";
import type { RingAnswerResult } from "./rings.ts";

/** Grade the positions of candidate marks against where the listed rings all meet (computed at submission). */
export interface RingIntersectionCriteria {
  kind: "ring_intersection";
  ringIds: string[];
  /** World units: how close a mark must be to a computed intersection. */
  tolerance: number;
}

export type AnswerCriteria = RingIntersectionCriteria;

export type QuestionKind = "diagram_selection";

/** The skill a question tests. Questions that share an `id` share one skill status. */
export interface QuestionSkill {
  id: string;
  label: string;
}

/** One version of a question. Changing the prompt, criteria, skill or hints makes a new version; attempts name the version they answered. */
export interface Question {
  id: string;
  lessonId: string;
  version: number;
  kind: QuestionKind;
  prompt: string;
  criteria: AnswerCriteria;
  author: "learner" | "tutor";
  /** The tutor turn that asked it. */
  turnId: string | null;
  createdAt: string;
  /** What it tests (S11). Defaults to the question itself. */
  skill: QuestionSkill;
  /** How many progressive hints exist. Their text stays on the host until each is requested. */
  hintCount: number;
}

/** A mark as submitted: its object, the revision it was at and its position. */
export interface SelectedPosition {
  objectId: string;
  revision: number;
  x: number;
  y: number;
}

/** Help the learner had already seen when submitting: feedback on earlier attempts, and hints, reveals and clarifications. */
export type AssistanceSeen =
  | { kind: "feedback"; attemptId: string; status: RingAnswerResult["status"] }
  | { kind: "hint"; evidenceId: string; level: number }
  | { kind: "reveal"; evidenceId: string }
  | { kind: "clarification"; evidenceId: string };

export interface Attempt {
  id: string;
  lessonId: string;
  questionId: string;
  questionVersion: number;
  /** 1-based within the question. */
  number: number;
  selected: SelectedPosition[];
  /** The canvas version this attempt was made on: GET /canvas?atSequence=canvasSequence reproduces it. */
  canvasSequence: number;
  /** Revision of every live object at canvasSequence (the exact diagram revision). */
  objectRevisions: Record<string, number>;
  assistance: AssistanceSeen[];
  result: RingAnswerResult;
  submittedAt: string;
  /** A revision: the attempt this one follows (the earlier attempt is kept as it was). Null for the first answer. */
  revisionOf: string | null;
  /** Lesson event sequence of the submission (orders attempts among the other evidence). */
  sequence: number;
}

// ---------------------------------------------------------------- learner evidence (S11)

/**
 * What a question's evidence says about its skill:
 *  - unknown: not tested (no assessed attempt — a skip or a reveal alone stays here);
 *  - difficulty: attempted, not yet right;
 *  - with_help: answered correctly after a hint or a reveal;
 *  - independent: answered correctly with no hint or reveal seen.
 */
export type SkillStatus = "unknown" | "difficulty" | "with_help" | "independent";

export type EvidenceKind = "clarification" | "thought" | "hint" | "reveal" | "skip" | "correction";

interface EvidenceBase<K extends EvidenceKind> {
  id: string;
  lessonId: string;
  questionId: string;
  questionVersion: number;
  kind: K;
  /** Who recorded it: the learner from the question card, or the tutor from what the learner said in chat. */
  author: "learner" | "tutor";
  /** The tutor turn that recorded it (author tutor). */
  turnId: string | null;
  /** The learner's chat message the tutor recorded it from, so the exchange can be found again. */
  messageId: string | null;
  sequence: number;
  createdAt: string;
}

/** The learner asked what something in the question means. */
export type ClarificationEvidence = EvidenceBase<"clarification"> & { text: string };
/** The learner shared working or thought aloud (their own reasoning, not help). */
export type ThoughtEvidence = EvidenceBase<"thought"> & { text: string };
/** A hint, recorded before it was shown. Levels are progressive: 1, 2, … up to the question's hintCount. */
export type HintEvidence = EvidenceBase<"hint"> & { level: number; text: string };
/** The learner chose to see the solution. Later correct answers count as assisted. */
export type RevealEvidence = EvidenceBase<"reveal"> & { text: string };
/** The learner skipped the question. Its skill stays unknown. */
export type SkipEvidence = EvidenceBase<"skip"> & { reason: string | null };
/**
 * A plain-language correction of how an attempt was interpreted ("I guessed
 * that one"). It never changes the attempt; it supersedes the previous
 * correction of the same attempt, if any.
 */
export type CorrectionEvidence = EvidenceBase<"correction"> & {
  attemptId: string;
  text: string;
  interpretation: SkillStatus;
  supersedes: string | null;
};

export type Evidence = ClarificationEvidence | ThoughtEvidence | HintEvidence | RevealEvidence | SkipEvidence | CorrectionEvidence;

/** What to record. The host fills in hint and reveal text (they are recorded before they are shown). */
export type EvidenceInput =
  | { kind: "clarification"; text: string }
  | { kind: "thought"; text: string }
  | { kind: "hint" }
  | { kind: "reveal" }
  | { kind: "skip"; reason?: string }
  | { kind: "correction"; attemptId: string; text: string; interpretation: SkillStatus };

/**
 * The learner's unsent work on a question: latest only, overwritten, never
 * evidence. (Marks on the canvas are the diagram's own draft.)
 */
export interface QuestionDraft {
  questionId: string;
  text: string;
  updatedAt: string;
}

/** Why a status is what it is: the attempt it rests on and the correction applied to it, if any. */
export interface StatusBasis {
  status: SkillStatus;
  attemptId: string | null;
  correctionId: string | null;
}

/** One skill's status across the lesson's questions. GET /lessons/{id}/skills */
export interface SkillState {
  skill: QuestionSkill;
  status: SkillStatus;
  questionIds: string[];
  /** The attempt (and correction) the status rests on; null when unknown. */
  attemptId: string | null;
  correctionId: string | null;
  attempts: number;
  hints: number;
  reveals: number;
  skips: number;
}

export interface LessonSkills {
  lessonId: string;
  skills: SkillState[];
}

/** A question (latest version) with its attempts and other evidence, oldest first. GET /lessons/{id}/questions */
export interface QuestionState {
  question: Question;
  attempts: Attempt[];
  /** Every non-attempt record, in lesson order. */
  evidence: Evidence[];
  /** This question's own status (before combining by skill). */
  status: StatusBasis;
  draft: QuestionDraft | null;
}

export interface LessonQuestions {
  lessonId: string;
  questions: QuestionState[];
}

// ---------------------------------------------------------------- commands

/**
 * Ask a question (the tutor, from a turn). Opening the same `questionId` again
 * with a different prompt or criteria adds a version; the same content is a no-op.
 */
export interface OpenQuestionCommand {
  commandId: string;
  kind: "question.open";
  questionId: string;
  prompt: string;
  criteria: AnswerCriteria;
  /** What it tests; questions sharing a skill ID share a status. Defaults to the question. */
  skill?: QuestionSkill;
  /** Progressive hints, shown one at a time and only when asked for. Defaults to general hints for the criteria. */
  hints?: string[];
  /** Shown on Reveal. Defaults to the computed positions. */
  solution?: string;
}

/** Check my answer: submit these candidate marks for this question version. */
export interface SubmitAnswerCommand {
  commandId: string;
  kind: "question.submit";
  questionId: string;
  questionVersion: number;
  /** The mark objects the learner is submitting (each must be a live mark in this lesson). */
  markIds: string[];
  /** Reject if any live object differs from the canvas the learner reviewed. */
  expectedRevisions?: Record<string, number>;
}

/**
 * Record learner evidence on a question: Hint, Show answer, Skip, a question
 * about the question or shared working. From the card (the learner) or from a
 * tutor turn that heard it in chat. Hint and reveal results carry the text to
 * show, recorded first; a retried command ID returns the same record.
 */
export interface RecordEvidenceCommand {
  commandId: string;
  kind: "question.record";
  questionId: string;
  questionVersion?: number;
  evidence: EvidenceInput;
}

export type QuestionCommand = OpenQuestionCommand | SubmitAnswerCommand | RecordEvidenceCommand;

export function isQuestionCommand(cmd: { kind: string }): cmd is QuestionCommand {
  return cmd.kind === "question.open" || cmd.kind === "question.submit" || cmd.kind === "question.record";
}

export interface RecordEvidenceResult {
  evidence: Evidence;
}

export interface OpenQuestionResult {
  question: Question;
}

export interface SubmitAnswerResult {
  attempt: Attempt;
}

// ---------------------------------------------------------------- events

interface QuestionEventBase<T extends string, R> {
  schemaVersion: typeof SCHEMA_VERSION;
  sequence: number;
  type: T;
  lessonId: string;
  commandId: string | null;
  result: R;
}

export type QuestionOpenedEvent = QuestionEventBase<"question.opened", { question: Question }>;
export type AttemptSubmittedEvent = QuestionEventBase<"attempt.submitted", { attempt: Attempt }>;
export type EvidenceRecordedEvent = QuestionEventBase<"evidence.recorded", { evidence: Evidence }>;
export type QuestionEvent = QuestionOpenedEvent | AttemptSubmittedEvent | EvidenceRecordedEvent;

export function isQuestionEvent(event: { type: string }): event is QuestionEvent {
  return event.type === "question.opened" || event.type === "attempt.submitted" || event.type === "evidence.recorded";
}

/** Plain-language status names for the card and the tutor. */
export const SKILL_STATUS_TEXT: Record<SkillStatus, string> = {
  unknown: "Not tested yet",
  difficulty: "Still working on it",
  with_help: "Solved with help",
  independent: "Solved on your own",
};

const STATUS_RANK: Record<SkillStatus, number> = { unknown: 0, difficulty: 1, with_help: 2, independent: 3 };

/**
 * A question's status from its evidence. Each attempt is read as: correct with
 * no hint or reveal seen → independent; correct after one → with_help; else
 * difficulty. The latest correction of an attempt replaces that reading. The
 * question takes its strongest reading; with no assessed attempt (only skips,
 * reveals, hints or nothing) it is unknown — never failed.
 */
export function questionStatus(attempts: readonly Attempt[], evidence: readonly Evidence[], version?: number): StatusBasis {
  const corrections = new Map<string, CorrectionEvidence>();
  for (const e of evidence) if (e.kind === "correction") corrections.set(e.attemptId, e); // latest wins (evidence is in order)
  let best: StatusBasis = { status: "unknown", attemptId: null, correctionId: null };
  for (const a of attempts) {
    if (version !== undefined && a.questionVersion !== version) continue;
    const correction = corrections.get(a.id);
    const helped = a.assistance.some((x) => x.kind === "hint" || x.kind === "reveal");
    const read: SkillStatus = correction ? correction.interpretation : !a.result.correct ? "difficulty" : helped ? "with_help" : "independent";
    if (STATUS_RANK[read] >= STATUS_RANK[best.status]) {
      best = { status: read, attemptId: a.id, correctionId: correction?.id ?? null };
    }
  }
  return best;
}

/** Combine question statuses for one skill: the strongest wins; unknown only when nothing was assessed. */
export function strongest(a: StatusBasis, b: StatusBasis): StatusBasis {
  return STATUS_RANK[b.status] > STATUS_RANK[a.status] || (!a.attemptId && b.attemptId) ? b : a;
}

/**
 * The question the learner is on: the first one asked that is neither answered
 * correctly nor skipped; the latest one when all are settled. The card opens on
 * it, and a hint asked for in chat applies to it.
 */
export function activeQuestion<T extends Pick<QuestionState, "question" | "attempts" | "evidence">>(states: readonly T[]): T | null {
  return states.find((q) => !q.attempts.some((a) => a.questionVersion === q.question.version && a.result.correct) && !q.evidence.some((e) => e.questionVersion === q.question.version && e.kind === "skip")) ?? states.at(-1) ?? null;
}
