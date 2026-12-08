import type { CanvasObject } from "./canvas.ts";
import type { QuestionSkill, SkillStatus } from "./questions.ts";
import type { Point } from "./viewport.ts";
import type { StudyPlan } from "./study.ts";
import type { GlossaryExchange } from "./glossary.ts";

export const ASSESSMENT_FORMATS = {
  independent: { label: "Independent round", rules: "Clarify requirements during the round. Feedback, hints and solutions are held for the debrief." },
  pair: { label: "Pair programming", rules: "Clarifications, collaboration, hints and deliberate reveals are allowed. Grades appear after submission." },
} as const;

export type AssessmentFormat = keyof typeof ASSESSMENT_FORMATS;
export type AuthoredQuestion =
  | { kind: "bank"; cardId: string }
  | { kind: "keep"; index: number }
  | ({
      prompt: string;
      skill: QuestionSkill;
      hint?: string;
      solution?: string;
    } & (
      | { kind: "single" | "multiple"; options: string[]; key: number[] }
      | { kind: "text" | "code"; publicCriteria?: string; rubric: string }
    ));

export interface AssessmentDraft {
  title: string;
  objective: string;
  format: AssessmentFormat;
  goalId: string | null;
  items: AuthoredQuestion[];
}

export interface AssessmentItem {
  kind: "numeric" | "diagram" | "single" | "multiple" | "text" | "code";
  prompt: string;
  skill: QuestionSkill;
  publicCriteria?: string;
  options?: string[];
  unit?: string;
  diagram?: { objects: CanvasObject[]; sequence: number };
  source?: { cardId: string; lessonId: string; questionVersion: number; messageId: string | null };
  hintCount: number;
  canReveal: boolean;
}

export interface AssessmentVersion extends Omit<AssessmentDraft, "items"> {
  id: string;
  version: number;
  items: AssessmentItem[];
}

export type AssessmentAnswer = string | number[] | Point[];
export type AssessmentSupportKind = "clarification" | "collaboration" | "hint" | "reveal";
export interface AssessmentSupport {
  kind: AssessmentSupportKind | "feedback";
  text: string;
  /** Interviewer reply to text. Older entries may contain only a learner note. */
  reply?: string;
}

export interface AssessmentAttempt {
  id: string;
  answer: AssessmentAnswer;
  submittedAt: string;
  revisionOf: string | null;
  support: AssessmentSupport[];
  grade?: { correct: boolean; feedback: string };
}

export const ASSESSMENT_OUTCOMES = ["independent", "with_help", "difficulty"] as const;
export type AssessmentOutcome = (typeof ASSESSMENT_OUTCOMES)[number];

export type AssessmentNote =
  | { kind: "note"; text: string }
  | { kind: "feedback"; text: string; outcome?: AssessmentOutcome }
  | { kind: "vocabulary"; term: string; text: string; example: string };

export interface AssessmentExchange {
  id: string;
  attemptId: string | null;
  note: AssessmentNote;
}

/** Feedback without an outcome doesn't replace the latest recorded outcome. */
export function assessmentReview(notes: AssessmentExchange[], attemptId: string) {
  for (let index = notes.length - 1; index >= 0; index--) {
    const entry = notes[index]!;
    if (entry.attemptId === attemptId && entry.note.kind === "feedback" && entry.note.outcome) {
      return { text: entry.note.text, outcome: entry.note.outcome };
    }
  }
}

export interface AssessmentResponse {
  draft: AssessmentAnswer | null;
  state: "pending" | "submitted" | "completed" | "skipped";
  attempts: AssessmentAttempt[];
  support: AssessmentSupport[];
  notes: AssessmentExchange[];
  rubric?: string;
  glossary?: GlossaryExchange;
}

export interface AssessmentRunSummary {
  id: string;
  assessmentId: string;
  version: number;
  title: string;
  revision: number;
  state: "active" | "paused" | "finished";
  completed: number;
  skipped: number;
  remaining: number;
}

export interface AssessmentRun extends AssessmentRunSummary {
  questionnaire: AssessmentVersion;
  index: number;
  responses: AssessmentResponse[];
  skills: AssessmentSkill[];
  readiness: AssessmentReadiness | null;
}

export interface AssessmentSkill {
  skill: QuestionSkill;
  status: SkillStatus;
  attemptId: string | null;
  index: number;
}

export interface AssessmentReadiness {
  judgment: "Too little evidence" | "Beyond capacity" | "Needs more practice" | "On track";
  remainingMinutes: number;
  availableMinutes: number;
  missing: string[];
}

export function assessmentReadiness(plan: StudyPlan): AssessmentReadiness {
  const missing = [...new Set(plan.items.filter((item) => item.evidence.status === "unknown").map((item) => item.title))];
  const pending = plan.items.filter((item) => !item.completed && !item.sharedWith);
  const remainingMinutes = pending.reduce((sum, item) => sum + item.minutes, 0);
  const missingSlot = plan.items.some((item) => !item.completed && !(item.sharedWith ? item.sharedWith.date : item.date));
  const judgment = remainingMinutes > plan.availableMinutes || missingSlot
    ? "Beyond capacity"
    : !plan.items.some((item) => item.evidence.status !== "unknown")
      ? "Too little evidence"
      : plan.items.every((item) => item.evidence.status === "unknown" || item.evidence.status === "independent") ? "On track" : "Needs more practice";
  return { judgment, remainingMinutes, availableMinutes: plan.availableMinutes, missing };
}

export interface AssessmentLibrary {
  questionnaires: AssessmentVersion[];
  runs: AssessmentRunSummary[];
}

export type AssessmentAction =
  | { kind: "draft" | "submit"; answer: AssessmentAnswer }
  | { kind: "clarification" | "collaboration"; text: string; index?: number }
  | { kind: "reveal" | "hint"; index: number }
  | { kind: "note"; index: number; attemptId: string | null; note: AssessmentNote }
  | { kind: "advance" | "skip" | "revise" | "pause" | "resume" | "finish" };

export type AssessmentCommand = { commandId: string } & (
  | { kind: "save"; id?: string; expectedVersion?: number; questionnaire: AssessmentDraft }
  | { kind: "start"; id: string; version: number }
  | { kind: "act"; id: string; expectedRevision: number; action: AssessmentAction }
);

export type AssessmentResult =
  | { kind: "save"; id: string; version: number }
  | { kind: "run"; id: string; revision: number };
