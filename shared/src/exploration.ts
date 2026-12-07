import type { SaveViewStateRequest } from "./canvas.ts";
import type { Message } from "./host.ts";

export interface Exploration {
  lessonId: string;
  parentId: string;
  title: string;
  anchor: Message;
  canvasSequence: number;
  saved: boolean;
  offeredByTutor?: true;
}

export interface RevisedSlot {
  goalId: string;
  activityId: string;
  revision: number;
  title: string;
  date: string | null;
  suggestedDate: string | null;
  minutes: number;
}

export interface LessonExplorations {
  origin: Exploration | null;
  /** The root lesson when this is an exploration of another exploration. */
  mainLessonId?: string;
  branches: Exploration[];
  suggestions: Record<string, string>;
  pending: RevisedSlot | null;
}

export type ExplorationCommand =
  | { kind: "exploration.start"; commandId: string; messageId: string; clientId?: string; view?: SaveViewStateRequest }
  | { kind: "exploration.save"; commandId: string };

export interface ExplorationResult {
  lessonId: string;
  parentId: string;
}
