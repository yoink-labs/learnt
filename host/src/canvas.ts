/**
 * Canvas objects: stable IDs, append-only revisions, stale-revision conflicts
 * and per-client view state.
 *
 * Each accepted edit runs in one serialized transaction that writes the
 * command receipt, the object's current row, one immutable revision row and
 * the ordered lesson event. The author comes from the caller (`Actor`), never
 * from the command: HTTP callers are the learner; a tutor turn (S08/S09) will
 * pass its turn ID.
 *
 * A stale `expectedRevision` writes nothing and is not stored as a receipt:
 * the client keeps its draft and resubmits it against the current revision
 * with a new command ID.
 */
import type {
  CanvasObject,
  EditAuthor,
  LessonEvent,
  ObjectCommand,
  ObjectCommandResult,
  ObjectKind,
  ObjectProps,
  ObjectRevision,
  RevisionMeta,
  RevisionOp,
  SaveViewStateRequest,
  ViewState,
} from "@learnt/protocol";
import { utcnow, type Row } from "./db.ts";
import { InvalidPayload, objectIdCheck, parseLessonCommand, parseSaveViewState, clientIdCheck } from "./protocol.ts";
import { CommandRejected, newId, payloadHash, type Outcome, type Receipt, type Store } from "./store.ts";

/** Who is editing. Derived by the host from the authenticated caller. */
export type Actor = { author: "learner" } | { author: "tutor"; turnId: string };

export const LEARNER: Actor = { author: "learner" };

type State = ObjectProps & { kind: ObjectKind; deleted: boolean };

const s = (v: unknown) => v as string;
const sn = (v: unknown) => (v ?? null) as string | null;
const nn = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export function toCanvasObject(row: Row): CanvasObject {
  const state = JSON.parse(s(row.state_json)) as ObjectProps;
  return {
    id: s(row.id),
    lessonId: s(row.lesson_id),
    kind: s(row.kind) as ObjectKind,
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    text: state.text,
    revision: Number(row.revision),
    deleted: Number(row.deleted) === 1,
    author: s(row.author) as EditAuthor,
    createdAt: s(row.created_at),
    updatedAt: s(row.updated_at),
  };
}

function toRevision(row: Row): ObjectRevision {
  return {
    objectId: s(row.object_id),
    revision: Number(row.revision),
    parentRevision: nn(row.parent_revision),
    op: s(row.op) as RevisionOp,
    author: s(row.author) as EditAuthor,
    turnId: sn(row.turn_id),
    gestureId: sn(row.gesture_id),
    commandId: sn(row.command_id),
    sequence: Number(row.sequence),
    payload: JSON.parse(s(row.payload_json)),
    state: JSON.parse(s(row.state_json)),
    createdAt: s(row.created_at),
  };
}

const EVENT_FOR: Record<RevisionOp, LessonEvent["type"]> = {
  create: "object.created",
  update: "object.updated",
  delete: "object.deleted",
  restore: "object.restored",
};

const props = (o: ObjectProps): ObjectProps => ({ x: o.x, y: o.y, width: o.width, height: o.height, text: o.text });

export class CanvasStore {
  constructor(readonly store: Store) {}

  private get db() {
    return this.store.db;
  }

  // ------------------------------------------------------------ reads

  objects(lessonId: string, includeDeleted = false): CanvasObject[] {
    return this.db.read(() => {
      this.store.lessonRow(lessonId);
      return this.db
        .all(
          `SELECT * FROM canvas_objects WHERE lesson_id = ? ${includeDeleted ? "" : "AND deleted = 0"} ORDER BY created_at, id`,
          lessonId,
        )
        .map(toCanvasObject);
    });
  }

  revisions(lessonId: string, objectId: string): ObjectRevision[] {
    return this.db.read(() => {
      const rows = this.db.all(
        "SELECT * FROM object_revisions WHERE lesson_id = ? AND object_id = ? ORDER BY revision",
        lessonId,
        objectId,
      );
      if (!rows.length) throw new CommandRejected("not_found", "Object not found in this lesson", 404);
      return rows.map(toRevision);
    });
  }

  /** The canvas as it was at a lesson sequence: each object's latest revision committed by then. */
  objectsAt(lessonId: string, sequence: number): CanvasObject[] {
    return this.db.read(() => {
      this.store.lessonRow(lessonId);
      const rows = this.db.all(
        `SELECT r.*, o.kind, o.created_at AS object_created_at FROM object_revisions r
           JOIN canvas_objects o ON o.id = r.object_id
          WHERE r.lesson_id = ? AND r.sequence <= ?
            AND r.revision = (SELECT MAX(revision) FROM object_revisions WHERE object_id = r.object_id AND sequence <= ?)
          ORDER BY o.created_at, o.id`,
        lessonId,
        sequence,
        sequence,
      );
      return rows
        .map((row): CanvasObject => {
          const rev = toRevision(row);
          return {
            id: rev.objectId,
            lessonId,
            kind: rev.state.kind,
            ...props(rev.state),
            revision: rev.revision,
            deleted: rev.state.deleted,
            author: rev.author,
            createdAt: s(row.object_created_at),
            updatedAt: rev.createdAt,
          };
        })
        .filter((o) => !o.deleted);
    });
  }

  // ------------------------------------------------------------ commands

  apply(lessonId: string, cmd: ObjectCommand, actor: Actor): Outcome {
    parseLessonCommand(cmd); // Internal tutor callers share the HTTP bounds and payload checks.
    const turnId = actor.author === "tutor" ? actor.turnId : null;
    // The actor is part of the payload identity: the same command ID from a different author is a different command.
    const digest = payloadHash(`lesson:${lessonId}`, { ...cmd, author: actor.author, turnId });
    return this.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      this.store.lessonRow(lessonId);
      if (turnId !== null && !this.db.get("SELECT 1 FROM turns WHERE id = ? AND lesson_id = ?", turnId, lessonId)) {
        throw new CommandRejected("not_found", "Turn not found in this lesson", 404);
      }
      const { object, event } = cmd.kind === "object.create" ? this.create(lessonId, cmd, actor) : this.edit(lessonId, cmd, actor);
      const result: ObjectCommandResult = { objectId: object.id, revision: object.revision, object };
      const receipt: Receipt = {
        commandId: cmd.commandId,
        lessonId,
        sequence: event.sequence,
        result: result as unknown as Record<string, unknown>,
      };
      this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events: [event], fresh: true };
    });
  }

  private create(lessonId: string, cmd: Extract<ObjectCommand, { kind: "object.create" }>, actor: Actor) {
    const id = cmd.objectId ?? newId("obj");
    if (this.db.get("SELECT 1 FROM canvas_objects WHERE id = ?", id)) {
      throw new CommandRejected("object_exists", "An object with this ID already exists.", 409);
    }
    const { kind, text = "", x, y, width, height } = cmd.object;
    const state: State = { kind, x, y, width, height, text, deleted: false };
    const now = utcnow();
    this.db.run(
      "INSERT INTO canvas_objects (id, lesson_id, kind, state_json, revision, deleted, author, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?)",
      id,
      lessonId,
      kind,
      JSON.stringify(props(state)),
      actor.author,
      now,
      now,
    );
    return this.commit(lessonId, id, "create", null, state, cmd, actor, now);
  }

  private edit(lessonId: string, cmd: Exclude<ObjectCommand, { kind: "object.create" }>, actor: Actor) {
    const row = this.db.get("SELECT * FROM canvas_objects WHERE id = ? AND lesson_id = ?", cmd.objectId, lessonId);
    if (!row) throw new CommandRejected("not_found", "Object not found in this lesson", 404);
    const current = toCanvasObject(row);
    if (current.revision !== cmd.expectedRevision) {
      throw new CommandRejected(
        "stale_revision",
        `This object changed since you started editing it (now revision ${current.revision}, your edit was based on ${cmd.expectedRevision}).`,
        409,
        { current },
      );
    }
    const base: State = { ...props(current), kind: current.kind, deleted: current.deleted };
    let op: RevisionOp;
    let next: State;
    switch (cmd.kind) {
      case "object.update":
      case "object.label":
        if (current.deleted) throw new CommandRejected("object_deleted", "This object was deleted.", 409, { current });
        op = "update";
        next = { ...base, ...(cmd.kind === "object.label" ? { text: cmd.text } : cmd.patch) };
        break;
      case "object.delete":
        if (current.deleted) throw new CommandRejected("object_deleted", "This object is already deleted.", 409, { current });
        op = "delete";
        next = { ...base, deleted: true };
        break;
      case "object.restore":
        if (!current.deleted) throw new CommandRejected("object_not_deleted", "This object is not deleted.", 409, { current });
        op = "restore";
        next = { ...base, deleted: false };
        break;
    }
    const now = utcnow();
    this.db.run(
      "UPDATE canvas_objects SET state_json = ?, revision = ?, deleted = ?, author = ?, updated_at = ? WHERE id = ?",
      JSON.stringify(props(next)),
      current.revision + 1,
      next.deleted ? 1 : 0,
      actor.author,
      now,
      current.id,
    );
    return this.commit(lessonId, current.id, op, current.revision, next, cmd, actor, now);
  }

  /** Append the lesson event and the immutable revision row for the object's new current state. */
  private commit(
    lessonId: string,
    objectId: string,
    op: RevisionOp,
    parentRevision: number | null,
    state: State,
    cmd: ObjectCommand,
    actor: Actor,
    now: string,
  ) {
    const object = toCanvasObject(this.db.get("SELECT * FROM canvas_objects WHERE id = ?", objectId)!);
    const turnId = actor.author === "tutor" ? actor.turnId : null;
    const meta: RevisionMeta = {
      revision: object.revision,
      parentRevision,
      author: actor.author,
      turnId,
      gestureId: cmd.gestureId ?? null,
    };
    const event = this.store.appendEvent(lessonId, EVENT_FOR[op], cmd.commandId, { object, revision: meta }, now);
    const { commandId: _c, kind: _k, gestureId: _g, ...payload } = cmd;
    this.db.run(
      `INSERT INTO object_revisions (object_id, revision, lesson_id, parent_revision, op, author, turn_id, gesture_id, command_id, sequence, payload_json, state_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      objectId,
      object.revision,
      lessonId,
      parentRevision,
      op,
      actor.author,
      turnId,
      meta.gestureId,
      cmd.commandId,
      event.sequence,
      JSON.stringify(payload),
      JSON.stringify(state),
      now,
    );
    return { object, event };
  }

  // ------------------------------------------------------------ view state

  view(lessonId: string, clientId: string): ViewState | null {
    const row = this.db.read(() => {
      this.store.lessonRow(lessonId);
      return this.db.get("SELECT * FROM view_states WHERE client_id = ? AND lesson_id = ?", clientId, lessonId);
    });
    return row ? toView(row) : null;
  }

  saveView(lessonId: string, clientId: string, req: SaveViewStateRequest): ViewState {
    return this.db.write(() => {
      this.store.lessonRow(lessonId);
      this.db.run(
        `INSERT INTO view_states (client_id, lesson_id, viewport_x, viewport_y, viewport_zoom, selected_object_id, split, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (client_id, lesson_id) DO UPDATE SET
           viewport_x = excluded.viewport_x, viewport_y = excluded.viewport_y, viewport_zoom = excluded.viewport_zoom,
           selected_object_id = excluded.selected_object_id, split = excluded.split, updated_at = excluded.updated_at`,
        clientId,
        lessonId,
        req.viewport.x,
        req.viewport.y,
        req.viewport.zoom,
        req.selectedObjectId,
        req.split,
        utcnow(),
      );
      return toView(this.db.get("SELECT * FROM view_states WHERE client_id = ? AND lesson_id = ?", clientId, lessonId)!);
    });
  }
}

function toView(row: Row): ViewState {
  return {
    clientId: s(row.client_id),
    lessonId: s(row.lesson_id),
    viewport: { x: Number(row.viewport_x), y: Number(row.viewport_y), zoom: Number(row.viewport_zoom) },
    selectedObjectId: sn(row.selected_object_id),
    split: nn(row.split),
    updatedAt: s(row.updated_at),
  };
}

// ---------------------------------------------------------------- HTTP routes (under /api/v1)

export interface RouteResult {
  status: number;
  body: unknown;
}

function checked(check: typeof objectIdCheck, value: string, what: string): string {
  const err = check(value, what);
  if (err) throw new InvalidPayload(err);
  return value;
}

/**
 * Canvas reads and view state. Returns null when the route isn't a canvas route.
 *   GET  /lessons/{id}/objects[?deleted=1]
 *   GET  /lessons/{id}/objects/{objectId}/revisions
 *   GET  /lessons/{id}/canvas?atSequence=N
 *   GET  /lessons/{id}/views/{clientId}
 *   PUT  /lessons/{id}/views/{clientId}
 */
export async function canvasRoute(
  canvas: CanvasStore,
  method: string,
  route: string,
  query: URLSearchParams,
  readBody: () => Promise<unknown>,
): Promise<RouteResult | null> {
  const m = /^\/lessons\/([^/]+)\/(objects|canvas|views)(?:\/([^/]+)(?:\/(revisions))?)?$/.exec(route);
  if (!m) return null;
  const lessonId = decodeURIComponent(m[1]!);
  const section = m[2]!;
  const sub = m[3] === undefined ? undefined : decodeURIComponent(m[3]);
  const get = method === "GET" || method === "HEAD";
  const notAllowed = { status: 405, body: { error: { code: "bad_request", message: "Method not allowed" } } };

  if (section === "objects" && sub === undefined && !m[4]) {
    if (!get) return notAllowed;
    return { status: 200, body: { objects: canvas.objects(lessonId, query.get("deleted") === "1") } };
  }
  if (section === "objects" && sub !== undefined && m[4]) {
    if (!get) return notAllowed;
    return { status: 200, body: { revisions: canvas.revisions(lessonId, checked(objectIdCheck, sub, "objectId")) } };
  }
  if (section === "canvas" && sub === undefined) {
    if (!get) return notAllowed;
    const raw = query.get("atSequence");
    const at = raw !== null && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(at) || at < 0) throw new InvalidPayload("atSequence: expected an integer ≥ 0");
    return { status: 200, body: { sequence: at, objects: canvas.objectsAt(lessonId, at) } };
  }
  if (section === "views" && sub !== undefined && !m[4]) {
    const clientId = checked(clientIdCheck, sub, "clientId");
    if (get) return { status: 200, body: { view: canvas.view(lessonId, clientId) } };
    if (method === "PUT") return { status: 200, body: { view: canvas.saveView(lessonId, clientId, parseSaveViewState(await readBody())) } };
    return notAllowed;
  }
  return null;
}
