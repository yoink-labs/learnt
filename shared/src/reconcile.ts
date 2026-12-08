/**
 * Client-side event reconciliation shared by web (and later the native Mac
 * client). Pure functions: snapshot + ordered events + transient deltas →
 * view state.
 */
import type { LessonEvent, LessonSnapshot, Message, ServerFrame, Turn, TutorViewEvent } from "./host.ts";
import { isObjectEvent, type CanvasObject } from "./canvas.ts";

import { applyNotebookPage, orderNotebookPages, type NotebookPage } from "./notebook.ts";
import type { CoachingState } from "./coaching.ts";
import type { PackLessonMaterial } from "./packages.ts";
import type { StudyChangeProposal, StudyDiagnostic } from "./study.ts";

export interface Provisional {
  turnId: string;
  index: number;
  text: string;
}

export interface LessonViewState {
  lessonId: string;
  title: string;
  /** Last applied committed sequence. */
  sequence: number;
  turns: Record<string, Turn>;
  messages: Message[];
  notebook: NotebookPage[];
  /** Streaming previews keyed by turn ID; removed when the turn settles. */
  provisional: Record<string, Provisional>;
  /** Committed canvas objects, including tombstones, keyed by stable ID. */
  canvasObjects: Record<string, CanvasObject>;
  /** Set when an event gap was detected; the client should reload the snapshot. */
  needsSnapshot: boolean;
  coaching?: CoachingState;
  packMaterial?: PackLessonMaterial;
  diagnostic?: StudyDiagnostic;
  studyChanges?: Record<string, StudyChangeProposal>;
  coachingDraft?: CanvasObject;
  tutorFocus?: TutorViewEvent;
  tutorHighlight?: TutorViewEvent;
  widerCanvasRequest?: number;
}

export function fromSnapshot(snapshot: LessonSnapshot): LessonViewState {
  const turns: Record<string, Turn> = {};
  for (const t of snapshot.turns) turns[t.id] = t;
  return {
    lessonId: snapshot.lesson.id,
    title: snapshot.lesson.title,
    sequence: snapshot.latestSequence,
    turns,
    messages: [...snapshot.messages],
    notebook: snapshot.notebook ?? [],
    provisional: {},
    ...(snapshot.coaching && { coaching: snapshot.coaching, coachingDraft: snapshot.objects.find((o) => o.id === snapshot.coaching?.objectId) }),
    ...(snapshot.packMaterial && { packMaterial: snapshot.packMaterial }),
    ...(snapshot.diagnostic && { diagnostic: snapshot.diagnostic }),
    ...(snapshot.studyChanges && { studyChanges: Object.fromEntries(snapshot.studyChanges.map((proposal) => [proposal.messageId, proposal])) }),
    canvasObjects: Object.fromEntries((snapshot.objects ?? []).map((object) => [object.id, object])),
    needsSnapshot: false,
  };
}

function upsertMessage(messages: Message[], message: Message): Message[] {
  if (messages.some((m) => m.id === message.id)) {
    return messages.map((m) => (m.id === message.id ? message : m));
  }
  return [...messages, message];
}

function settle(state: LessonViewState, turn: Turn): LessonViewState {
  const { [turn.id]: _dropped, ...provisional } = state.provisional;
  return { ...state, turns: { ...state.turns, [turn.id]: turn }, provisional };
}

/** Apply one committed event. Already-applied sequences are ignored. */
export function applyEvent(state: LessonViewState, event: LessonEvent): LessonViewState {
  if (event.lessonId !== state.lessonId) return state;
  if (event.sequence <= state.sequence) return state;
  if (event.sequence !== state.sequence + 1) return { ...state, needsSnapshot: true };

  let next: LessonViewState = { ...state, sequence: event.sequence };
  if (isObjectEvent(event)) {
    const object = event.result.object;
    next.canvasObjects = { ...state.canvasObjects, [object.id]: object };
    if (event.result.requestWiderCanvas && event.result.revision.author === "tutor") next.widerCanvasRequest = event.sequence;
  }
  switch (event.type) {
    case "study.diagnostic_finished":
      next.diagnostic = event.result;
      break;
    case "study.change_proposal":
      next.studyChanges = { ...state.studyChanges, [event.result.messageId]: event.result };
      break;
    case "notebook.page_changed":
      next.notebook = applyNotebookPage(state.notebook, event.result);
      break;
    case "notebook.reordered":
      next.notebook = orderNotebookPages(state.notebook, event.result);
      break;
    case "coaching.changed":
      next.coaching = event.result.coaching;
      if (event.result.draft) next.coachingDraft = event.result.draft;
      break;
    case "object.updated":
      if (event.result.object.id === next.coaching?.objectId) next.coachingDraft = event.result.object;
      break;
    case "canvas.focus":
      next.tutorFocus = event;
      break;
    case "canvas.highlight":
      next.tutorHighlight = event;
      break;
    case "lesson.created":
      next = { ...next, title: event.result.lesson.title };
      break;
    case "message.committed":
      next = { ...next, messages: upsertMessage(next.messages, event.result.message) };
      break;
    case "turn.started":
      next = { ...next, turns: { ...next.turns, [event.result.turn.id]: event.result.turn } };
      break;
    case "turn.routed":
      next = event.result.resetPreview ? settle(next, event.result.turn)
        : { ...next, turns: { ...next.turns, [event.result.turn.id]: event.result.turn } };
      break;
    case "turn.completed":
      // The committed message replaces its streaming preview.
      next = settle(next, event.result.turn);
      next = { ...next, messages: upsertMessage(next.messages, event.result.message) };
      break;
    case "turn.interrupted":
      next = settle(next, { ...event.result.turn, reason: event.result.reason });
      break;
    case "turn.failed":
      next = settle(next, { ...event.result.turn, error: event.result.error });
      break;
  }
  return next;
}

/** Apply a transient delta. Ignored once the turn has settled or if not newer. */
export function applyDelta(
  state: LessonViewState,
  delta: { lessonId: string; turnId: string; index: number; text: string },
): LessonViewState {
  if (delta.lessonId !== state.lessonId) return state;
  const turn = state.turns[delta.turnId];
  if (turn && turn.status !== "streaming") return state;
  const current = state.provisional[delta.turnId];
  if (current && current.index >= delta.index) return state;
  return {
    ...state,
    provisional: {
      ...state.provisional,
      [delta.turnId]: { turnId: delta.turnId, index: delta.index, text: delta.text },
    },
  };
}

export function applyFrame(state: LessonViewState, frame: ServerFrame): LessonViewState {
  switch (frame.kind) {
    case "event":
      return applyEvent(state, frame.event);
    case "delta":
      return applyDelta(state, frame);
    case "reset":
      return frame.lessonId === state.lessonId ? { ...state, needsSnapshot: true } : state;
    default:
      return state;
  }
}

export type TimelineItem =
  | { kind: "message"; message: Message }
  | { kind: "provisional"; turnId: string; text: string }
  | { kind: "status"; turn: Turn };

/**
 * The turn currently answering a learner message: the latest of its turns. A
 * retry (turn.retry) adds a turn for the same learnerMessageId and supersedes
 * the interrupted or failed one.
 */
export function latestTurnFor(state: LessonViewState, message: Message): Turn | undefined {
  let latest: Turn | undefined;
  for (const turn of Object.values(state.turns)) {
    if (turn.learnerMessageId !== message.id && turn.id !== message.turnId) continue;
    // Snapshot and replay both insert turns in commit order.
    latest = turn;
  }
  return latest;
}

/** Conversation order: committed messages, with live previews and interrupted/failed markers after their learner message. */
export function timeline(state: LessonViewState): TimelineItem[] {
  const items: TimelineItem[] = [];
  const tutorByTurn = new Set(state.messages.filter((m) => m.author === "tutor").map((m) => m.turnId));
  for (const message of state.messages) {
    items.push({ kind: "message", message });
    if (message.author !== "learner") continue;
    const turn = latestTurnFor(state, message);
    if (!turn || tutorByTurn.has(turn.id)) continue;
    const preview = state.provisional[turn.id];
    if (turn.status === "streaming") {
      items.push({ kind: "provisional", turnId: turn.id, text: preview?.text ?? "" });
    } else if (turn.status === "interrupted" || turn.status === "failed") {
      items.push({ kind: "status", turn });
    }
  }
  return items;
}

export function activeTurn(state: LessonViewState): Turn | null {
  return Object.values(state.turns).find((t) => t.status === "streaming") ?? null;
}

/** The lesson's latest turn when it can be retried (interrupted or failed, and nothing streaming). */
export function retryableTurn(state: LessonViewState): Turn | null {
  let latest: Turn | null = null;
  for (const turn of Object.values(state.turns)) latest = turn;
  return latest && (latest.status === "interrupted" || latest.status === "failed") ? latest : null;
}
