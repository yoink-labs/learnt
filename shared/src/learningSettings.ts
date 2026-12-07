import type { ObservationView } from "./observations.ts";
import type { ReviewInterval } from "./study.ts";
import type { SetBy } from "./settings.ts";

export const TOPIC_PACES = ["step-by-step", "steady", "faster"] as const;
export type TopicPace = typeof TOPIC_PACES[number];

export const PACE_LABEL: Record<TopicPace, string> = {
  "step-by-step": "Step by step",
  steady: "Steady",
  faster: "Faster",
};

export const DEFAULT_LEARNING_PREFERENCES = {
  explanation: "concise" as "concise" | "balanced" | "detailed",
  examples: "when-useful" as "early" | "when-useful" | "after-explanation",
  strategy: "adaptive" as "adaptive" | "guided-practice" | "explain-first",
  watchAlong: true,
  hardPauses: true,
  tutorEdits: "allowed" as "allowed" | "ask-first",
  tracking: true,
  idleSeconds: 120,
  focusLossSeconds: 0,
  dailyMinutes: 0,
  weeklyMinutes: 0,
  reminders: false,
};

export type LearningPreferences = typeof DEFAULT_LEARNING_PREFERENCES;
export type LearningPreferenceEdit = {
  [K in keyof LearningPreferences]: { kind: "learning.preference"; key: K; value: LearningPreferences[K] | null }
}[keyof LearningPreferences];

export interface TopicLearning {
  topic: string;
  pace: TopicPace | null;
  setBy: SetBy;
  paceEvidence: ObservationView | null;
  observations: ObservationView[];
}

export interface StudyTimeEntry {
  lessonId: string;
  title: string;
  goalId: string | null;
  topics: string[];
  activeMs: number;
  revision: number;
  days: { day: string | null; activeMs: number }[];
}

export type StudyTargetProgress = Record<"daily" | "weekly", { activeMs: number; targetMinutes: number }>;

export function studyTargetLabel({ activeMs, targetMinutes }: StudyTargetProgress["daily"], label: "Daily" | "Weekly") {
  return targetMinutes > 0 ? `${label} target · ${Math.floor(activeMs / 60_000)} / ${targetMinutes} min` : null;
}

export interface LearningItem {
  id: string;
  title: string;
  archived: boolean;
}

export interface LessonDeletionPreview {
  id: string;
  title: string;
  messages: number;
  canvasObjects: number;
  notebookPages: number;
  attempts: number;
  cards: number;
  evidence: number;
  conceptLinks: number;
  chessAnalyses?: number;
  drafts?: number;
  blocked: string | null;
  confirmation: string;
}

export function lessonDeletionImpact(preview: LessonDeletionPreview) {
  const count = (amount: number, label: string, plural = `${label}s`) => `${amount} ${amount === 1 ? label : plural}`;
  const affected = [
    [preview.messages, "message"],
    [preview.canvasObjects, "canvas object"],
    [preview.chessAnalyses ?? 0, "saved chess analysis", "saved chess analyses"],
    [preview.notebookPages, "notebook page"],
    [preview.drafts ?? 0, "saved draft"],
    [preview.attempts, "attempt"],
    [preview.evidence, "evidence record"],
    [preview.conceptLinks, "concept link"],
  ] as const;
  const material = affected.filter(([amount]) => amount > 0).map(([amount, label, plural]) => count(amount, label, plural));
  const last = material.pop();
  if (!last) return "Permanently delete this lesson?";
  const list = material.length ? `${material.join(", ")} and ${last}` : last;
  return `Permanently delete this lesson and its saved material? This removes ${list}.`;
}

export const DELETE_FOCUS_MESSAGE = "Delete this focus and its teaching instructions? Its lessons, prompts, and evidence stay in the library.";

export interface LearningSettings {
  preferences: LearningPreferences;
  preferenceSetBy: Partial<Record<keyof LearningPreferences, SetBy>>;
  topics: TopicLearning[];
  goals: { id: string; title: string; archived: boolean; revision: number; intervals: ReviewInterval[] }[];
  lessons?: LearningItem[];
  focuses?: LearningItem[];
  time: StudyTimeEntry[];
  targetProgress: StudyTargetProgress;
}

export type LearningEdit = LearningPreferenceEdit
  | { kind: "learning.pace"; topic: string; pace: TopicPace }
  | { kind: "learning.pace_revert"; topic: string; evidenceId: string | null }
  | { kind: "learning.observation_edit"; id: string; interpretation: string }
  | { kind: "learning.observation_revert"; id: string }
  | { kind: "learning.topic_reset"; topic: string }
  | { kind: "learning.lesson_archive"; id: string; archived: boolean }
  | { kind: "learning.focus_archive"; topic: string; archived: boolean }
  | { kind: "learning.focus_delete"; topic: string }
  | { kind: "learning.goal_archive"; id: string; archived: boolean; revision: number }
  | { kind: "learning.goal_delete"; id: string; revision: number }
  | { kind: "learning.review_intervals"; id: string; revision: number; intervals: ReviewInterval[] };

export function groupStudyTime(entries: StudyTimeEntry[], grouping: "goal" | "topic" | "day", goals: LearningSettings["goals"]) {
  const totals = new Map<string, number>();
  const add = (label: string, ms: number) => totals.set(label, (totals.get(label) ?? 0) + ms);
  for (const entry of entries) {
    if (grouping === "day") {
      for (const day of entry.days) add(day.day ?? "Date unavailable", day.activeMs);
    } else if (grouping === "goal") {
      add(goals.find((goal) => goal.id === entry.goalId)?.title ?? "Outside a goal", entry.activeMs);
    } else {
      // A lesson can cover several topics. Divide its time evenly to avoid double counting.
      const topics = entry.topics.length ? entry.topics : ["Uncategorized"];
      const share = Math.floor(entry.activeMs / topics.length);
      topics.forEach((topic, i) => add(topic, share + (i === 0 ? entry.activeMs % topics.length : 0)));
    }
  }
  return [...totals].sort(([a], [b]) => grouping === "day" ? b.localeCompare(a) : a.localeCompare(b));
}

export const TEACHING_CHOICES = {
  explanation: { title: "Explanation length", choices: ["concise", "balanced", "detailed"] },
  examples: { title: "Try an example", choices: ["early", "when-useful", "after-explanation"] },
  strategy: { title: "Default strategy", choices: ["adaptive", "guided-practice", "explain-first"] },
  tutorEdits: { title: "Tutor canvas edits", choices: ["allowed", "ask-first"] },
} as const;

export const COACHING_SWITCHES = { watchAlong: "Watch along", hardPauses: "Allow hard pauses" } as const;
export const STUDY_NUMBERS = {
  idleSeconds: { title: "Idle threshold (seconds)", min: 10, max: 3600 },
  focusLossSeconds: { title: "Focus-loss threshold (seconds)", min: 0, max: 60 },
  dailyMinutes: { title: "Daily target (minutes)", min: 0, max: 1440 },
  weeklyMinutes: { title: "Weekly target (minutes)", min: 0, max: 10080 },
} as const;

export const settingLabel = (value: string) => value[0]!.toUpperCase() + value.slice(1).replaceAll("-", " ");

export function intervalText(intervals: ReviewInterval[]): string {
  return intervals.map(({ amount, unit }) => `${amount} ${unit}`).join(", ");
}

export function parseIntervalText(input: string): ReviewInterval[] {
  const items = input.split(",");
  if (items.length > 8) throw new Error("Enter up to eight intervals.");
  return items.map((item) => {
    const parts = /^\s*(\d+)\s+(days?|weeks?|months?)\s*$/i.exec(item);
    const amount = Number(parts?.[1]);
    if (!parts || amount < 1 || amount > 365) throw new Error("Enter intervals such as 1 day, 2 weeks, 1 month.");
    const value = parts[2]!.toLowerCase();
    const unit = (value.endsWith("s") ? value : `${value}s`) as ReviewInterval["unit"];
    return { amount, unit };
  });
}

export function studyMinutesInput(input: string): number {
  if (!/^\d+$/.test(input.trim()) || Number(input) > 1_000_000) throw new Error("Enter a whole number from 0 to 1,000,000.");
  return Number(input);
}
