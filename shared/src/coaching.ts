import type { CanvasObject } from "./canvas.ts";
import type { ObjectReference } from "./discussion.ts";
import type { SCHEMA_VERSION } from "./host.ts";

export type WorkMode = "writing" | "code";

/** UTF-16 offsets into an immutable canvas text revision. */
export interface WorkAnchor extends ObjectReference {
  start: number;
  end: number;
  quote: string;
  line: number;
}

export interface CoachingNote {
  id: string;
  kind: "nudge" | "pause";
  issue: string;
  message: string;
  anchor: WorkAnchor;
}

export interface CoachingEdit {
  id: string;
  issue: string;
  message: string;
  anchor: WorkAnchor;
  revision: number;
  replacement: string;
}

export interface CoachingState {
  objectId: string;
  mode: WorkMode;
  objective: string;
  watching: boolean;
  allowPause: boolean;
  requiresPrediction?: boolean;
  question?: { id: string; version: number };
  note: CoachingNote | null;
  edit: CoachingEdit | null;
}

export interface CoachingReply {
  note: CoachingNote;
  messageId: string;
  text: string;
}

export interface CoachingReview {
  mode: WorkMode;
  objective: string;
  draft: CanvasObject;
  deferred: CoachingNote | null;
  allowPause: boolean;
  replies: CoachingReply[];
  undoneIssues: string[];
  dismissedIssues: string[];
}

export type CoachingCommand =
  | { commandId: string; kind: "coaching.start"; mode: WorkMode; objective: string; allowPause: boolean; requiresPrediction?: boolean; question?: CoachingState["question"] }
  | { commandId: string; kind: "coaching.watch"; watching: boolean; allowPause: boolean }
  | { commandId: string; kind: "coaching.edit"; expectedRevision: number; text: string }
  | { commandId: string; kind: "coaching.keep_going" | "coaching.dismiss"; noteId: string }
  | { commandId: string; kind: "coaching.undo"; editId: string; expectedRevision: number };

export function isCoachingCommand(cmd: { kind: string }): cmd is CoachingCommand {
  return cmd.kind.startsWith("coaching.");
}

export interface CoachingChangedEvent {
  schemaVersion: typeof SCHEMA_VERSION;
  sequence: number;
  type: "coaching.changed";
  lessonId: string;
  commandId: string | null;
  result: { coaching: CoachingState; draft?: CanvasObject; reply?: CoachingReply };
}

export interface CoachingResult {
  coaching: CoachingState;
  draft: CanvasObject;
}

/** Known, unambiguous slips eligible for a direct edit. Other changes need a comment. */
const spellingCorrections = new Map(Object.entries({
  teh: "the", recieve: "receive", seperate: "separate", definately: "definitely", becuase: "because",
}));

export function incidentalCorrection(word: string): string | undefined {
  const lower = word.toLowerCase();
  const correction = spellingCorrections.get(lower);
  if (!correction) return;
  if (word === lower) return correction;
  if (word === word.toUpperCase()) return correction.toUpperCase();
  if (word === lower[0]!.toUpperCase() + lower.slice(1)) return correction[0]!.toUpperCase() + correction.slice(1);
}

/** Collapse a text change into the old and new boundaries of its changed region. */
export function changedSpan(before: string, after: string): { start: number; end: number; nextEnd: number } {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let end = before.length;
  let nextEnd = after.length;
  while (end > start && nextEnd > start && before[end - 1] === after[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
  return { start, end, nextEnd };
}
