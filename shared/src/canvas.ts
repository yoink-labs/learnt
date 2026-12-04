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
import type { SCHEMA_VERSION } from "./host.ts";

export type ObjectKind = "text" | "rect" | "ellipse";
export type EditAuthor = "learner" | "tutor";

/** World coordinates: x/y is the top-left corner, width/height the box. */
export interface ObjectGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The editable properties of an object. `text` is the label (the body for a text object). */
export interface ObjectProps extends ObjectGeometry {
  text: string;
}

export type ObjectPatch = Partial<ObjectProps>;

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
  /** Optional client-chosen stable ID; the host assigns one otherwise. */
  objectId?: string;
  object: { kind: ObjectKind } & ObjectGeometry & { text?: string };
}

export interface UpdateObjectCommand extends ObjectCommandBase {
  kind: "object.update";
  objectId: string;
  expectedRevision: number;
  /** Move (x, y), resize (width, height) and/or relabel (text). */
  patch: ObjectPatch;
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
  result: { object: CanvasObject; revision: RevisionMeta };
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
  /** Chat pane share of the classroom width (0–1). */
  split: number | null;
  updatedAt: string;
}

export interface SaveViewStateRequest {
  viewport: Viewport;
  selectedObjectId: string | null;
  split: number | null;
}

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 8;
/** Bound on |x|, |y| for objects and viewports. */
export const WORLD_LIMIT = 1_000_000;
export const SIZE_MAX = 100_000;
export const LABEL_MAX = 2_000;
