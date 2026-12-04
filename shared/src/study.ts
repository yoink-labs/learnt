import type { SkillStatus } from "./questions.ts";

export const STUDY_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export interface StudyTiming {
  /** Calendar dates and weekdays are interpreted in this IANA timezone. */
  deadline: string;
  timezone: string;
  /** Minutes per weekday, starting Sunday. Zero marks a day off. */
  availability: number[];
}

export interface StudyTarget extends StudyTiming {
  title: string;
  /** Role, company, confirmed interview round, or recruiter brief. */
  description: string;
}

export const STUDY_SOURCE_KINDS = ["official", "candidate_report", "reference"] as const;
export type StudySourceKind = typeof STUDY_SOURCE_KINDS[number];
export const STUDY_SOURCE_LABEL: Record<StudySourceKind, string> = {
  official: "Official guidance",
  candidate_report: "Candidate report",
  reference: "Reference",
};

export interface StudySource {
  title: string;
  url: string;
  kind: StudySourceKind;
}

export interface StudyActivity {
  id: string;
  title: string;
  description: string;
  minutes: number;
  /** Stable skill ID shared with classroom questions and observations. */
  skillId: string;
  /** Zero-based indexes into the proposal's sources. */
  sourceIndexes: number[];
}

export interface StudyProposal {
  /** What the research establishes, including uncertainty about the learner's round. */
  summary: string;
  sources: StudySource[];
  activities: StudyActivity[];
}

export type StudyTurn =
  | { kind: "research"; target: StudyTarget }
  | { kind: "diagnostic"; target: StudyTarget; activities: StudyActivity[] }
  | { kind: "practice"; target: StudyTarget; activity: StudyActivity };

export interface StudyGoalSummary {
  id: string;
  title: string;
  deadline: string;
  archivedAt: string | null;
}

export interface StudyItem extends StudyActivity {
  date: string | null;
  lessonId: string | null;
  completed: boolean;
  evidence: { status: SkillStatus; lessonId: string | null; attemptId: string | null; assessment?: { runId: string; index: number } };
}

export interface StudyPlan extends StudyGoalSummary, StudyTarget {
  revision: number;
  today: string;
  research: "working" | "ready" | "retry";
  researchError: string | null;
  proposal: StudyProposal | null;
  items: StudyItem[];
  diagnosticLessonId: string | null;
  availableMinutes: number;
  sharedSchedule?: StudySchedule;
}

export interface StudyLibrary {
  goals: StudyGoalSummary[];
  active: StudyPlan | null;
}

export type StudySchedule = "flexible" | "fixed";

export interface SharedStudyPlan {
  format: "learnt.study-plan";
  version: 1;
  target: Omit<StudyTarget, "availability">;
  proposal: StudyProposal;
  timeline: { kind: "flexible" } | { kind: "fixed"; dates: Record<string, string | null> };
  prompt?: { title: string; text: string };
  guidance?: string;
}

export const STUDY_SHARE_MAX_BYTES = 512_000;

export type StudyCommand =
  | { kind: "study.import"; commandId: string; share: SharedStudyPlan; timing?: StudyTiming }
  | { kind: "study.create"; commandId: string; target: StudyTarget }
  | { kind: "study.research"; commandId: string; goalId: string }
  | { kind: "study.edit"; commandId: string; goalId: string; expectedRevision: number; timing: StudyTiming }
  | { kind: "study.archive"; commandId: string; goalId: string; expectedRevision: number }
  | { kind: "study.reschedule"; commandId: string; goalId: string; expectedRevision: number; activityId: string; date: string }
  | { kind: "study.start"; commandId: string; goalId: string; activityId?: string };

export interface StudyCommandResult {
  goalId: string;
  revision: number;
  /** The classroom to open when starting diagnostic or practice. */
  sessionLessonId?: string;
}

export function dueStudyItems(plan: StudyPlan): StudyItem[] {
  if (plan.archivedAt) return [];
  return plan.items.filter((item) => !item.completed && item.date !== null && item.date <= plan.today)
    .sort((a, b) => a.date!.localeCompare(b.date!));
}

/** Local calendar date for a supplied instant, without relying on the machine's timezone. */
export function studyDate(timezone: string, instant = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(instant);
  const part = (type: "year" | "month" | "day") => parts.find((p) => p.type === type)!.value;
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

export function initialSharedStudyTiming(share: SharedStudyPlan, timezone: string): StudyTiming {
  return {
    deadline: share.target.deadline >= studyDate(timezone) ? share.target.deadline : "",
    timezone,
    availability: [0, 30, 30, 30, 30, 30, 0],
  };
}
