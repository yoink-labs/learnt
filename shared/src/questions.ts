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
import type { Attachment } from "./assets.ts";
import type { RevealOrder } from "./offlinePractice.ts";
import type { SCHEMA_VERSION } from "./host.ts";
import type { RingAnswerResult } from "./rings.ts";

/** Grade the positions of candidate marks against where the listed rings all meet (computed at submission). */
export interface RingIntersectionCriteria {
  kind: "ring_intersection";
  ringIds: string[];
  /** World units: how close a mark must be to a computed intersection. */
  tolerance: number;
}

/**
 * Grade a typed number or fraction (S12): "11/12", "0.9167", "1 1/2" or
 * `\frac{11}{12}` all parse. Correct when within `tolerance` of `value`.
 */
export interface NumericCriteria {
  kind: "numeric";
  value: number;
  tolerance: number;
  /** Shown beside the answer box ("km/h"). */
  unit?: string;
}

export type ChoiceKind = "true_false" | "single_choice" | "multiple_choice";
export type WrittenKind = "open_text" | "code";
export type ChoiceCriteria =
  | { kind: "true_false"; key: boolean }
  | { kind: "single_choice" | "multiple_choice"; options: string[]; key: number[] };

export type WrittenCriteria = { kind: WrittenKind; rubric: string };
export type AnswerCriteria = RingIntersectionCriteria | NumericCriteria | ChoiceCriteria | WrittenCriteria;
export type QuestionKind = "diagram_selection" | "numeric" | ChoiceKind | WrittenKind;

/** Only the details needed to answer, with grading criteria held by the host. */
export type QuestionPresentation =
  | RingIntersectionCriteria
  | Omit<NumericCriteria, "value">
  | { kind: "true_false" | WrittenKind }
  | { kind: "single_choice" | "multiple_choice"; options: string[] };

export const QUESTION_KIND_LABEL: Record<QuestionKind, string> = {
  diagram_selection: "Diagram",
  numeric: "Typed answer",
  true_false: "True or false",
  single_choice: "Single choice",
  multiple_choice: "Multiple choice",
  open_text: "Open response",
  code: "Code response",
};

export function questionOptions(criteria: QuestionPresentation): readonly string[] | undefined {
  if (criteria.kind === "true_false") return ["True", "False"];
  if ("options" in criteria) return criteria.options;
}

/**
 * A fresh exercise (S12): a new question aimed at the step an observation
 * left unresolved. It has its own ID, versions and attempts; the question it
 * practises keeps its own.
 */
export interface ExerciseTarget {
  /** The observation (or the correction that replaced it) that named the step. */
  observationId: string;
  /** The unresolved step, in words. */
  step: string;
  /** The question whose step this practises, when there is one. */
  freshFor: string | null;
}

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
  criteria: QuestionPresentation;
  /** Absent on older cards, whose reveal was always available. */
  canReveal?: boolean;
  author: "learner" | "tutor";
  /** The tutor turn that asked it. */
  turnId: string | null;
  createdAt: string;
  /** What it tests (S11). Defaults to the question itself. */
  skill: QuestionSkill;
  /** How many progressive hints exist. Their text stays on the host until each is requested. */
  hintCount: number;
  /** The subject area observations are filed under ("gps", "fractions"), so later lessons on it can find them (S12). */
  topic: string | null;
  /** Set on a fresh exercise: the unresolved step it targets (S12). */
  target: ExerciseTarget | null;
  /** Set on a practice question: the saved card it practises (S13). Absent on questions asked before S13. */
  practiceOf?: string | null;
}

/** A typed answer's grade (numeric questions). The expected value stays on the host. */
export interface NumericAnswerResult {
  kind: "numeric";
  status: "correct" | "incorrect";
  correct: boolean;
  /** The submitted text, trimmed. */
  given: string;
  /** What it was read as. */
  value: number;
  feedback: string;
}

/** An original photo submission, kept as evidence before any interpretation. */
export interface PhotoAnswerResult {
  kind: "photo";
  status: "ungraded";
  correct: false;
  feedback: string;
  messageId: string;
  attachments: Attachment[];
}

export interface QuestionVersionRef {
  questionId: string;
  questionVersion: number;
}

export type PhotoAnswerTarget = QuestionVersionRef;

export interface ChoiceAnswerResult {
  kind: "choice";
  status: "correct" | "incorrect";
  correct: boolean;
  /** Zero-based indices and display labels from the exact submitted version. */
  choices: number[];
  labels: string[];
  feedback: string;
}

export interface WrittenAnswerResult {
  kind: WrittenKind;
  status: "ungraded";
  correct: false;
  feedback: string;
}

export type AnswerResult = RingAnswerResult | NumericAnswerResult | PhotoAnswerResult | ChoiceAnswerResult | WrittenAnswerResult;

export function isNumericResult(r: AnswerResult): r is NumericAnswerResult {
  return (r as NumericAnswerResult).kind === "numeric";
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
  | { kind: "feedback"; attemptId: string; status: Exclude<AnswerResult["status"], "ungraded"> }
  | { kind: "hint"; evidenceId: string; level: number }
  | { kind: "reveal"; evidenceId: string }
  | { kind: "clarification"; evidenceId: string }
  | { kind: "coaching"; noteId: string };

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
  result: AnswerResult;
  /** The typed answer, with original whitespace for open responses and code. */
  answer: string | null;
  submittedAt: string;
  offline?: { downloadId: string; revealOrder: RevealOrder; feedback?: string };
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

export type AnswerInput = { answer: string } | { choices: number[] };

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
  answerDraft?: AnswerInput;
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
  /** Where observations on it are filed. Defaults to the skill ID's prefix ("gps" for "gps.two-rings"). */
  topic?: string;
  /** A fresh exercise: the unresolved step it targets. The host checks the observation is one this lesson can see. */
  target?: { observationId: string; step: string; freshFor?: string };
  /** Exact supporting record for an adaptive exercise when target is omitted. */
  followUpTo?: { kind: "attempt" | "evidence"; id: string };
  /**
   * Practice for a saved card (S13): a new question ID testing the same idea.
   * Skill and topic default to the card's question.
   */
  practiceOf?: string;
}

/** Check my answer: submit these candidate marks for this question version. */
export interface SubmitAnswerCommand {
  commandId: string;
  kind: "question.submit";
  questionId: string;
  questionVersion: number;
  /** Diagram questions: the mark objects the learner is submitting (each must be a live mark in this lesson). */
  markIds?: string[];
  /** The typed answer for numeric, open text or code. */
  answer?: string;
  /** Zero-based indices into this version's options (true = 0, false = 1). */
  choices?: number[];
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
export type AttemptFeedbackEvent = QuestionEventBase<"attempt.feedback", { attemptId: string; feedback: string }>;
export type EvidenceRecordedEvent = QuestionEventBase<"evidence.recorded", { evidence: Evidence }>;
export type QuestionEvent = QuestionOpenedEvent | AttemptSubmittedEvent | AttemptFeedbackEvent | EvidenceRecordedEvent;

export function isQuestionEvent(event: { type: string }): event is QuestionEvent {
  return event.type === "question.opened" || event.type === "attempt.submitted" || event.type === "attempt.feedback" || event.type === "evidence.recorded";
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
    if (!correction && a.result.status === "ungraded") continue;
    const helped = a.assistance.some((x) => x.kind === "hint" || x.kind === "reveal" || x.kind === "coaching");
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

export function isQuestionOpen(
  { question, attempts, evidence }: Pick<QuestionState, "attempts" | "evidence"> & { question: Pick<Question, "version"> },
  advanceAfterSubmission = false,
): boolean {
  return !attempts.some((a) => a.questionVersion === question.version &&
    (advanceAfterSubmission || a.result.correct || ("kind" in a.result && (a.result.kind === "open_text" || a.result.kind === "code")))) &&
    !evidence.some((e) => e.questionVersion === question.version && e.kind === "skip");
}

/**
 * The question the learner is on: the latest open fresh exercise (S12 — the
 * tutor just offered it), else the first one asked that is neither answered
 * correctly nor skipped; the latest one when all are settled. The card opens
 * on it, and a hint asked for in chat applies to it.
 */
export function activeQuestion<T extends Pick<QuestionState, "attempts" | "evidence"> & { question: Pick<Question, "version"> & Partial<Pick<Question, "target" | "practiceOf">> }>(
  states: readonly T[], advanceAfterSubmission = false,
): T | null {
  const open = (q: T) => isQuestionOpen(q, advanceAfterSubmission);
  // A fresh exercise (S12) or a practice question (S13) is the newest thing the tutor offered: it comes first while open.
  return [...states].reverse().find((q) => (q.question.target || q.question.practiceOf) && open(q)) ?? states.find(open) ?? states.at(-1) ?? null;
}

// ---------------------------------------------------------------- numeric answers (S12)

/** Read a typed number: integers, decimals, "a/b", "a b/c" and \frac{a}{b}, ignoring a trailing unit. Null when it isn't one. */
export function parseNumberAnswer(text: string): number | null {
  let t = text.trim().replace(/^\$+|\$+$/g, "").replace(/\\[dt]?frac\s*\{\s*(-?\d+)\s*\}\s*\{\s*(\d+)\s*\}/g, "$1/$2").replace(/,/g, "");
  t = t.replace(/\s*[a-zA-Z/]*[a-zA-Z][a-zA-Z/]*\s*$/, "").trim(); // "75 km/h" → "75"
  let m = /^(-?)(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(t);
  if (m) {
    const den = Number(m[4]);
    if (!den) return null;
    const v = Number(m[2]) + Number(m[3]) / den;
    return m[1] ? -v : v;
  }
  m = /^(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)$/.exec(t);
  if (m) {
    const den = Number(m[2]);
    return den ? Number(m[1]) / den : null;
  }
  return /^-?(\d+(\.\d*)?|\.\d+)$/.test(t) ? Number(t) : null;
}

/** Grade a typed answer. Throws nothing: an unreadable answer is the caller's to reject. */
export function gradeNumericAnswer(criteria: NumericCriteria, given: string, value: number): NumericAnswerResult {
  const correct = Math.abs(value - criteria.value) <= criteria.tolerance + 1e-9;
  return {
    kind: "numeric",
    status: correct ? "correct" : "incorrect",
    correct,
    given,
    value,
    feedback: correct ? `Right — ${given.trim()} is correct.` : `Not yet — ${given.trim()} isn't it. Check each step and try again.`,
  };
}
