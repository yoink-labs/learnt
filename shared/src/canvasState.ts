/**
 * Client-side canvas reconciliation, shared by web and (later) the native Mac
 * client. Pure functions over:
 *
 *  - committed objects from the snapshot and ordered object events,
 *  - pending edits this client sent and the host hasn't answered yet
 *    (shown optimistically on top of the committed state),
 *  - conflicts: edits the host rejected as stale. The draft is kept next to
 *    the host's current object until the learner reapplies or discards it.
 */
import type { CanvasObject, ObjectKind, ObjectPatch } from "./canvas.ts";
import { isObjectEvent } from "./canvas.ts";
import type { LessonEvent, LessonSnapshot, ServerFrame } from "./host.ts";

export type EditOp = "create" | "update" | "delete" | "restore";

export interface PendingEdit {
  commandId: string;
  objectId: string;
  op: EditOp;
  /** expectedRevision sent with the command (0 for create). */
  baseRevision: number;
  /** For create: the full props; for update: the changed props. */
  patch: ObjectPatch;
  /** For create. */
  kind?: ObjectKind;
}

export interface Conflict {
  objectId: string;
  op: EditOp;
  /** The learner's edit that was not applied. */
  draft: ObjectPatch;
  /** Revision the draft was based on. */
  baseRevision: number;
  /** The host's latest object (kept up to date by later events). */
  current: CanvasObject;
}

export interface CanvasState {
  lessonId: string;
  /** Last applied lesson sequence. */
  sequence: number;
  /** Committed objects, including deleted ones (recoverable). */
  objects: Record<string, CanvasObject>;
  pending: PendingEdit[];
  conflicts: Record<string, Conflict>;
  /** An event gap was seen: reload the snapshot. */
  needsSnapshot: boolean;
}

export function emptyCanvas(lessonId: string): CanvasState {
  return { lessonId, sequence: 0, objects: {}, pending: [], conflicts: {}, needsSnapshot: false };
}

/** Start (or restart) from a snapshot. Pending edits and conflicts of `prev` survive a reload. */
export function canvasFromSnapshot(snapshot: LessonSnapshot, prev?: CanvasState): CanvasState {
  const objects: Record<string, CanvasObject> = {};
  for (const o of snapshot.objects ?? []) objects[o.id] = o;
  const conflicts: Record<string, Conflict> = {};
  for (const [id, c] of Object.entries(prev?.conflicts ?? {})) {
    conflicts[id] = { ...c, current: newer(c.current, objects[id]) };
  }
  return {
    lessonId: snapshot.lesson.id,
    sequence: snapshot.latestSequence,
    objects,
    pending: prev?.pending ?? [],
    conflicts,
    needsSnapshot: false,
  };
}

export function conflictFor(state: CanvasState, id: string): Conflict | undefined {
  return Object.hasOwn(state.conflicts, id) ? state.conflicts[id] : undefined;
}

function newer(a: CanvasObject, b: CanvasObject | undefined): CanvasObject {
  return b && b.revision > a.revision ? b : a;
}

/** Upsert a committed object unless we already hold the same or a later revision. */
export function upsertObject(state: CanvasState, object: CanvasObject): CanvasState {
  const known = state.objects[object.id];
  if (known && known.revision >= object.revision) return state;
  const conflict = conflictFor(state, object.id);
  return {
    ...state,
    objects: { ...state.objects, [object.id]: object },
    conflicts: conflict ? { ...state.conflicts, [object.id]: { ...conflict, current: newer(conflict.current, object) } } : state.conflicts,
  };
}

/** Apply one committed lesson event in order. Non-object events only advance the sequence. */
export function applyCanvasEvent(state: CanvasState, event: LessonEvent): CanvasState {
  if (event.lessonId !== state.lessonId || event.sequence <= state.sequence) return state;
  if (event.sequence !== state.sequence + 1) return { ...state, needsSnapshot: true };
  const next = { ...state, sequence: event.sequence };
  if (!isObjectEvent(event)) return next;
  return event.commandId
    ? settleEdit(next, event.commandId, event.result.object)
    : upsertObject(next, event.result.object);
}

export function applyCanvasFrame(state: CanvasState, frame: ServerFrame): CanvasState {
  if (frame.kind === "event") return applyCanvasEvent(state, frame.event);
  if (frame.kind === "reset" && frame.lessonId === state.lessonId) return { ...state, needsSnapshot: true };
  return state;
}

// ---------------------------------------------------------------- local edits

export function submitEdit(state: CanvasState, edit: PendingEdit): CanvasState {
  return { ...state, pending: [...state.pending.filter((p) => p.commandId !== edit.commandId), edit] };
}

/** The host accepted the edit: drop it from pending and take the committed object. */
export function settleEdit(state: CanvasState, commandId: string, object: CanvasObject): CanvasState {
  const pending = state.pending.filter((p) => p.commandId !== commandId);
  return upsertObject({ ...state, pending }, object);
}

/**
 * The host rejected the edit as stale. Nothing was written; keep the draft
 * as a conflict next to the host's current object.
 */
export function rejectEdit(state: CanvasState, commandId: string, current: CanvasObject): CanvasState {
  const edit = state.pending.find((p) => p.commandId === commandId);
  const pending = state.pending.filter((p) => p.commandId !== commandId);
  let next = upsertObject({ ...state, pending }, current);
  if (!edit) return next;
  const earlier = conflictFor(next, edit.objectId);
  const conflict: Conflict = {
    objectId: edit.objectId,
    op: edit.op,
    // Two rejected drafts on one object merge; the later edit wins per prop.
    draft: earlier && earlier.op === edit.op ? { ...earlier.draft, ...edit.patch } : edit.patch,
    baseRevision: edit.baseRevision,
    current: newer(current, next.objects[edit.objectId]),
  };
  next = { ...next, conflicts: { ...next.conflicts, [edit.objectId]: conflict } };
  return next;
}

/** The edit failed for another reason (validation, network): drop the optimistic change. */
export function dropEdit(state: CanvasState, commandId: string): CanvasState {
  return { ...state, pending: state.pending.filter((p) => p.commandId !== commandId) };
}

/** Turn a conflict back into a pending edit based on the current revision. */
export function reapplyConflict(
  state: CanvasState,
  objectId: string,
  commandId: string,
): { state: CanvasState; edit: PendingEdit | null } {
  const conflict = conflictFor(state, objectId);
  if (!conflict) return { state, edit: null };
  const { [objectId]: _taken, ...conflicts } = state.conflicts;
  const edit: PendingEdit = {
    commandId,
    objectId,
    op: conflict.op,
    baseRevision: conflict.current.revision,
    patch: conflict.draft,
  };
  return { state: submitEdit({ ...state, conflicts }, edit), edit };
}

export function discardConflict(state: CanvasState, objectId: string): CanvasState {
  const { [objectId]: _gone, ...conflicts } = state.conflicts;
  return { ...state, conflicts };
}

// ---------------------------------------------------------------- selectors

/** Live objects as this client should draw them: committed state plus pending edits, in order. */
export function visibleObjects(state: CanvasState): CanvasObject[] {
  const view: Record<string, CanvasObject> = { ...state.objects };
  for (const edit of state.pending) {
    const base = Object.hasOwn(view, edit.objectId) ? view[edit.objectId] : undefined;
    switch (edit.op) {
      case "create":
        if (!base) {
          view[edit.objectId] = {
            id: edit.objectId,
            lessonId: state.lessonId,
            kind: edit.kind ?? "text",
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            text: "",
            ...edit.patch,
            revision: 0,
            deleted: false,
            author: "learner",
            createdBy: "learner",
            // Sorts after committed objects, so a new object draws on top until the host answers.
            createdAt: "~pending",
            updatedAt: "~pending",
          };
        }
        break;
      case "update":
        if (base) view[edit.objectId] = { ...base, ...edit.patch };
        break;
      case "delete":
        if (base) view[edit.objectId] = { ...base, deleted: true };
        break;
      case "restore":
        if (base) view[edit.objectId] = { ...base, deleted: false };
        break;
    }
  }
  return Object.values(view)
    .filter((o) => !o.deleted)
    .sort((a, b) => cmp(a.createdAt, b.createdAt) || cmp(a.id, b.id));
}

/** Code-unit order (ISO timestamps, IDs), not locale order. */
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function isPending(state: CanvasState, objectId: string): boolean {
  return state.pending.some((p) => p.objectId === objectId);
}
