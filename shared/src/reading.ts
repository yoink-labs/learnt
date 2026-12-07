/**
 * Leave and resume (S05): per-client, per-lesson reading state.
 *
 * Kept apart from the canvas view state (viewport, selection, split) on
 * purpose: both are "view state keyed by client and lesson" in the PRD, but
 * they ship in separate stories and can merge into one record later without
 * changing these shapes.
 *
 * Reading state is not committed teaching state: it has no command receipt or
 * sequenced event. Each part (draft, anchor) carries the client's own clock
 * (`draftAt`, `anchorAt`, ms since epoch) and the host keeps the newest write,
 * so a slow or replayed save can never overwrite a newer one.
 */

import type { Lesson, Message, TurnStatus } from "./host.ts";

/** Where the learner was reading in the transcript. */
export interface TranscriptAnchor {
  /** The message at the top of the visible transcript, or null for "from the start". */
  messageId: string | null;
  /** Pixels the top of the view sat below the top of that message (≥ 0). */
  offset: number;
  /** The learner was following the end of the conversation: reopen at the end. */
  atEnd: boolean;
}

export interface ReadingState {
  lessonId: string;
  clientId: string;
  /** The unsent composer text ("" when none). */
  draft: string;
  draftAt: number;
  /** The selection in this revision of the draft, in UTF-16 offsets. */
  draftSelection?: DraftSelection | null;
  anchor: TranscriptAnchor | null;
  anchorAt: number;
  /** When this client last opened the lesson (ISO), or null. */
  openedAt: string | null;
  /** True when this client has no anchor yet and `anchor` was taken from the client that read this lesson last. */
  anchorFromOtherClient: boolean;
}

/** PUT /api/v1/lessons/{id}/reading. Every part is optional; a part is written only if newer than the stored one. */
export interface ReadingUpdate {
  clientId: string;
  draft?: string;
  draftAt?: number;
  draftSelection?: DraftSelection | null;
  anchor?: TranscriptAnchor | null;
  anchorAt?: number;
  /** Mark the lesson opened by this client now (drives Continue). */
  opened?: boolean;
}

/** GET /api/v1/continue?client=…: what Home offers to resume. `lesson` is null in an empty library. */
export interface ContinuePreview {
  lesson: Lesson | null;
  /** The latest learner message and the tutor reply to it, if any. */
  lastLearner: Message | null;
  lastTutor: Message | null;
  /** Status of the lesson's latest turn, e.g. "interrupted" when a reply was cut off. */
  lastTurnStatus: TurnStatus | null;
  /** Latest activity: the lesson's last committed change or this client's last visit, whichever is newer. */
  lastActivityAt: string | null;
  /** This client's unsent draft in that lesson ("" when none). */
  draft: string;
}

export type DraftSelection = { start: number; end: number };
export type LessonDraft = { text: string; at: number; selection?: DraftSelection | null };

export function normalizeDraftSelection(text: string, selection?: DraftSelection | null): DraftSelection | null {
  if (!text.length || !selection || !Number.isSafeInteger(selection.start) || !Number.isSafeInteger(selection.end)
    || selection.start < 0 || selection.end < selection.start) return null;
  return { start: Math.min(selection.start, text.length), end: Math.min(selection.end, text.length) };
}

export function sameDraftSelection(a?: DraftSelection | null, b?: DraftSelection | null): boolean {
  return (!a && !b) || (!!a && !!b && a.start === b.start && a.end === b.end);
}

export function clearSentLessonDraft(current: LessonDraft, sentAt: number): LessonDraft | null {
  if (current.at !== sentAt) return null;
  // A delayed handoff receipt must not jump past edits saved while it was pending.
  return { text: "", at: sentAt + 1 };
}
