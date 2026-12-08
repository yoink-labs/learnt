/**
 * Canvas objects: protocol types (commands, events, view state) for the
 * persistent lesson canvas.
 *
 * Every object has a stable ID and an integer revision that starts at 1 and
 * grows by one per accepted edit. Each revision is stored append-only with its
 * author, the turn or gesture that produced it, its parent revision and the
 * edit payload. The host derives the author from the caller (a learner session
 * today, a tutor turn later) and never reads it from a command.
 */
import type { ChessNavigation, ChessPosition, ChessSource } from "./chess.ts";
import type { SCHEMA_VERSION } from "./host.ts";

/**
 * text: a note, or a label when `anchorId` attaches it to another object.
 * arrow: two `points` (start, end); either end may be attached to an object.
 * pen: a freehand stroke, a simplified polyline in `points`.
 * ring: a GPS distance ring. Its box is the circle's bounding square
 *   (width = height = 2 × radius); moving it moves the center. See rings.ts.
 * mark: a learner's candidate position, the center of its box.
 */
export const OBJECT_KINDS = ["text", "rect", "ellipse", "arrow", "pen", "ring", "mark", "image", "chess"] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];
export type EditAuthor = "learner" | "tutor";

/** Keep user-supplied gesture IDs distinct from generated history keys. */
export function learnerGestureKey(cmd: { commandId: string; gestureId?: string }): string {
  if (!cmd.gestureId) return `cmd:${cmd.commandId}`;
  return /^(cmd|turn|rev|gst):/.test(cmd.gestureId) ? `gst:${cmd.gestureId}` : cmd.gestureId;
}

/** World coordinates: x/y is the top-left corner, width/height the box. */
export interface ObjectGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A world-space offset or position. */
export interface PathPoint {
  x: number;
  y: number;
}

/**
 * The editable properties of an object. `text` is the label (the body for a text object).
 *
 * Optional fields are omitted from objects that don't use them:
 *  - `points` (arrow, pen): relative to (x, y); x/y/width/height is their bounding box.
 *  - `anchorId` (text): the object this label is attached to. While set, x/y is
 *    the label's offset from the anchor's top-left, so the label follows the
 *    anchor when it moves. A label without an anchor is a free note.
 *  - `fromId` / `toId` (arrow): an end attached to an object is drawn at that
 *    object's edge; the stored point is the fallback.
 */
export interface ObjectProps extends ObjectGeometry {
  text: string;
  points?: PathPoint[];
  anchorId?: string | null;
  fromId?: string | null;
  toId?: string | null;
  /** Host-owned backlink on a note kept from a tutor reply. */
  sourceMessageId?: string;
  /** Content hash of an image object. Fixed for the lifetime of the object. */
  assetHash?: string;
  /** An editable line anchored to a specific photo revision. Omitted format means display LaTeX. */
  transcription?: { photoRevision: number; line: number; uncertainty?: string; format?: "text" };
  /** Host-verified position and variation for a chessboard. */
  chess?: ChessPosition;
}

export type ObjectPatch = Partial<Omit<ObjectProps, "sourceMessageId" | "assetHash" | "transcription" | "chess">>;

export interface CanvasObject extends ObjectProps {
  /** Stable for the object's whole life, including after delete and restore. */
  id: string;
  lessonId: string;
  kind: ObjectKind;
  /** Latest revision number (1 = created). */
  revision: number;
  deleted: boolean;
  /** Author of the latest revision. */
  author: EditAuthor;
  /** Author of the first revision: who made the object. Drives the tutor treatment. */
  createdBy: EditAuthor;
  createdAt: string;
  updatedAt: string;
}

export type RevisionOp = "create" | "update" | "delete" | "restore";

/** Provenance of one accepted edit (carried by events). */
export interface RevisionMeta {
  revision: number;
  /** null for the first revision. */
  parentRevision: number | null;
  author: EditAuthor;
  /** Set for tutor edits: the turn that made them. */
  turnId: string | null;
  /** Set for learner edits that belong to one gesture (a drag, a typing pause). */
  gestureId: string | null;
  /** Set when this revision was written by Undo or Redo of the gesture `targetGestureId`. */
  historyAction?: "undo" | "redo";
  targetGestureId?: string;
}

/** One immutable stored revision (GET …/objects/{id}/revisions). */
export interface ObjectRevision extends RevisionMeta {
  objectId: string;
  op: RevisionOp;
  commandId: string | null;
  /** Lesson event sequence that committed this revision. */
  sequence: number;
  /** The accepted edit as submitted. */
  payload: Record<string, unknown>;
  /** Object state after this revision. */
  state: ObjectProps & { kind: ObjectKind; deleted: boolean };
  createdAt: string;
}

// ---------------------------------------------------------------- commands

interface ObjectCommandBase {
  commandId: string;
  /** Groups the commands of one learner gesture into one history step. */
  gestureId?: string;
}

export interface CreateObjectCommand extends ObjectCommandBase {
  kind: "object.create";
  importSource?: import("./assets.ts").AttachmentSource;
  chessSource?: ChessSource;
  /** Optional client-chosen stable ID; the host assigns one otherwise. */
  objectId?: string;
  /** `points`, `anchorId`, `fromId` and `toId` as described on ObjectProps. */
  object: { kind: ObjectKind } & ObjectGeometry & Omit<ObjectPatch, keyof ObjectGeometry> & Pick<ObjectProps, "assetHash" | "transcription">;
}

export interface UpdateObjectCommand extends ObjectCommandBase {
  kind: "object.update";
  objectId: string;
  expectedRevision: number;
  /** Move (x, y), resize (width, height) and/or relabel (text). */
  patch: ObjectPatch & { chessMove?: string | null; chessNavigate?: ChessNavigation };
}

/** Shorthand for a label-only update (the PRD's example command). */
export interface LabelObjectCommand extends ObjectCommandBase {
  kind: "object.label";
  objectId: string;
  expectedRevision: number;
  text: string;
}

export interface DeleteObjectCommand extends ObjectCommandBase {
  kind: "object.delete";
  objectId: string;
  expectedRevision: number;
}

/** Recover a deleted object. Its ID and history are kept. */
export interface RestoreObjectCommand extends ObjectCommandBase {
  kind: "object.restore";
  objectId: string;
  expectedRevision: number;
}

export type ObjectCommand =
  | CreateObjectCommand
  | UpdateObjectCommand
  | LabelObjectCommand
  | DeleteObjectCommand
  | RestoreObjectCommand;

/**
 * Undo the learner's latest gesture, or redo the latest undone one. The host
 * writes new revisions (it never removes history) for every object the gesture
 * touched, in one transaction. `expectedGestureId` is the step the client is
 * showing; a different top of the stack is a 409 `history_moved`.
 */
export interface UndoCommand {
  commandId: string;
  kind: "canvas.undo";
  expectedGestureId?: string;
}

export interface RedoCommand {
  commandId: string;
  kind: "canvas.redo";
  expectedGestureId?: string;
}

export interface UndoTutorCommand {
  commandId: string;
  kind: "canvas.undo_tutor";
  gestureId: string;
  /** Binds confirmation to the selected tutor step and the affected object revisions. */
  previewToken: string;
}

export interface ConfirmUndoCommand {
  commandId: string;
  kind: "canvas.confirm_undo";
  gestureId: string;
  /** Binds confirmation to the latest learner gesture and the reviewed revisions. */
  previewToken: string;
}

export type HistoryCommand = UndoCommand | RedoCommand | UndoTutorCommand | ConfirmUndoCommand;

export function isHistoryCommand(cmd: { kind: string }): cmd is HistoryCommand {
  return cmd.kind === "canvas.undo" || cmd.kind === "canvas.redo" || cmd.kind === "canvas.undo_tutor" || cmd.kind === "canvas.confirm_undo";
}

export interface HistoryCommandResult {
  action: "undo" | "redo";
  /** The gesture that was undone or redone. */
  gestureId: string;
  objects: CanvasObject[];
}

export type ObjectCommandKind = ObjectCommand["kind"];

export const OBJECT_COMMAND_KINDS: readonly ObjectCommandKind[] = [
  "object.create",
  "object.update",
  "object.label",
  "object.delete",
  "object.restore",
];

export function isObjectCommand(cmd: { kind: string }): cmd is ObjectCommand {
  return (OBJECT_COMMAND_KINDS as readonly string[]).includes(cmd.kind);
}

/** Receipt result of an accepted object command. */
export interface ObjectCommandResult {
  objectId: string;
  /** The new revision. */
  revision: number;
  object: CanvasObject;
}

/**
 * 409 body for an edit whose expectedRevision is not the object's latest.
 * Nothing was written; the client keeps its draft and may reapply it on `current`.
 */
export interface StaleRevisionError {
  error: { code: "stale_revision"; message: string; current: CanvasObject };
}

// ---------------------------------------------------------------- events

interface ObjectEventBase<T extends string> {
  schemaVersion: typeof SCHEMA_VERSION;
  sequence: number;
  type: T;
  lessonId: string;
  commandId: string | null;
  result: { object: CanvasObject; revision: RevisionMeta; requestWiderCanvas?: true };
}

export type ObjectCreatedEvent = ObjectEventBase<"object.created">;
export type ObjectUpdatedEvent = ObjectEventBase<"object.updated">;
export type ObjectDeletedEvent = ObjectEventBase<"object.deleted">;
export type ObjectRestoredEvent = ObjectEventBase<"object.restored">;

export type ObjectEvent = ObjectCreatedEvent | ObjectUpdatedEvent | ObjectDeletedEvent | ObjectRestoredEvent;

export const OBJECT_EVENT_TYPES = ["object.created", "object.updated", "object.deleted", "object.restored"] as const;

export function isObjectEvent(event: { type: string }): event is ObjectEvent {
  return (OBJECT_EVENT_TYPES as readonly string[]).includes(event.type);
}

// ---------------------------------------------------------------- history

/**
 * One history step: the revisions of one gesture (a learner drag, stroke or
 * completed text edit), one tutor turn, or one Undo/Redo. Keys:
 * `gestureId` when the commands named one, else `turn:<turnId>` for tutor
 * edits, else `cmd:<commandId>`.
 */
export interface HistoryStep {
  gestureId: string;
  author: EditAuthor;
  turnId: string | null;
  action: "edit" | "undo" | "redo";
  /** For undo/redo: the gesture it reverted or reapplied. */
  targetGestureId: string | null;
  /** Lesson sequences of the step's first and last revision. Preview the canvas after the step at `sequence`. */
  firstSequence: number;
  sequence: number;
  objectIds: string[];
  /** Short description, e.g. "Moved box", "Drew a stroke". */
  summary: string;
  createdAt: string;
}

/** GET /lessons/{id}/history */
export interface CanvasHistory {
  lessonId: string;
  latestSequence: number;
  steps: HistoryStep[];
  /** The learner gesture Undo would revert, and the one Redo would reapply. */
  undo: HistoryStep | null;
  redo: HistoryStep | null;
}

export interface UndoPreview {
  gestureId: string;
  previewToken: string;
  changes: {
    current: CanvasObject;
    proposed: CanvasObject;
    /** Fields with later edits that the proposed reversal would overwrite. */
    overlaps: (keyof ObjectProps | "deleted")[];
  }[];
  /** Objects whose attachment changes on screen after the reversal. */
  affectedAttachments: {
    objectId: string;
    text: string;
    effect: "label_hidden" | "label_shown" | "label_moved" | "arrow_changed";
  }[];
}

export type TutorUndoPreview = UndoPreview;

/** GET /lessons/{id}/canvas?atSequence=N — read-only canvas version. */
export interface CanvasAtSequence {
  sequence: number;
  objects: CanvasObject[];
}

// ---------------------------------------------------------------- view state

/** Pan/zoom: a world point p appears on screen at (p - {x, y}) * zoom. */
export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

/** Per client and lesson: GET/PUT /api/v1/lessons/{id}/views/{clientId}. Not a lesson event. */
export interface ViewState {
  clientId: string;
  lessonId: string;
  viewport: Viewport;
  selectedObjectId: string | null;
  selectedQuestionId?: string | null;
  /** Chat pane share of the classroom width (0–1). */
  split: number | null;
  updatedAt: string;
}

export interface SaveViewStateRequest {
  viewport: Viewport;
  selectedObjectId: string | null;
  selectedQuestionId?: string | null;
  split: number | null;
}

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 8;
/** Bound on |x|, |y| for objects and viewports. */
export const WORLD_LIMIT = 1_000_000;
export const SIZE_MAX = 100_000;
export const LABEL_MAX = 2_000;
/** Points in one pen stroke (after simplification). */
export const POINTS_MAX = 2_000;
