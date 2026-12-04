/**
 * Questions and attempts (S10): a versioned prompt with answer criteria, and
 * the learner's explicit submissions.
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

/** One version of a question. Changing the prompt or criteria makes a new version; attempts name the version they answered. */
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
}

/** A mark as submitted: its object, the revision it was at and its position. */
export interface SelectedPosition {
  objectId: string;
  revision: number;
  x: number;
  y: number;
}

/** Help the learner had already seen when submitting (today: feedback from earlier attempts). */
export interface AssistanceSeen {
  kind: "feedback";
  attemptId: string;
  status: RingAnswerResult["status"];
}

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
}

/** A question (latest version) with its attempts, oldest first. GET /lessons/{id}/questions */
export interface QuestionState {
  question: Question;
  attempts: Attempt[];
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

export type QuestionCommand = OpenQuestionCommand | SubmitAnswerCommand;

export function isQuestionCommand(cmd: { kind: string }): cmd is QuestionCommand {
  return cmd.kind === "question.open" || cmd.kind === "question.submit";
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
export type QuestionEvent = QuestionOpenedEvent | AttemptSubmittedEvent;

export function isQuestionEvent(event: { type: string }): event is QuestionEvent {
  return event.type === "question.opened" || event.type === "attempt.submitted";
}
