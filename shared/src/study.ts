import type { AssessmentSupport } from "./assessment.ts";
import type { ConceptNode } from "./concepts.ts";
import type { AssistanceSeen, SkillStatus } from "./questions.ts";
import type { SettingsSnapshot } from "./settings.ts";
import type { RecoveryAction } from "./tutor.ts";

export const STUDY_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const STUDY_ACTIVITY_MAX_MINUTES = 1440;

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
  /** Source publication date as YYYY-MM-DD, when known. */
  publishedOn?: string;
  /** Last update shown by the source as YYYY-MM-DD, when known. */
  updatedOn?: string;
  /** Date the researcher accessed the source as YYYY-MM-DD, when known. */
  accessedOn?: string;
}

export function studySourceDates({ publishedOn, updatedOn, accessedOn }: StudySource): string {
  return [
    publishedOn && `Published ${publishedOn}`,
    updatedOn && `Updated ${updatedOn}`,
    accessedOn && `Accessed ${accessedOn}`,
  ].filter(Boolean).join(" · ");
}

export interface StudyActivity {
  id: string;
  title: string;
  description: string;
  minutes: number;
  /** Stable skill ID shared with classroom questions and observations. */
  skillId: string;
  /** An existing concept in the originating library. Local to a researched plan. */
  conceptId?: string;
  /** Zero-based indexes into the proposal's sources. */
  sourceIndexes: number[];
  /** IDs of activities in this proposal that need to come first. */
  prerequisiteIds?: string[];
}

export interface StudyProposal {
  /** What the research establishes, including uncertainty about the learner's round. */
  summary: string;
  sources: StudySource[];
  activities: StudyActivity[];
}

export function studyPrerequisiteSummary(
  item: StudyActivity, activities: readonly StudyActivity[], original?: readonly StudyActivity[],
): string[] {
  const retained = (item.prerequisiteIds ?? []).map((id) => activities.find((entry) => entry.id === id)?.title).filter(Boolean);
  const originalIds = original?.find(({ id }) => id === item.id)?.prerequisiteIds ?? [];
  const omitted = originalIds.filter((id) => !item.prerequisiteIds?.includes(id))
    .map((id) => original?.find((entry) => entry.id === id)?.title).filter(Boolean);
  return [
    ...(retained.length ? [`Schedule after ${retained.join(", ")}`] : []),
    ...(omitted.length ? [`Prerequisites omitted from bundle: ${omitted.join(", ")}`] : []),
  ];
}

export type StudyTurn =
  | { kind: "research"; target: StudyTarget; libraryConcepts: Pick<ConceptNode, "id" | "name">[] }
  | { kind: "diagnostic"; target: StudyTarget; activities: StudyActivity[] }
  | { kind: "practice"; target: StudyTarget; activity: StudyActivity }
  | { kind: "review"; target: StudyTarget; activity: StudyActivity; step: number; exercise: number; priorPrompts: string[] };

export interface StudyGoalSummary {
  id: string;
  title: string;
  deadline: string;
  archivedAt: string | null;
}

export interface StudyChangeContext {
  goalTitle: string;
  revision: number;
  activities: Pick<StudyItem, "id" | "title" | "minutes" | "date">[];
}

export interface StudyChangeProposal {
  id: string;
  messageId: string;
  goalId: string;
  goalTitle: string;
  revision: number;
  activityId: string;
  fromMinutes: number;
  toMinutes: number;
  schedule: { activityId: string; title: string; from: string | null; to: string | null }[];
  status: "pending" | "applied" | "dismissed" | "stale";
}

export interface StudyChangeDecision {
  kind: "study.change_decide";
  commandId: string;
  proposalId: string;
  decision: "accept" | "dismiss";
}

export interface StudyAttemptReference {
  lessonId: string | null;
  attemptId: string | null;
  assessment?: { runId: string; index: number };
}

export type StudyHelpKind = AssistanceSeen["kind"] | AssessmentSupport["kind"];

export interface StudySubmissionHelp extends StudyAttemptReference {
  attemptId: string;
  assistance: StudyHelpKind[];
}

export interface StudyItem extends StudyActivity {
  date: string | null;
  /** For an overdue session, the next valid date or null when no slot fits. */
  suggestedDate?: string | null;
  /** The other goal owns this objective. Its date is null when it cannot fit by this goal's deadline. */
  sharedWith?: { goalId: string; goalTitle: string; activityId: string; date: string | null };
  lessonId: string | null;
  completed: boolean;
  evidence: StudyAttemptReference & { status: SkillStatus };
  /** Help recorded at submissions after the cited independent attempt. */
  subsequentHelp?: StudySubmissionHelp[];
}

export type ReviewInterval = { amount: number; unit: "days" | "weeks" | "months" };

export const DEFAULT_REVIEW_INTERVALS: readonly ReviewInterval[] = [
  { amount: 1, unit: "days" },
  { amount: 1, unit: "weeks" },
  { amount: 1, unit: "months" },
];

export interface StudyReview {
  activityId: string;
  title: string;
  step: number;
  due: string;
  lessonId: string | null;
  needsFresh: boolean;
  attemptId: string | null;
  status: "upcoming" | "due" | "overdue" | "completed";
  /** A review in the active planning window. A null date means the budget could not fit it. */
  reservation?: { date: string | null; minutes: number };
}

export interface StudyPlan extends StudyGoalSummary, StudyTarget {
  revision: number;
  today: string;
  research: "working" | "ready" | "retry";
  /** Present while the goal's research turn can be stopped through the lesson API. */
  researchTurnId?: string;
  researchError: string | null;
  researchRecovery?: RecoveryAction;
  proposal: StudyProposal | null;
  items: StudyItem[];
  diagnosticLessonId: string | null;
  diagnosticFinishedAt?: string;
  availableMinutes: number;
  /** Minutes in this goal's capacity reserved for reviews across active goals. */
  reviewReservedMinutes?: number;
  sharedSchedule?: StudySchedule;
  /** Activity IDs marked as checkpoints in an imported focus bundle. */
  milestoneIds?: string[];
  activeStudyMs: number;
  reviewIntervals: ReviewInterval[];
  reviews: StudyReview[];
}

export interface StudyDiagnostic {
  goalId: string;
  finishedAt: string | null;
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
  proposal: Omit<StudyProposal, "activities"> & { activities: Omit<StudyActivity, "conceptId">[] };
  timeline: { kind: "flexible" } | { kind: "fixed"; dates: Record<string, string | null> };
  prompt?: { title: string; text: string };
  guidance?: string;
}

export type SharedFocusBundle = Omit<SharedStudyPlan, "version" | "prompt"> & {
  version: 2;
  prompts: NonNullable<SharedStudyPlan["prompt"]>[];
  /** Index into prompts for the author’s active prompt, when selected. */
  activePrompt?: number;
  milestoneIds: string[];
};

export type StudyShare = SharedStudyPlan | SharedFocusBundle;

export interface FocusBundleSelection {
  schedule: StudySchedule;
  activityIds: string[];
  milestoneIds: string[];
  promptIds: string[];
  guidance: boolean;
}

export interface FocusBundleOptions {
  prompts: { id: string; title: string }[];
  activePromptId: string;
  hasGuidance: boolean;
}

export const FOCUS_BUNDLE_PROMPT_LIMIT = 100;
export const STUDY_SHARE_MAX_BYTES = 512_000;

export type StudyCommand =
  | { kind: "study.import"; commandId: string; share: StudyShare; timing?: StudyTiming }
  | { kind: "study.create"; commandId: string; target: StudyTarget }
  | { kind: "study.research"; commandId: string; goalId: string; expectedRevision?: number }
  | { kind: "study.edit"; commandId: string; goalId: string; expectedRevision: number; timing: StudyTiming }
  | { kind: "study.edit"; commandId: string; goalId: string; expectedRevision: number; activity: { id: string; minutes: number } }
  | { kind: "study.archive"; commandId: string; goalId: string; expectedRevision: number }
  | { kind: "study.reschedule"; commandId: string; goalId: string; expectedRevision: number; activityId: string; date: string }
  | { kind: "study.start"; commandId: string; goalId: string; activityId?: string }
  | { kind: "study.finish_diagnostic"; commandId: string; goalId: string; lessonId: string }
  | { kind: "study.review"; commandId: string; goalId: string; activityId: string; step: number; fresh?: boolean }
  | { kind: "study.review_intervals"; commandId: string; goalId: string; expectedRevision: number; intervals: ReviewInterval[] };

export interface StudyCommandResult {
  goalId: string;
  revision: number;
  /** The classroom to open when starting diagnostic or practice. */
  sessionLessonId?: string;
  diagnosticFinishedAt?: string;
}

export function dueStudyItems(plan: StudyPlan): StudyItem[] {
  if (plan.archivedAt) return [];
  return plan.items.filter((item) => !item.completed && item.date !== null && item.date <= plan.today)
    .sort((a, b) => a.date!.localeCompare(b.date!));
}

export function dueStudyReviews(plan: StudyPlan): StudyReview[] {
  if (plan.archivedAt) return [];
  return plan.reviews.filter(({ status }) => status === "due" || status === "overdue");
}

/** Local calendar date for a supplied instant, without relying on the machine's timezone. */
export function studyDate(timezone: string, instant = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(instant);
  const part = (type: "year" | "month" | "day") => parts.find((p) => p.type === type)!.value;
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

export function sharedStudyPrompts(share: StudyShare): SharedFocusBundle["prompts"] {
  return share.version === 2 ? share.prompts : share.prompt ? [share.prompt] : [];
}

export function initialStudySchedule(deviceTimezone: string,
  settings?: Pick<SettingsSnapshot, "profile" | "profileSetBy">): Pick<StudyTiming, "timezone" | "availability"> {
  const timezone = settings?.profileSetBy.timezone === "learner" ? settings.profile.timezone : deviceTimezone;
  const week = settings?.profileSetBy.availability === "learner" ? settings.profile.availability : undefined;
  // Profile starts on Monday. Study timing uses Sunday-first weekday indices.
  const availability = week ? [week[6]!, ...week.slice(0, 6)] : [0, 30, 30, 30, 30, 30, 0];
  return { timezone, availability };
}

export function initialSharedStudyTiming(share: StudyShare, deviceTimezone: string,
  settings?: Pick<SettingsSnapshot, "profile" | "profileSetBy">): StudyTiming {
  const schedule = initialStudySchedule(deviceTimezone, settings);
  return {
    ...schedule,
    deadline: share.target.deadline >= studyDate(schedule.timezone) ? share.target.deadline : "",
  };
}

export function initialFocusBundleSelection(plan: StudyPlan): FocusBundleSelection {
  return {
    schedule: "flexible", activityIds: plan.items.map(({ id }) => id),
    milestoneIds: plan.milestoneIds ?? [], promptIds: [], guidance: false,
  };
}

export function toggleFocusBundleLesson(selection: FocusBundleSelection, id: string): FocusBundleSelection {
  if (!selection.activityIds.includes(id)) return { ...selection, activityIds: [...selection.activityIds, id] };
  return { ...selection, activityIds: selection.activityIds.filter((item) => item !== id),
    milestoneIds: selection.milestoneIds.filter((item) => item !== id) };
}

export function formatReviewIntervals(intervals: readonly ReviewInterval[]): string {
  return intervals.map(({ amount, unit }) => `${amount} ${amount === 1 ? unit.slice(0, -1) : unit}`).join(", ");
}

export function parseReviewIntervals(text: string): ReviewInterval[] | null {
  const entries = text.trim().split(/\s*,\s*/);
  if (entries.length > 8) return null;
  const intervals: ReviewInterval[] = [];
  for (const entry of entries) {
    const match = /^(\d{1,3})\s+(day|week|month)s?$/i.exec(entry);
    if (!match || Number(match[1]) < 1 || Number(match[1]) > 365) return null;
    intervals.push({ amount: Number(match[1]), unit: `${match[2]!.toLowerCase()}s` as ReviewInterval["unit"] });
  }
  return intervals;
}

export function studyReviewLabel(review: StudyReview): string {
  switch (review.status) {
    case "completed": return "Independently demonstrated";
    case "overdue": return "Overdue";
    case "due": return "Due today";
    case "upcoming": return "Upcoming";
  }
}

export const REVIEW_INTERVAL_HELP = "Enter 1–8 intervals, for example 1 day, 1 week, 1 month. Each interval starts after the previous successful review.";
