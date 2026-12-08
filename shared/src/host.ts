import type { ConnectionRoute, RouteStatus } from "./deviceSettings.ts";
/**
 * Host ⇄ client protocol (versioned API under /api/v1).
 *
 * The host validates these shapes at runtime (host/src/protocol.ts); the web,
 * macOS and iOS (React Native) clients use them directly.
 * shared/fixtures/protocol.json is checked by tests on both sides.
 */

import type { Exploration } from "./exploration.ts";
import type { GlossaryTerm } from "./glossary.ts";
import type { ConceptCitation } from "./concepts.ts";
import type { CoachingChangedEvent, CoachingCommand, CoachingState } from "./coaching.ts";
import type { Attachment, PdfCitation } from "./assets.ts";
import type { BridgeErrorBody, TutorRoute } from "./tutor.ts";
import type { CanvasObject, HistoryCommand, ObjectCommand, ObjectEvent, UndoPreview } from "./canvas.ts";
import type { Attempt, PhotoAnswerTarget, QuestionCommand, QuestionEvent, QuestionVersionRef } from "./questions.ts";
import type { ObservationCommand, ObservationRecordedEvent } from "./observations.ts";
import type { BankCommand, CardSavedEvent } from "./bank.ts";
import type { PackLessonMaterial } from "./packages.ts";
import type { StudyChangeDecision, StudyChangeProposal, StudyDiagnostic } from "./study.ts";

import type { ObjectReference, SelectionAttachment, SelectionReference } from "./discussion.ts";

import type { NotebookCommand, NotebookOrderResult, NotebookPage, NotebookPageResult } from "./notebook.ts";

export const SCHEMA_VERSION = 1 as const;
export const API_PREFIX = "/api/v1" as const;

// ---------------------------------------------------------------- records

export type TurnStatus = "streaming" | "completed" | "interrupted" | "failed";
export type MessageAuthor = "learner" | "tutor";

export interface Lesson {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** Latest committed event sequence for this lesson. */
  latestSequence: number;
}

export interface Turn {
  id: string;
  lessonId: string;
  status: TurnStatus;
  learnerMessageId: string;
  /** Adapter that handled the turn, e.g. "demo". */
  adapter: string;
  model: string | null;
  createdAt: string;
  completedAt: string | null;
  /** Interrupted turns: why ("cancelled" by Stop, "host_restart", …). Omitted otherwise. */
  reason?: string;
  /** Failed turns: the tutor error with its recovery hint. Omitted otherwise. */
  error?: BridgeErrorBody;
  route?: TutorRoute;
}

/** An earlier exchange and the lesson the learner can resume from its saved position. */
export interface RelatedLesson {
  lessonId: string;
  lessonTitle: string;
  messageId: string;
}

export interface Message {
  id: string;
  lessonId: string;
  turnId: string;
  author: MessageAuthor;
  text: string;
  glossary?: GlossaryTerm[];
  purpose?: "math_answer";
  freeformQuestion?: QuestionVersionRef;
  selection?: SelectionAttachment;
  attachments?: Attachment[];
  relatedLesson?: RelatedLesson;
  conceptCitation?: ConceptCitation;
  pdfCitations?: PdfCitation[];
  createdAt: string;
}

export interface LessonSnapshot {
  schemaVersion: typeof SCHEMA_VERSION;
  lesson: Lesson;
  /** Subscribe to events after this sequence. */
  latestSequence: number;
  turns: Turn[];
  messages: Message[];
  /** Live (not deleted) canvas objects at latestSequence. */
  objects: CanvasObject[];
  /** Ordered live pages. Older hosts may omit the notebook. */
  notebook?: NotebookPage[];
  coaching?: CoachingState;
  packMaterial?: PackLessonMaterial;
  diagnostic?: StudyDiagnostic;
  studyChanges?: StudyChangeProposal[];
}

// ---------------------------------------------------------------- commands

export interface SendMessageCommand {
  commandId: string;
  kind: "message.send";
  text: string;
  purpose?: "math_answer";
  /** The sending client (see ReadingState): its saved draft for this lesson is cleared when the message commits. Not part of the command's identity. */
  clientId?: string;
  /** Revision of the composer draft submitted by this intent. */
  draftAt?: number;
  selection?: SelectionReference;
  attachments?: Attachment[];
  /** Submit these attachments as the answer to a specific version of a question. */
  photoAnswer?: PhotoAnswerTarget;
  /** Practice conversationally while this structured question is paused. */
  freeformQuestion?: QuestionVersionRef;
  /** A reply to an anchored Watch along intervention. */
  coachingNoteId?: string;
}

export interface CancelTurnCommand {
  commandId: string;
  kind: "turn.cancel";
  turnId: string;
}

/**
 * Run an interrupted or failed turn again for the same learner message. The
 * host starts a new turn whose learnerMessageId is the original message; no
 * learner message is added. Only the lesson's latest turn can be retried.
 */
export interface RetryTurnCommand {
  commandId: string;
  kind: "turn.retry";
  turnId: string;
}

export interface KeepReplyCommand {
  kind: "canvas.keep_reply";
  commandId: string;
  messageId: string;
  x: number;
  y: number;
  /** The transcript's Keep action can open a live note already linked to this reply. */
  reuseExisting?: true;
}

export interface PlaceAssetCommand {
  kind: "asset.place";
  commandId: string;
  hash: string;
  page?: number;
  x: number;
  y: number;
}

export type LessonCommand = PlaceAssetCommand | KeepReplyCommand | SendMessageCommand | CancelTurnCommand | RetryTurnCommand | ObjectCommand | HistoryCommand | QuestionCommand | ObservationCommand | BankCommand | NotebookCommand | CoachingCommand | StudyChangeDecision;
export type LessonCommandKind = LessonCommand["kind"];

export interface CreateLessonRequest {
  commandId: string;
  title: string;
}

export interface CommandReceipt<R = unknown> {
  commandId: string;
  lessonId: string;
  /** Latest committed sequence after this command. */
  sequence: number;
  result: R;
}

export interface SendMessageResult {
  turnId: string;
  messageId: string;
  attempt?: Attempt;
}

export interface CancelTurnResult {
  turnId: string;
  status: TurnStatus;
}

export interface RetryTurnResult {
  /** The new turn. */
  turnId: string;
  /** The original learner message, reused. */
  messageId: string;
  retryOf: string;
}

export interface CreateLessonResult {
  lesson: Lesson;
}

export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "command_id_reused"
  | "turn_in_progress"
  | "turn_not_retryable"
  | "tutor_unavailable"
  | "stale_revision"
  | "page_exists"
  | "nothing_to_undo"
  | "composition_undone"
  | "object_exists"
  | "object_deleted"
  | "object_not_deleted"
  | "question_not_found"
  | "question_version_stale"
  | "not_a_mark"
  | "no_more_hints"
  | "attempt_not_found"
  | "observation_not_found"
  | "observation_superseded"
  | "evidence_not_found"
  | "package_dependency_unavailable"
  | "package_preview_changed"
  | "package_install_failed"
  | "answer_unreadable"
  | "study_archived"
  | "study_not_ready"
  | "card_not_found"
  | "pairing_failed"
  | "pairing_rate_limited";

export interface ApiError {
  /** `current` is set for stale_revision / object_deleted / object_not_deleted conflicts. */
  error: { code: ApiErrorCode; message: string; current?: CanvasObject; undoPreview?: UndoPreview };
}

// ---------------------------------------------------------------- events

interface EventBase<T extends string, R> {
  schemaVersion: typeof SCHEMA_VERSION;
  sequence: number;
  type: T;
  lessonId: string;
  commandId: string | null;
  result: R;
}

export type LessonCreatedEvent = EventBase<"lesson.created", { lesson: Lesson }>;
export type MessageCommittedEvent = EventBase<"message.committed", { message: Message }>;
export type TurnStartedEvent = EventBase<"turn.started", { turn: Turn }>;
export type TurnRoutedEvent = EventBase<"turn.routed", { turn: Turn; resetPreview: boolean }>;
export type TurnCompletedEvent = EventBase<"turn.completed", { turn: Turn; message: Message }>;
export type TurnInterruptedEvent = EventBase<"turn.interrupted", { turn: Turn; reason: string }>;
export type TurnFailedEvent = EventBase<
  "turn.failed",
  { turn: Turn; error: BridgeErrorBody }
>;

export type TutorViewEvent = EventBase<"canvas.focus" | "canvas.highlight", ObjectReference & { turnId: string }>;

export type StudyChangedEvent = EventBase<"study.changed", { revision: number; change: "created" | "research" | "proposed" | "edited" | "archived" | "started" | "rescheduled" | "diagnostic_finished" }>;
export type StudyDiagnosticFinishedEvent = EventBase<"study.diagnostic_finished", { goalId: string; finishedAt: string }>;
export type NotebookPageEvent = EventBase<"notebook.page_changed", NotebookPageResult>;
export type NotebookOrderEvent = EventBase<"notebook.reordered", NotebookOrderResult>;

export type LessonEvent =
  | LessonCreatedEvent
  | MessageCommittedEvent
  | TurnStartedEvent
  | TurnRoutedEvent
  | TurnCompletedEvent
  | TurnInterruptedEvent
  | TurnFailedEvent
  | TutorViewEvent
  | ObjectEvent
  | QuestionEvent
  | ObservationRecordedEvent
  | StudyChangedEvent
  | StudyDiagnosticFinishedEvent
  | EventBase<"study.change_proposal", StudyChangeProposal>
  | CardSavedEvent
  | NotebookPageEvent
  | NotebookOrderEvent
  | CoachingChangedEvent
  | EventBase<"exploration.origin" | "exploration.changed", Exploration>
  | EventBase<"exploration.suggested", { messageId: string; topic: string }>;

export type LessonEventType = LessonEvent["type"];

// ---------------------------------------------------------------- websocket

/** Client → host frames on /api/v1/events. */
export type ClientFrame =
  | { kind: "subscribe"; lessonId: string; afterSequence: number }
  | { kind: "unsubscribe"; lessonId: string };

/**
 * Host → client frames.
 * - event: a committed, sequenced event (replayed in order, then live).
 * - delta: transient provisional tutor text for a streaming turn. Not stored,
 *   not sequenced. `text` is the full provisional text so far, so frames are
 *   idempotent; ignore a frame whose index is not newer than the one applied.
 * - subscribed: replay finished; live events follow.
 * - reset: replay history unavailable; reload the snapshot.
 * - error: a frame could not be handled.
 */
export type ServerFrame =
  | { kind: "event"; event: LessonEvent }
  | { kind: "delta"; lessonId: string; turnId: string; index: number; text: string }
  | { kind: "subscribed"; lessonId: string; latestSequence: number }
  | { kind: "reset"; lessonId: string; reason: string }
  | { kind: "error"; code: string; message: string };

export interface SessionInfo {
  authenticated: true;
  schemaVersion: typeof SCHEMA_VERSION;
  adapter: string;
  demo: boolean;
  /** The host identity's fingerprint, as pinned by paired phones ("3FA2-91C0-…"). */
  fingerprint?: string;
  /** How this request authenticated: session cookie, native Mac client, or a paired device. */
  client?: "browser" | "native" | "device";
}

// ---------------------------------------------------------------- paired devices (S25-lite)

export interface PairedDevice {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string | null;
  route?: ConnectionRoute | "Local";
  latencyMs?: number;
}

/** GET /devices (browser or Mac app only). */
export interface DevicesInfo {
  devices: PairedDevice[];
  /** The active pairing code, if any. */
  pairing: PairingOffer | null;
  fingerprint: string;
  lan: { enabled: boolean; urls: string[] };
  hostName?: string;
  routes?: RouteStatus[];
  relayAccountUrl?: string;
}

/** POST /devices/pairing: a new single-use code ("XXXX-XXXX") and how a phone reaches this host. */
export interface PairingOffer {
  code: string;
  expiresAt: string;
  fingerprint: string;
  hostName: string;
  urls: string[];
  /** learnt://pair?host=…&code=…&fp=… */
  link: string;
  qr?: string[];
}

/** POST /auth/pair {code, name} → the device's bearer token. */
export interface PairResult {
  token: string;
  deviceId: string;
  hostId: string;
  fingerprint: string;
  hostName: string;
}
