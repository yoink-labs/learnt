import type { LearningEdit, LearningSettings } from "./learningSettings.ts";
import type { TutorInfo } from "./client.ts";
import type { ModelChoice, TutorRoute, TutorRouting } from "./tutor.ts";

export type SetBy = "default" | "learner" | "tutor";
export const SET_BY_LABEL = { default: "App default", learner: "Set by you", tutor: "Set by tutor" } as const;
export interface Profile {
  displayName: string;
  timezone: string;
  description: string;
  /** Minutes per day, from Monday through Sunday. */
  availability: number[];
}
export type ProfileKey = keyof Profile;

export const DEFAULT_PROMPT_ID = "classroom-tutor";
export const DEFAULT_PROMPT_TEXT = "You are learnt's tutor. Teach the learner step by step, check their understanding with short questions, and keep replies focused and concise. Build on what the learner already demonstrated, target the unresolved step, treat an untested skill as unknown, and apply a learner's correction from the next reply on.";
export interface PromptVersion {
  version: number;
  title: string;
  text: string;
  setBy: SetBy;
  savedAt: string | null;
}
export interface LibraryPrompt {
  id: string;
  current: PromptVersion;
  history: PromptVersion[];
}
export interface FocusInstructions {
  promptId: string | null;
  override: string;
  setBy: SetBy;
}
export interface InstructionPart {
  source: "library prompt" | "focus override" | "exercise override" | "tutor note" | "learner profile" | "learning preferences";
  title: string;
  text: string;
  setBy: SetBy;
}
export interface InstructionTarget {
  id: string;
  label: string;
}
export interface EffectiveInstructions {
  lessonId: string | null;
  focus: string | null;
  parts: InstructionPart[];
}
export interface RecentRoute {
  turnId: string;
  lessonId: string;
  title: string;
  createdAt: string;
  route: TutorRoute;
}
export type SettingsEdit =
  | LearningEdit
  | { kind: "profile.set"; key: ProfileKey; value: string | number[] | null }
  | { kind: "routing.set"; routing: TutorRouting }
  | { kind: "prompt.save"; id: string; title: string; text: string }
  | { kind: "prompt.import"; prompts: { id: string; title: string; text: string }[] }
  | { kind: "prompt.revert"; id: string; version: number }
  | { kind: "prompt.default"; id: string }
  | { kind: "focus.set"; id: string; promptId: string | null; override: string };

export type SettingsCommand = SettingsEdit & { commandId: string; expectedSequence: number };
export interface SettingsEvent {
  schemaVersion: 1;
  sequence: number;
  type: "settings.changed";
  commandId: string;
  at: string;
  setBy: "learner";
  result: SettingsEdit;
}
export interface SettingsReceipt {
  commandId: string;
  sequence: number;
  result: SettingsEvent;
}
export interface SettingsSnapshot {
  schemaVersion: 1;
  sequence: number;
  host: string;
  profile: Profile;
  learning?: LearningSettings;
  profileSetBy: Record<ProfileKey, SetBy>;
  tutor: TutorInfo;
  routingSetBy: SetBy;
  routes: RecentRoute[];
  prompts: LibraryPrompt[];
  defaultPromptId: string;
  defaultPromptSetBy: SetBy;
  focuses: InstructionTarget[];
  lessons: InstructionTarget[];
  focusInstructions: Record<string, FocusInstructions>;
  account: { client: "web" | "mac" | "phone"; webSessions: number; macSessions: number };
}

/** The provider's default remains in effect until the learner saves a route. */
export function editableRouting(tutor: TutorInfo): TutorRouting {
  const defaultModel = tutor.models.find((model) => model.classroom && model.id === tutor.readiness.model?.id)
    ?? tutor.models.find((model) => model.classroom);
  return tutor.routing ?? {
    tutors: defaultModel ? [{ modelId: defaultModel.id, effort: null }] : [],
    consultant: null, auto: false, fallbackOnProviderFailure: false,
  };
}

export function chooseDefaultTutor(routing: TutorRouting, modelId: string): TutorRouting {
  const choice = routing.tutors.find((model) => model.modelId === modelId) ?? { modelId, effort: null };
  return { ...routing, tutors: [choice, ...routing.tutors.filter((model) => model.modelId !== modelId)] };
}

export function moveFallback(routing: TutorRouting, from: number, to: number): TutorRouting {
  if (from < 1 || to < 1 || from >= routing.tutors.length || to >= routing.tutors.length || from === to) return routing;
  const tutors = routing.tutors.slice();
  tutors.splice(to, 0, ...tutors.splice(from, 1));
  return { ...routing, tutors };
}

export function consultantChoices(routing: TutorRouting): ModelChoice[] {
  return [...(routing.consultant ? [routing.consultant] : []), ...(routing.additionalConsultants ?? [])];
}

export function withConsultants(routing: TutorRouting, [consultant, ...additionalConsultants]: ModelChoice[]): TutorRouting {
  return { ...routing, consultant: consultant ?? null, additionalConsultants };
}

export const ANNOTATION_INKS = {
  blue: { label: "Ink blue", light: "#1e4b8f", dark: "#8eb8ff" },
  indigo: { label: "Indigo", light: "#3730a3", dark: "#a5a3fa" },
  teal: { label: "Deep teal", light: "#0f766e", dark: "#66d2c2" },
  plum: { label: "Plum", light: "#6b21a8", dark: "#ce9dff" },
} as const;
export const TEXT_SIZES = { small: 0.9, default: 1, large: 1.2 } as const;
export const DEFAULT_APPEARANCE = {
  theme: "system" as "system" | "light" | "dark",
  textSize: "default" as keyof typeof TEXT_SIZES,
  reducedMotion: false,
  annotation: "blue" as keyof typeof ANNOTATION_INKS,
  split: 34,
  mathKeyboard: true,
};
export type DeviceAppearance = typeof DEFAULT_APPEARANCE;

/** Read preferences written by an older client or a partially written device store. */
export function parseDeviceAppearance(value: unknown): DeviceAppearance {
  if (!value || typeof value !== "object") return { ...DEFAULT_APPEARANCE };
  const input = value as Partial<DeviceAppearance>;
  return {
    theme: input.theme === "dark" || input.theme === "light" ? input.theme : "system",
    textSize: input.textSize === "small" || input.textSize === "large" ? input.textSize : "default",
    reducedMotion: input.reducedMotion === true,
    annotation: input.annotation === "indigo" || input.annotation === "teal" || input.annotation === "plum" ? input.annotation : "blue",
    split: typeof input.split === "number" && Number.isInteger(input.split) && input.split >= 25 && input.split <= 65 ? input.split : DEFAULT_APPEARANCE.split,
    mathKeyboard: input.mathKeyboard !== false,
  };
}

export const MAX_PROMPT_SHARE_BYTES = 250_000;

export function readPromptShare(content: string): Pick<PromptVersion, "title" | "text">[] {
  const data = JSON.parse(content) as { prompts?: unknown[] } | null;
  if (!Array.isArray(data?.prompts) || !data.prompts.length || data.prompts.length > 100) {
    throw new Error("Choose a learnt prompt export with 1–100 prompts.");
  }
  return data.prompts.map((prompt) => {
    if (!prompt || typeof prompt !== "object" || !("title" in prompt) || !("text" in prompt)
      || typeof prompt.title !== "string" || typeof prompt.text !== "string") {
      throw new Error("Each prompt needs a name and instructions.");
    }
    return { title: prompt.title, text: prompt.text };
  });
}
