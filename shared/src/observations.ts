/**
 * Observations (S12): what the tutor concluded from specific evidence, kept so
 * the next turn can build on it and the learner can inspect it.
 *
 * An observation names a topic and a skill, cites the exact attempts, help
 * records and messages it rests on, and states an interpretation with a
 * status ("unknown" until something assessed it). The tutor records one from
 * a turn through a host-validated action. A learner's plain-language
 * correction ("I actually understood that, I just misread the radius") is a
 * new record that supersedes the interpretation — the original observation
 * and every piece of evidence it cites stay as they were.
 *
 * Before each turn the host retrieves the relevant ones — this lesson's, plus
 * a bounded number from other lessons on the same topic — and the latest
 * corrections, and hands them to the tutor with the turn (`TutorLearnerContext`).
 */
import type { SCHEMA_VERSION, Message, RelatedLesson } from "./host.ts";
import type { Attempt, Evidence, QuestionSkill, SkillStatus } from "./questions.ts";
import type { TopicPace } from "./learningSettings.ts";
import { PACE_LABEL } from "./learningSettings.ts";
import type { PracticeRequest } from "./bank.ts";

/** One piece of evidence an observation rests on. */
export type EvidenceRef =
  | { kind: "attempt"; id: string }
  /** A hint, reveal, skip, clarification, thought or attempt correction (S11 learner evidence). */
  | { kind: "evidence"; id: string }
  /** A chat message: what the learner said, or the tutor reply it answered. */
  | { kind: "message"; id: string };

export interface Observation {
  id: string;
  lessonId: string;
  /** observation: the tutor's reading of the evidence. correction: the learner's correction of one, which supersedes it. */
  kind: "observation" | "correction";
  /** Subject area ("gps", "fractions"): how later lessons find it. */
  topic: string;
  skill: QuestionSkill;
  questionId: string | null;
  /** In plain language: what the evidence shows. */
  interpretation: string;
  pace?: TopicPace;
  status: SkillStatus;
  /** The step still to settle, if any. A fresh exercise targets it. */
  unresolvedStep: string | null;
  /** The specific evidence. A correction keeps the evidence of what it replaces and adds the learner's message. */
  evidence: EvidenceRef[];
  /** A correction: the learner's own words. */
  said: string | null;
  /** tutor: recorded from a turn. learner: a correction entered in the evidence view. */
  author: "learner" | "tutor";
  turnId: string | null;
  /** The learner message the recording turn answered (author tutor), so the exchange can be found again. */
  messageId: string | null;
  /** The observation this one replaces (corrections only). */
  supersedes: string | null;
  sequence: number;
  createdAt: string;
}

// ---------------------------------------------------------------- commands

/**
 * Record an observation (tutor only, from a turn). The host checks every
 * evidence ID belongs to this lesson and derives the author, turn and
 * learner message from the turn.
 */
export interface RecordObservationCommand {
  commandId: string;
  kind: "observation.record";
  topic: string;
  skill: QuestionSkill;
  questionId?: string;
  interpretation: string;
  pace?: TopicPace;
  status: SkillStatus;
  unresolvedStep?: string;
  evidence: EvidenceRef[];
}

/**
 * Correct an observation in plain language. From the evidence view (the
 * learner) or from a turn that heard it in chat (the tutor, linked to the
 * learner's message). It must name the current interpretation: correcting
 * one already replaced is a conflict that returns the current one.
 */
export interface CorrectObservationCommand {
  commandId: string;
  kind: "observation.correct";
  observationId: string;
  /** The learner's words. */
  said: string;
  /** The revised interpretation. Defaults to the learner's words. */
  interpretation?: string;
  /** Defaults to the replaced status. */
  status?: SkillStatus;
  /** Defaults to none: a correction usually settles the step. */
  unresolvedStep?: string | null;
}

export type ObservationCommand = RecordObservationCommand | CorrectObservationCommand;

export function isObservationCommand(cmd: { kind: string }): cmd is ObservationCommand {
  return cmd.kind === "observation.record" || cmd.kind === "observation.correct";
}

export interface ObservationResult {
  observation: Observation;
}

export interface ObservationRecordedEvent {
  schemaVersion: typeof SCHEMA_VERSION;
  sequence: number;
  type: "observation.recorded";
  lessonId: string;
  commandId: string | null;
  result: { observation: Observation };
}

// ---------------------------------------------------------------- the evidence view

/** One cited piece of evidence, resolved for display. */
export interface ResolvedEvidence {
  ref: EvidenceRef;
  lessonId: string;
  /** One plain sentence ("First answer on “Where two rings cross”: correct, on your own"). */
  summary: string;
  attempt?: Attempt;
  evidence?: Evidence;
  message?: Message;
}

/** A learner message and the tutor reply to it. */
export interface SupportingExchange {
  turnId: string;
  learner: Message | null;
  tutor: Message | null;
}

/** An observation as the learner sees it: the current interpretation, what it replaced, its evidence and the exchanges behind it. */
export interface ObservationView {
  settingsEdited?: boolean;
  /** The current interpretation (the latest correction, or the observation itself). */
  current: Observation;
  /** Earlier interpretations it replaced, oldest first. Kept, never edited. */
  history: Observation[];
  local: boolean;
  lessonTitle: string;
  evidence: ResolvedEvidence[];
  /** The exchanges in which the observation and its corrections were recorded, and any cited messages. */
  exchanges: SupportingExchange[];
  /** Fresh exercises aimed at this observation's step, in this lesson, with the turn that offered each. */
  exercises: Array<{ questionId: string; turnId: string | null; prompt: string }>;
}

/** GET /lessons/{id}/observations: this lesson's observations and those retrieved for it from other lessons on the same topic. */
export interface LessonObservations {
  lessonId: string;
  topics: string[];
  observations: ObservationView[];
}

// ---------------------------------------------------------------- next-turn context

/** Bounds on what one turn retrieves. */
export const CONTEXT_LIMITS = { local: 8, crossLesson: 4, corrections: 3 } as const;

export interface ContextObservation {
  settingsEdited?: boolean;
  id: string;
  lessonId: string;
  local: boolean;
  lessonTitle: string;
  topic: string;
  skill: QuestionSkill;
  status: SkillStatus;
  interpretation: string;
  unresolvedStep: string | null;
  /** Plain summaries of the cited evidence. */
  evidence: string[];
  /** The cited records themselves, so a tutor can cite them again or tell new evidence from old. */
  refs: EvidenceRef[];
  /** Set when the learner corrected it: their words and the interpretation it replaced. */
  corrected: { said: string; replaced: string } | null;
  createdAt: string;
}

export interface ContextCorrection {
  id: string;
  lessonId: string;
  skill: QuestionSkill;
  said: string;
  /** The interpretation it replaced. */
  replaced: string;
  interpretation: string;
  status: SkillStatus;
  createdAt: string;
}

/**
 * What the tutor gets with a turn, selected by the host: the active question,
 * every skill's status ("unknown" until tested), the relevant observations and
 * the latest corrections. Bounded by CONTEXT_LIMITS; other topics and other
 * lessons' messages are never included.
 */
export interface TutorLearnerContext {
  lessonId: string;
  topics: string[];
  activeQuestion: {
    id: string;
    kind: "diagram_selection" | "numeric";
    prompt: string;
    skill: QuestionSkill;
    status: SkillStatus;
    attempts: number;
    hintsSeen: number;
    target: { observationId: string; step: string } | null;
  } | null;
  skills: Array<{ skill: QuestionSkill; status: SkillStatus }>;
  observations: ContextObservation[];
  corrections: ContextCorrection[];
  /** Present when the opening question is grounded in an earlier exchange. */
  relatedLesson?: RelatedLesson;
  /** A graded opening-topic attempt when there is no tutor interpretation of the topic yet. */
  priorAttempt?: { topic: string; summary: string };
  pace?: { topic: string; value: TopicPace }[];
  resetTopics?: string[];
  studyMinutes?: number;
  /** Set on a Practice turn (S13): the saved card the learner wants a fresh question for. */
  practice?: PracticeRequest | null;
}

const STATUS_WORDS: Record<SkillStatus, string> = {
  unknown: "unknown (not tested yet)",
  difficulty: "still working on it",
  with_help: "solved with help",
  independent: "solved independently",
};

/** Prefer explicit questions over introductory statements when matching prior work. */
export function questionSentences(text: string): string[] {
  return text.match(/[^.!?]+\?/g) ?? [text];
}

/** The context as plain text for a model prompt. Empty when there is nothing to say. */
export function renderLearnerContext(ctx: TutorLearnerContext | null | undefined): string {
  if (!ctx) return "";
  const lines: string[] = [];
  if (ctx.relatedLesson) lines.push("Answer the learner's current question directly at the depth supported by the earlier evidence below. The classroom provides the link and Resume lesson action.");
  if (ctx.priorAttempt) lines.push(`Earlier graded work on ${ctx.priorAttempt.topic}: ${ctx.priorAttempt.summary}`);
  for (const pace of ctx.pace ?? []) lines.push(`Teaching pace for ${pace.topic}: ${PACE_LABEL[pace.value]}.`);
  for (const topic of ctx.resetTopics ?? []) lines.push(`The learner reset teaching assumptions for ${topic}. Start with unknown pace and use fresh evidence for new observations.`);
  if (ctx.studyMinutes !== undefined) lines.push(`Recorded study for this lesson: ${ctx.studyMinutes} minutes (time spent).`);
  if (ctx.activeQuestion) {
    const q = ctx.activeQuestion;
    lines.push(`Active question (${q.skill.label}): ${q.prompt}`);
    lines.push(`  status: ${STATUS_WORDS[q.status]}; attempts: ${q.attempts}; hints seen: ${q.hintsSeen}${q.target ? `; a fresh exercise targeting: ${q.target.step}` : ""}`);
  }
  if (ctx.skills.length) {
    lines.push("Skill status:");
    for (const s of ctx.skills) lines.push(`  - ${s.skill.label}: ${STATUS_WORDS[s.status]}`);
  }
  if (ctx.corrections.length) {
    lines.push("Learner corrections (apply these; they replace the earlier interpretation):");
    for (const c of ctx.corrections) lines.push(`  - ${c.skill.label}: the learner said “${c.said}”. Was: ${c.replaced} Now: ${c.interpretation} (${STATUS_WORDS[c.status]})`);
  }
  if (ctx.observations.length) {
    lines.push("Observations:");
    for (const o of ctx.observations) {
      const where = o.settingsEdited ? "learner-edited" : o.local ? "this lesson" : `earlier lesson “${o.lessonTitle}”`;
      lines.push(`  - [${where}] ${o.skill.label} — ${STATUS_WORDS[o.status]}: ${o.interpretation}${o.unresolvedStep ? ` Unresolved step: ${o.unresolvedStep}.` : ""}`);
      if (o.evidence.length) lines.push(`    evidence: ${o.evidence.join("; ")}`);
    }
  }
  if (ctx.practice) {
    const p = ctx.practice;
    lines.push(`Practice requested on saved card ${p.cardId} (${p.skill.label}): ${p.prompt}`);
    if (p.openedQuestionId) lines.push(`  This request already opened question ${p.openedQuestionId}. Continue with that question.`);
    else lines.push(`  original: ${p.summary}. Open a fresh ${p.kind === "numeric" ? "typed-answer" : "diagram"} question testing the same idea with ask_question, a new questionId and practiceOf: "${p.cardId}". Don't repeat the original numbers.`);
  }
  if (!lines.length) return "";
  return [
    "Classroom notes for this turn (from learnt, not written by the learner). Build on what the learner has shown; target unresolved steps; an untested skill is unknown, not weak.",
    ...lines,
  ].join("\n");
}
