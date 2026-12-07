import { changeChess, verifyChess } from "./chessRules.ts";
import { PackageStore } from "./packages.ts";
import { photoBox, type PlaceAssetCommand } from "@learnt/protocol";
import { registerAsset } from "./lessonAssets.ts";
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
import {
  CHESS_CAPABILITY,
  DEFAULT_VIEWPORT,
  panBy,
  codeRunPreview,
  learnerGestureKey,
  layoutObjects,
  placedBounds,
  tokenizeMath,
  objectPreview,
  selectionPreview,
  type SelectionReference,
  type SelectionAttachment,
  type KeepReplyCommand,
  isHistoryCommand,
  isObjectCommand,
  type CanvasHistory,
  type CanvasObject,
  type CodeRun,
  type EditAuthor,
  type HistoryCommand,
  type HistoryCommandResult,
  type HistoryStep,
  type LessonEvent,
  type ObjectCommand,
  type ObjectCommandResult,
  type ObjectKind,
  type ObjectProps,
  type ObjectRevision,
  type RevisionMeta,
  type RevisionOp,
  type SaveViewStateRequest,
  type UndoPreview,
  type ViewState,
} from "@learnt/protocol";
import { getCodeRun } from "./codeRuns.ts";
import { utcnow, type Row } from "./db.ts";
import { InvalidPayload, objectIdCheck, parseLessonCommand, parseSaveViewState, clientIdCheck } from "./protocol.ts";
import { canonicalJson, CommandRejected, newId, payloadHash, type Outcome, type Receipt, type Store } from "./store.ts";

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
    ...props(state),
    revision: Number(row.revision),
    deleted: Number(row.deleted) === 1,
    author: s(row.author) as EditAuthor,
    createdBy: s(row.created_by) as EditAuthor,
    createdAt: s(row.created_at),
    updatedAt: s(row.updated_at),
  };
}

export function resolveSelection(store: Store, lessonId: string, ref: SelectionReference): {
  attachment: SelectionAttachment;
  selectedObject: CanvasObject | null;
  passage?: string;
  codeRun?: CodeRun;
} {
  if (ref.kind === "code_run") {
    const codeRun = getCodeRun(store, lessonId, ref.runId);
    if (codeRun.status === "running") {
      throw new CommandRejected("run_in_progress", "Wait for this run to finish before discussing it.", 409);
    }
    return { attachment: { ...ref, preview: codeRunPreview(codeRun) }, selectedObject: null, codeRun };
  }
  if (ref.kind === "passage") {
    const { text } = store.tutorReply(lessonId, ref.messageId);
    const passage = text.slice(ref.start, ref.end);
    if (ref.end > text.length || !passage.trim()) {
      throw new CommandRejected("bad_request", "Select a non-empty passage in the reply.", 400);
    }
    return { attachment: { ...ref, preview: selectionPreview(passage) }, selectedObject: null, passage };
  }
  const row = store.db.get(
    `SELECT r.*, o.created_at AS object_created_at, o.created_by
       FROM object_revisions r JOIN canvas_objects o ON o.id = r.object_id
      WHERE r.lesson_id = ? AND r.object_id = ? AND r.revision = ?`,
    lessonId, ref.objectId, ref.revision,
  );
  if (!row) throw new CommandRejected("not_found", "Object revision not found in this lesson", 404);
  const rev = toRevision(row);
  if (rev.state.deleted) throw new CommandRejected("object_deleted", "That revision is a deleted object.", 409);
  const selectedObject: CanvasObject = {
    ...rev.state, id: ref.objectId, lessonId, revision: rev.revision, author: rev.author,
    createdBy: s(row.created_by) as EditAuthor, createdAt: s(row.object_created_at), updatedAt: rev.createdAt,
  };
  if (ref.intent === "transcribe" && selectedObject.kind !== "image") {
    throw new InvalidPayload("Select a photo to transcribe.");
  }
  return { selectedObject, attachment: { ...ref, preview: objectPreview(selectedObject) } };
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
    ...(row.history_action ? { historyAction: s(row.history_action) as "undo" | "redo", targetGestureId: s(row.target_gesture_id) } : {}),
    commandId: sn(row.command_id),
    sequence: Number(row.sequence),
    payload: JSON.parse(s(row.payload_json)),
    state: JSON.parse(s(row.state_json)),
    createdAt: s(row.created_at),
  };
}

const EXPLORATION_BASELINE = "exploration_baseline";

const EVENT_FOR: Record<RevisionOp, LessonEvent["type"]> = {
  create: "object.created",
  update: "object.updated",
  delete: "object.deleted",
  restore: "object.restored",
};

/** The stored props. Optional props are kept only when set (a null reference clears it). */
function props(o: ObjectProps): ObjectProps {
  const out: ObjectProps = { x: o.x, y: o.y, width: o.width, height: o.height, text: o.text };
  if (o.points) out.points = o.points.map((p) => ({ x: p.x, y: p.y }));
  if (o.anchorId) out.anchorId = o.anchorId;
  if (o.fromId) out.fromId = o.fromId;
  if (o.toId) out.toId = o.toId;
  if (o.sourceMessageId) out.sourceMessageId = o.sourceMessageId;
  if (o.assetHash) out.assetHash = o.assetHash;
  if (o.transcription) out.transcription = o.transcription;
  if (o.chess) out.chess = o.chess;
  return out;
}

const sameState = (a: State, b: State) => canonicalJson({ ...props(a), kind: a.kind, deleted: a.deleted }) === canonicalJson({ ...props(b), kind: b.kind, deleted: b.deleted });

const stateOf = (o: CanvasObject): State => ({ ...props(o), kind: o.kind, deleted: o.deleted });

type EditableField = keyof ObjectProps | "deleted";

function changedFields(before: State, after: State): EditableField[] {
  const fields = Object.keys({ ...before, ...after }) as (keyof State)[];
  return fields.filter((field): field is EditableField =>
    field !== "kind" && !sameValue(before[field], after[field]));
}

function sameValue(a: unknown, b: unknown): boolean {
  return a === undefined || b === undefined ? a === b : canonicalJson(a) === canonicalJson(b);
}

type CanvasEdit = ObjectCommand & { requestWiderCanvas?: boolean };

/** How one revision is filed in history. */
interface RevisionInfo {
  commandId: string;
  gestureId: string | null;
  gestureKey: string;
  payload: Record<string, unknown>;
  requestWiderCanvas?: boolean;
  history?: { action: "undo" | "redo"; target: string };
}

const KIND_NOUN: Record<ObjectKind, string> = { text: "note", rect: "box", ellipse: "circle", arrow: "arrow", pen: "stroke", ring: "ring", mark: "mark", image: "photo", chess: "chessboard" };
const noun = (st: State) => (st.kind === "text" && st.anchorId ? "label" : KIND_NOUN[st.kind]);

export class CanvasStore {
  constructor(readonly store: Store, private readonly packages = new PackageStore(store.db)) {}

  private get db() {
    return this.store.db;
  }

  // ------------------------------------------------------------ reads

  objects(lessonId: string, includeDeleted = false): CanvasObject[] {
    this.store.lessonRow(lessonId);
    return this.db
      .all(
        `SELECT * FROM canvas_objects WHERE lesson_id = ? ${includeDeleted ? "" : "AND deleted = 0"} ORDER BY created_at, id`,
        lessonId,
      )
      .map(toCanvasObject);
  }

  classroomObjects(lessonId: string, includeDeleted = false): CanvasObject[] {
    const session = this.db.get("SELECT object_id FROM coaching_sessions WHERE lesson_id = ?", lessonId);
    return this.objects(lessonId, includeDeleted).filter((object) => object.id !== session?.object_id);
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
    return this.db.read(() => this.objectsAtIn(lessonId, sequence));
  }

  /** Rebuild the committed scene at the selected revision without changing lesson ownership. */
  classroomObjectsAtRevision(lessonId: string, object: CanvasObject): CanvasObject[] {
    const revision = this.db.get("SELECT sequence FROM object_revisions WHERE lesson_id = ? AND object_id = ? AND revision = ?",
      lessonId, object.id, object.revision);
    if (!revision) return [];
    const session = this.db.get("SELECT object_id FROM coaching_sessions WHERE lesson_id = ?", lessonId);
    return this.objectsAt(lessonId, Number(revision.sequence)).filter((item) => item.id !== session?.object_id);
  }

  objectsAtIn(lessonId: string, sequence: number): CanvasObject[] {
    this.store.lessonRow(lessonId);
    const rows = this.db.all(
      `SELECT r.*, o.kind, o.created_by, o.created_at AS object_created_at FROM object_revisions r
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
          createdBy: s(row.created_by) as EditAuthor,
          createdAt: s(row.object_created_at),
          updatedAt: rev.createdAt,
        };
      })
      .filter((o) => !o.deleted);
  }

  /** Fork the retained object revisions through the anchor into an independent canvas. */
  forkIn(parentId: string, cutoff: number, lessonId: string, sequence: number): Map<string, string> {
    const rows = this.db.all(
      `SELECT r.*, o.created_by, o.created_at AS object_created_at FROM object_revisions r
       JOIN canvas_objects o ON o.id = r.object_id
       WHERE r.lesson_id = ? AND r.sequence <= ? ORDER BY o.created_at, r.object_id, r.revision`, parentId, cutoff,
    );
    const latest = new Map(rows.map((row) => [s(row.object_id), row]));
    const ids = new Map([...latest.keys()].map((id) => [id, newId("obj")]));
    const stateFor = (row: Row): State => {
      const state = toRevision(row).state;
      for (const field of ["anchorId", "fromId", "toId"] as const) {
        const id = state[field];
        if (id) state[field] = ids.get(id);
      }
      return state;
    };
    const visible = new Map<string, string>();
    for (const [originalId, row] of latest) {
      const id = ids.get(originalId)!;
      const state = stateFor(row);
      if (!state.deleted) visible.set(originalId, id);
      this.db.run(
        `INSERT INTO canvas_objects (id, lesson_id, kind, state_json, revision, deleted, author, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, lessonId, state.kind, JSON.stringify(props(state)), row.revision!, state.deleted ? 1 : 0,
        row.author!, row.created_by!, row.object_created_at!, row.created_at!,
      );
    }
    for (const row of rows) {
      this.db.run(
        `INSERT INTO object_revisions (object_id, revision, lesson_id, parent_revision, op, author, turn_id,
         gesture_key, sequence, payload_json, state_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
        ids.get(s(row.object_id))!, row.revision!, lessonId, row.parent_revision ?? null, row.op!, row.author!,
        row.turn_id ?? null, EXPLORATION_BASELINE, sequence, JSON.stringify(stateFor(row)), row.created_at!,
      );
    }
    return visible;
  }

  // ------------------------------------------------------------ commands

  apply(lessonId: string, cmd: ObjectCommand | KeepReplyCommand | PlaceAssetCommand, actor: Actor): Outcome {
    if (cmd.kind === "canvas.keep_reply" || cmd.kind === "asset.place") parseLessonCommand(cmd);
    const turnId = actor.author === "tutor" ? actor.turnId : null;
    // The actor is part of the payload identity: the same command ID from a different author is a different command.
    const digest = payloadHash(`lesson:${lessonId}`, { ...cmd, author: actor.author, turnId });
    return this.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      const lesson = this.store.lessonRow(lessonId);
      if (turnId !== null) {
        const turn = this.db.get("SELECT status FROM turns WHERE id = ? AND lesson_id = ?", turnId, lessonId);
        if (!turn) throw new CommandRejected("not_found", "Turn not found in this lesson", 404);
        if (turn.status !== "streaming") throw new CommandRejected("turn_ended", "This turn can no longer edit the canvas.", 409);
      }
      const { object, event } = cmd.kind === "canvas.keep_reply"
        ? this.keepReply(lessonId, cmd)
        : cmd.kind === "asset.place"
          ? this.placeAsset(lessonId, cmd, actor)
          : this.applyObject(lessonId, cmd, actor);
      const result: ObjectCommandResult = { objectId: object.id, revision: object.revision, object };
      const receipt: Receipt = {
        commandId: cmd.commandId,
        lessonId,
        sequence: event?.sequence ?? Number(lesson.last_sequence),
        result: result as unknown as Record<string, unknown>,
      };
      this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events: event ? [event] : [], fresh: true };
    });
  }

  /** Shared write path. The caller owns the transaction and its receipt. */
  applyObject(lessonId: string, payload: unknown, actor: Actor, coachingDraft = false) {
    let requestWiderCanvas = false;
    if (actor.author === "tutor" && payload && typeof payload === "object" && "requestWiderCanvas" in payload) {
      const { requestWiderCanvas: request, ...edit } = payload;
      if (typeof request !== "boolean") throw new InvalidPayload("requestWiderCanvas: expected a boolean");
      requestWiderCanvas = request;
      payload = edit;
    }
    const cmd = parseLessonCommand(payload);
    if (!isObjectCommand(cmd)) throw new InvalidPayload("Expected an object command");
    if (!coachingDraft && cmd.kind !== "object.create"
      && this.db.get("SELECT 1 FROM coaching_sessions WHERE lesson_id = ? AND object_id = ?", lessonId, cmd.objectId)) {
      throw new CommandRejected("forbidden", "Edit this draft in Independent work.", 403);
    }
    return cmd.kind === "object.create"
      ? this.create(lessonId, { ...cmd, requestWiderCanvas }, actor)
      : this.edit(lessonId, { ...cmd, requestWiderCanvas }, actor);
  }

  private keepReply(lessonId: string, cmd: KeepReplyCommand) {
    const reply = this.store.tutorReply(lessonId, cmd.messageId);
    if (cmd.reuseExisting) {
      const kept = this.db.get(
        `SELECT * FROM canvas_objects
          WHERE lesson_id = ? AND deleted = 0 AND kind = 'text' AND created_by = 'learner'
            AND json_extract(state_json, '$.sourceMessageId') = ?
          ORDER BY created_at DESC, id DESC LIMIT 1`,
        lessonId, reply.id,
      );
      if (kept) return { object: toCanvasObject(kept), event: null };
    }
    return this.create(lessonId, {
      kind: "object.create", commandId: cmd.commandId,
      object: { kind: "text", x: cmd.x, y: cmd.y, width: 320, height: 200, text: reply.text },
    }, LEARNER, reply.id);
  }

  /** Tool callers may only pass the current learner message after verifying its attachment. */
  placeAsset(lessonId: string, cmd: PlaceAssetCommand, actor: Actor, messageId?: string) {
    const asset = this.db.get(`SELECT a.width, a.height, la.page, la.name, la.source FROM lesson_assets la JOIN assets a ON a.hash = la.asset_hash
      WHERE la.lesson_id = ? AND la.asset_hash = ? AND (? IS NULL OR la.page = ?)
      ORDER BY la.removed_at IS NOT NULL, la.page LIMIT 1`, lessonId, cmd.hash, cmd.page ?? null, cmd.page ?? null);
    if (!asset || (actor.author === "tutor" && !messageId)) throw new InvalidPayload("Choose a photo shared in this lesson.");
    return this.create(lessonId, {
      commandId: cmd.commandId, kind: "object.create",
      importSource: {
        name: String(asset.name), source: asset.source as import("@learnt/protocol").AttachmentSource["source"],
        ...(Number(asset.page) > 0 ? { page: Number(asset.page) } : {}),
      },
      object: { kind: "image", assetHash: cmd.hash, ...photoBox({ width: Number(asset.width), height: Number(asset.height) }, cmd) },
    }, actor, messageId, !!messageId);
  }

  private create(lessonId: string, cmd: Extract<CanvasEdit, { kind: "object.create" }>, actor: Actor, sourceMessageId?: string, sharedPhoto = false) {
    const id = cmd.objectId ?? newId("obj");
    if (this.db.get("SELECT 1 FROM canvas_objects WHERE id = ?", id)) {
      throw new CommandRejected("object_exists", "An object with this ID already exists.", 409);
    }
    const { kind, text = "", ...rest } = cmd.object;
    const state: State = { ...props({ ...rest, text, sourceMessageId }), kind, deleted: false };
    if (kind === "chess") {
      if (actor.author !== "learner" || !cmd.chessSource) throw new InvalidPayload("A learner must supply the starting chess position.");
      this.packages.resolveCapability(CHESS_CAPABILITY);
      state.chess = verifyChess(cmd.chessSource);
    } else if (cmd.chessSource) throw new InvalidPayload("Only a chessboard can use a chess position.");
    if (actor.author === "tutor" && kind === "mark") this.checkGradedGeometry(lessonId, kind, id);
    if (kind === "image" && actor.author === "tutor" && !sharedPhoto) throw new InvalidPayload("The learner imports photos.");
    if (state.transcription && actor.author !== "tutor") throw new InvalidPayload("The tutor creates transcriptions.");
    this.checkShape(lessonId, id, state);
    const now = utcnow();
    if (state.assetHash) registerAsset(this.db, lessonId, {
      ...(cmd.importSource ?? { name: "Photo", source: "unknown" }), hash: state.assetHash,
    }, now);
    this.db.run(
      "INSERT INTO canvas_objects (id, lesson_id, kind, state_json, revision, deleted, author, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?)",
      id,
      lessonId,
      kind,
      JSON.stringify(props(state)),
      actor.author,
      actor.author,
      now,
      now,
    );
    return this.commit(lessonId, id, "create", null, state, this.infoFor(cmd, actor), actor, now);
  }

  private edit(lessonId: string, cmd: Exclude<CanvasEdit, { kind: "object.create" }>, actor: Actor) {
    const current = this.atCurrentRevision(lessonId, cmd.objectId, cmd.expectedRevision);
    const base = stateOf(current);
    let op: RevisionOp;
    let next: State;
    switch (cmd.kind) {
      case "object.update":
      case "object.label":
        if (current.deleted) throw new CommandRejected("object_deleted", "This object was deleted.", 409, { current });
        op = "update";
        next = { ...base, ...(cmd.kind === "object.label" ? { text: cmd.text } : cmd.patch) };
        if (cmd.kind === "object.update" && (cmd.patch.chessMove !== undefined || cmd.patch.chessNavigate)) {
          if (actor.author !== "learner" || !base.chess) throw new InvalidPayload("Only the learner can play on a chessboard.");
          if (cmd.patch.chessMove !== undefined && cmd.patch.chessNavigate) throw new InvalidPayload("Choose one chess action.");
          this.packages.resolveCapability(CHESS_CAPABILITY);
          next.chess = changeChess(base.chess, cmd.patch.chessNavigate ?? cmd.patch.chessMove ?? null);
        }
        if (base.transcription) {
          if (next.anchorId !== base.anchorId) throw new InvalidPayload("A transcription stays linked to its source photo.");
          if (actor.author === "tutor" && next.text !== base.text) {
            throw new InvalidPayload("Only the learner can edit the transcription.");
          }
          if (actor.author === "learner" && (cmd.kind === "object.label" || cmd.patch.text !== undefined)) {
            const { uncertainty: _uncertainty, ...confirmed } = base.transcription;
            next.transcription = confirmed;
          }
        }
        next = { ...props(next), kind: base.kind, deleted: false };
        this.checkShape(lessonId, current.id, next);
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
    if (actor.author === "tutor" && (base.deleted !== next.deleted || base.x !== next.x || base.y !== next.y
      || base.width !== next.width || base.height !== next.height)) {
      this.checkGradedGeometry(lessonId, current.kind, current.id);
    }
    return this.put(lessonId, current, op, next, this.infoFor(cmd, actor), actor);
  }

  private checkGradedGeometry(lessonId: string, kind: ObjectKind, id: string): void {
    if (kind !== "ring" && kind !== "mark") return;
    // Every mark participates in every GPS submission. Only rings named by a
    // submittable question version affect that question's grading.
    const graded = this.db.get(
      `SELECT 1 FROM questions q WHERE q.lesson_id = ?
       AND q.version = (SELECT MAX(version) FROM questions WHERE id = q.id)
       AND (? = 'mark' OR EXISTS (SELECT 1 FROM json_each(q.criteria_json, '$.ringIds') WHERE value = ?))
       LIMIT 1`, lessonId, kind, id,
    );
    if (graded) throw new CommandRejected("forbidden", "Only the learner can change this question's graded geometry.", 403);
  }

  atCurrentRevision(lessonId: string, objectId: string, expectedRevision: number): CanvasObject {
    const current = this.current(lessonId, objectId);
    if (current.revision !== expectedRevision) {
      throw new CommandRejected(
        "stale_revision",
        `This object changed since you started editing it (now revision ${current.revision}, your edit was based on ${expectedRevision}).`,
        409,
        { current },
      );
    }
    return current;
  }

  current(lessonId: string, objectId: string): CanvasObject {
    const row = this.db.get("SELECT * FROM canvas_objects WHERE id = ? AND lesson_id = ?", objectId, lessonId);
    if (!row) throw new CommandRejected("not_found", "Object not found in this lesson", 404);
    return toCanvasObject(row);
  }

  private infoFor(cmd: CanvasEdit, actor: Actor): RevisionInfo {
    const { commandId: _c, kind: _k, gestureId: _g, requestWiderCanvas, ...payload } = cmd;
    // One history step: the client's gesture, else the tutor's turn, else this command.
    const gestureKey = actor.author === "tutor" ? `turn:${actor.turnId}` : learnerGestureKey(cmd);
    return { commandId: cmd.commandId, gestureId: cmd.gestureId ?? null, gestureKey, payload, requestWiderCanvas };
  }

  /**
   * Which props each kind may use, and that references point at usable
   * objects in this lesson: a label anchors to a non-label, an arrow end to a
   * non-arrow, and nothing refers to itself.
   */
  private checkShape(lessonId: string, id: string, st: State): void {
    const bad = (msg: string) => {
      throw new InvalidPayload(msg);
    };
    if (st.kind === "image") {
      if (!st.assetHash) throw new InvalidPayload("An image needs an asset hash.");
      if (!this.db.get("SELECT 1 FROM assets WHERE hash = ?", st.assetHash)) {
        throw new CommandRejected("not_found", "Import the photo before placing it on the canvas.", 404);
      }
    } else if (st.assetHash) bad("Only an image can reference an asset.");
    if (st.transcription) {
      if (st.kind !== "text" || !st.anchorId) bad("A transcription must be text attached to a photo.");
      const photo = resolveSelection(this.store, lessonId, {
        kind: "object", objectId: st.anchorId!, revision: st.transcription.photoRevision,
      }).selectedObject;
      if (photo?.kind !== "image") bad("A transcription must reference a photo revision.");
      if (st.transcription.format === "text") {
        if (!st.text.trim()) bad("Enter non-empty text for this line.");
      } else {
        const tokens = tokenizeMath(st.text);
        if (tokens.length !== 1 || tokens[0]?.kind !== "math" || !tokens[0].display || !tokens[0].latex.trim()) {
          bad("Enter one non-empty LaTeX expression for this line.");
        }
      }
    }
    const path = st.kind === "arrow" || st.kind === "pen";
    if (path && !st.points) bad(`object.points: required for ${st.kind}`);
    if (!path && st.points) bad(`object.points: only arrows and pen strokes have points`);
    if (st.kind === "arrow" && st.points!.length !== 2) bad("object.points: an arrow has exactly 2 points");
    // A ring's box is its circle's bounding square; moving it moves the center, the radius stays.
    if (st.kind === "ring" && Math.abs(st.width - st.height) > 1e-9) bad("object.width/height: a ring's box is a square (width = height = 2 × radius)");
    if (st.anchorId && st.kind !== "text") bad("object.anchorId: only text can be attached as a label");
    if ((st.fromId || st.toId) && st.kind !== "arrow") bad("object.fromId/toId: only arrows attach their ends");
    const target = (ref: string, what: string) => {
      if (ref === id) bad(`${what}: an object can't refer to itself`);
      const row = this.db.get("SELECT kind, state_json FROM canvas_objects WHERE id = ? AND lesson_id = ? AND deleted = 0", ref, lessonId);
      if (!row) throw new CommandRejected("not_found", `${what}: object ${ref} not found in this lesson`, 404);
      return { kind: s(row.kind) as ObjectKind, state: JSON.parse(s(row.state_json)) as ObjectProps };
    };
    if (st.anchorId && !st.transcription) {
      const t = target(st.anchorId, "object.anchorId");
      if (t.state.anchorId) bad("object.anchorId: a label can't be attached to another label");
      // Nothing may hang off a label: labels that point at this object would become a chain.
      const children = this.db.all("SELECT state_json FROM canvas_objects WHERE lesson_id = ? AND deleted = 0 AND id != ?", lessonId, id);
      if (children.some((r) => (JSON.parse(s(r.state_json)) as ObjectProps).anchorId === id)) {
        bad("object.anchorId: this object has labels of its own");
      }
    }
    for (const [ref, what] of [[st.fromId, "object.fromId"], [st.toId, "object.toId"]] as const) {
      if (ref && target(ref, what).kind === "arrow") bad(`${what}: an arrow can't attach to another arrow`);
    }
  }

  /** Write the object's next state as a new revision (update, delete or restore). */
  private put(lessonId: string, current: CanvasObject, op: RevisionOp, next: State, info: RevisionInfo, actor: Actor) {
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
    return this.commit(lessonId, current.id, op, current.revision, next, info, actor, now);
  }

  /** Append the lesson event and the immutable revision row for the object's new current state. */
  private commit(
    lessonId: string,
    objectId: string,
    op: RevisionOp,
    parentRevision: number | null,
    state: State,
    info: RevisionInfo,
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
      gestureId: info.gestureId,
      ...(info.history ? { historyAction: info.history.action, targetGestureId: info.history.target } : {}),
    };
    const event = this.store.appendEvent(lessonId, EVENT_FOR[op], info.commandId, {
      object, revision: meta,
      ...(info.requestWiderCanvas && !object.deleted && { requestWiderCanvas: true }),
    }, now);
    this.db.run(
      `INSERT INTO object_revisions (object_id, revision, lesson_id, parent_revision, op, author, turn_id, gesture_id, gesture_key,
         history_action, target_gesture_id, command_id, sequence, payload_json, state_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      objectId,
      object.revision,
      lessonId,
      parentRevision,
      op,
      actor.author,
      turnId,
      info.gestureId,
      info.gestureKey,
      info.history?.action ?? null,
      info.history?.target ?? null,
      info.commandId,
      event.sequence,
      JSON.stringify(info.payload),
      JSON.stringify({ ...props(state), kind: state.kind, deleted: state.deleted }),
      now,
    );
    return { object, event };
  }

  // ------------------------------------------------------------ undo / redo

  /**
   * The learner's undo and redo stacks, replayed from history: each learner
   * edit gesture is pushed (clearing redo), an undo moves its target to the
   * redo stack and a redo moves it back. Tutor edits are not on the stack.
   */
  private stacks(lessonId: string): { done: string[]; undone: string[] } {
    const rows = this.db.all(
      `SELECT gesture_key, history_action, target_gesture_id, MAX(sequence) AS last FROM object_revisions
        WHERE lesson_id = ? AND author = 'learner' AND gesture_key <> ?
          AND object_id NOT IN (SELECT object_id FROM coaching_sessions WHERE lesson_id = object_revisions.lesson_id)
        GROUP BY gesture_key ORDER BY last`,
      lessonId, EXPLORATION_BASELINE,
    );
    const done: string[] = [];
    let undone: string[] = [];
    const drop = (list: string[], key: string) => {
      const i = list.lastIndexOf(key);
      if (i >= 0) list.splice(i, 1);
    };
    for (const r of rows) {
      const key = s(r.gesture_key);
      const target = sn(r.target_gesture_id);
      if (r.history_action === "undo" && target) {
        if (target.startsWith("turn:")) continue; // A selected tutor undo has no learner redo entry.
        drop(done, target);
        undone.push(target);
      } else if (r.history_action === "redo" && target) {
        drop(undone, target);
        done.push(target);
      } else {
        drop(done, key);
        done.push(key);
        undone = [];
      }
    }
    return { done, undone };
  }

  /**
   * Undo or Redo one learner gesture by writing new revisions: each object the
   * gesture touched goes back to its state before the gesture (undo; an object
   * the gesture created is deleted) or forward to its state after it (redo).
   * If something else changed one of those objects since, nothing is written
   * (409 `history_conflict`).
   */
  applyHistory(lessonId: string, cmd: HistoryCommand, actor: Actor): Outcome {
    if (!isHistoryCommand(parseLessonCommand(cmd))) {
      throw new InvalidPayload("body.kind: expected a history command");
    }
    const digest = payloadHash(`lesson:${lessonId}`, { ...cmd, author: actor.author });
    return this.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      this.store.lessonRow(lessonId);
      if (actor.author !== "learner") throw new CommandRejected("forbidden", "Only the learner can undo canvas edits.", 403);
      if (cmd.kind === "canvas.undo_tutor") {
        const preview = this.planTutorUndo(lessonId, cmd.gestureId);
        if (preview.previewToken !== cmd.previewToken) {
          throw new CommandRejected("history_moved", "The affected objects changed. Review the undo again.", 409);
        }
        return this.writeHistory(lessonId, cmd, digest, "undo", cmd.gestureId, actor,
          preview.changes.map(({ current, proposed }) => ({ current, next: stateOf(proposed) })));
      }
      const { done, undone } = this.stacks(lessonId);
      if (cmd.kind === "canvas.confirm_undo") {
        const preview = done.at(-1) === cmd.gestureId ? this.planUndo(lessonId, cmd.gestureId, "learner") : null;
        if (!preview || preview.previewToken !== cmd.previewToken) {
          throw new CommandRejected("history_moved", "The canvas changed. Press Undo to review the latest step.", 409);
        }
        return this.writeHistory(lessonId, cmd, digest, "undo", cmd.gestureId, actor,
          preview.changes.map(({ current, proposed }) => ({ current, next: stateOf(proposed) })));
      }
      const action = cmd.kind === "canvas.undo" ? "undo" : "redo";
      const target = (action === "undo" ? done : undone).at(-1);
      if (!target) throw new CommandRejected(`nothing_to_${action}`, `There is nothing to ${action}.`, 409);
      if (cmd.expectedGestureId !== undefined && cmd.expectedGestureId !== target) {
        throw new CommandRejected("history_moved", `The canvas history changed; ${action} again to apply it to the latest step.`, 409);
      }
      if (action === "redo") {
        const reviewed = this.redoReviewedUndo(lessonId, target);
        if (reviewed) return this.writeHistory(lessonId, cmd, digest, action, target, actor, reviewed);
      }

      const revs = this.db.all(
        `SELECT * FROM object_revisions WHERE lesson_id = ? AND gesture_key = ? AND history_action IS NULL ORDER BY sequence, object_id, revision`,
        lessonId,
        target,
      );
      const touched = new Map<string, { first: Row; last: Row }>();
      for (const r of revs) {
        const id = s(r.object_id);
        const t = touched.get(id);
        if (!t) touched.set(id, { first: r, last: r });
        else t.last = r;
      }
      const changes: { current: CanvasObject; next: State }[] = [];
      for (const [objectId, { first, last }] of touched) {
        const after = JSON.parse(s(last.state_json)) as State;
        const prior =
          s(first.op) === "create"
            ? null
            : (JSON.parse(
                s(this.db.get("SELECT state_json FROM object_revisions WHERE object_id = ? AND revision = ?", objectId, Number(first.revision) - 1)!.state_json),
              ) as State);
        const before: State = prior ?? { ...after, deleted: true };
        const [expected, next] = action === "undo" ? [after, before] : [before, after];
        const current = this.current(lessonId, objectId);
        // Other learner gestures can have been cleanly undone since this step.
        // A tutor revision, or an unrelated edit inside the gesture, cannot be unwound with it.
        const competing = this.db.get(
          `SELECT 1 FROM object_revisions WHERE object_id = ? AND revision >= ?
             AND (author = 'tutor' OR (revision <= ? AND gesture_key != ?)) LIMIT 1`,
          objectId, first.revision!, last.revision!, target,
        );
        if (competing || !sameState(stateOf(current), expected)) {
          const undoPreview = action === "undo" ? this.planUndo(lessonId, target, "learner") : null;
          throw new CommandRejected(
            "history_conflict",
            `Can't ${action} that step: this ${noun(stateOf(current))} was changed after it.`,
            409,
            { current, ...(undoPreview && { undoPreview }) },
          );
        }
        changes.push({ current, next });
      }
      return this.writeHistory(lessonId, cmd, digest, action, target, actor, changes);
    });
  }

  /** Redo a confirmed undo by restoring the values it displaced. */
  private redoReviewedUndo(lessonId: string, target: string): { current: CanvasObject; next: State }[] | null {
    const undo = this.db.get(
      `SELECT r.command_id, c.kind FROM object_revisions r JOIN command_receipts c ON c.command_id = r.command_id
       WHERE r.lesson_id = ? AND r.history_action = 'undo' AND r.target_gesture_id = ? ORDER BY r.sequence DESC LIMIT 1`,
      lessonId, target,
    );
    if (undo?.kind !== "canvas.confirm_undo") return null;
    const rows = this.db.all(
      `SELECT r.object_id, r.revision, r.state_json, prior.state_json AS prior_state
       FROM object_revisions r JOIN object_revisions prior ON prior.object_id = r.object_id AND prior.revision = r.parent_revision
       WHERE r.lesson_id = ? AND r.command_id = ? ORDER BY r.sequence`,
      lessonId, undo.command_id!,
    );
    return rows.map((row) => {
      const current = this.current(lessonId, s(row.object_id));
      const expected = JSON.parse(s(row.state_json)) as State;
      const competing = this.db.get(
        "SELECT 1 FROM object_revisions WHERE object_id = ? AND revision > ? AND author = 'tutor' LIMIT 1",
        current.id, row.revision!,
      );
      if (competing || !sameState(stateOf(current), expected)) {
        throw new CommandRejected("history_conflict", `Can't redo that step: this ${noun(stateOf(current))} was changed after it.`, 409, { current });
      }
      return { current, next: JSON.parse(s(row.prior_state)) as State };
    });
  }

  private writeHistory(
    lessonId: string, cmd: HistoryCommand, digest: string, action: "undo" | "redo", target: string,
    actor: Actor, changes: { current: CanvasObject; next: State }[],
  ): Outcome {
    const info: RevisionInfo = {
      commandId: cmd.commandId,
      gestureId: null,
      gestureKey: `cmd:${cmd.commandId}`,
      payload: { action, gestureId: target },
      history: { action, target },
    };
    const committed = changes.map(({ current, next }) => {
      const op = !current.deleted && next.deleted ? "delete" : current.deleted && !next.deleted ? "restore" : "update";
      return this.put(lessonId, current, op, next, info, actor);
    });
    const events = committed.map(({ event }) => event);
    const result: HistoryCommandResult = { action, gestureId: target, objects: committed.map(({ object }) => object) };
    const receipt: Receipt = {
      commandId: cmd.commandId,
      lessonId,
      sequence: events.at(-1)!.sequence,
      result: result as unknown as Record<string, unknown>,
    };
    this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
    return { receipt, events, fresh: true };
  }

  previewTutorUndo(lessonId: string, gestureId: string): UndoPreview {
    return this.db.read(() => this.planTutorUndo(lessonId, gestureId));
  }

  private planTutorUndo(lessonId: string, gestureId: string): UndoPreview {
    this.store.lessonRow(lessonId);
    if (!gestureId.startsWith("turn:") || !this.db.get(
      "SELECT 1 FROM object_revisions WHERE lesson_id = ? AND gesture_key = ? AND author = 'tutor' AND history_action IS NULL",
      lessonId, gestureId,
    )) {
      throw new CommandRejected("not_found", "Select a tutor edit in this lesson.", 404);
    }
    if (this.db.get("SELECT 1 FROM turns WHERE lesson_id = ? AND id = ? AND status = 'streaming'", lessonId, gestureId.slice(5))) {
      throw new CommandRejected("history_moved", "Wait for the tutor to finish, then review the edit again.", 409);
    }
    if (this.db.get(
      "SELECT 1 FROM object_revisions WHERE lesson_id = ? AND history_action = 'undo' AND target_gesture_id = ?",
      lessonId, gestureId,
    )) {
      throw new CommandRejected("history_moved", "This tutor edit was already undone.", 409);
    }
    const preview = this.planUndo(lessonId, gestureId, "tutor");
    if (!preview) throw new CommandRejected("history_moved", "This tutor edit has no changes to undo.", 409);
    return preview;
  }

  private planUndo(lessonId: string, gestureId: string, author: EditAuthor): UndoPreview | null {
    const touched = this.db.all(
      `SELECT object_id, MIN(revision) AS first FROM object_revisions
       WHERE lesson_id = ? AND gesture_key = ? AND author = ? AND history_action IS NULL
       GROUP BY object_id ORDER BY object_id`,
      lessonId, gestureId, author,
    );
    const changes: UndoPreview["changes"] = [];
    const revisions = touched.map(({ object_id, first }) => {
      const current = this.current(lessonId, s(object_id));
      const rows = this.db.all(
        "SELECT gesture_key, state_json, revision FROM object_revisions WHERE object_id = ? AND revision >= ? ORDER BY revision",
        current.id, Number(first) - 1,
      );
      const firstRow = rows[0]!;
      const created = Number(firstRow.revision) === Number(first);
      const reversal = new Map<EditableField, { before: State[EditableField]; after: State[EditableField] }>();
      const overlapping = new Set<EditableField>();
      const laterEdits = new Set<EditableField>();
      let before = JSON.parse(s(firstRow.state_json)) as State;
      for (const row of rows.slice(1)) {
        const after = JSON.parse(s(row.state_json)) as State;
        for (const field of changedFields(before, after)) {
          if (row.gesture_key === gestureId) {
            // An intervening edit is the baseline for the next change in this step to the same field.
            const previous = reversal.get(field);
            reversal.set(field, {
              before: !previous || overlapping.has(field) ? before[field] : previous.before,
              after: after[field],
            });
            overlapping.delete(field);
          } else {
            overlapping.add(field);
            laterEdits.add(field);
          }
        }
        before = after;
      }
      const entries = [...reversal]
        .filter(([, { before, after }]) => !sameValue(before, after))
        .map(([field, { before }]) => [field, before] as const);
      const proposed = created ? { ...current, deleted: true } : { ...current, ...Object.fromEntries(entries) };
      if (!sameState(stateOf(current), stateOf(proposed))) {
        // Undoing a creation or restore hides later edits to the entire object.
        const overlaps = !current.deleted && proposed.deleted ? [...laterEdits] : entries
          .filter(([field, before]) => overlapping.has(field) && !sameValue(current[field], before))
          .map(([field]) => field);
        changes.push({ current, proposed, overlaps });
      }
      return [current.id, current.revision];
    });
    if (!changes.length) return null;
    const attachments = this.undoAttachments(lessonId, changes);
    revisions.push(...attachments.map(({ objectId, revision }) => [objectId, revision]));
    const affectedAttachments = attachments.map(({ revision: _revision, ...attachment }) => attachment);
    return { gestureId, changes, affectedAttachments, previewToken: payloadHash(`${author}-undo:${lessonId}`, { gestureId, revisions }) };
  }

  private undoAttachments(lessonId: string, changes: UndoPreview["changes"]):
    (UndoPreview["affectedAttachments"][number] & { revision: number })[] {
    const movesAttachments = changes.some(({ current, proposed }) =>
      (["x", "y", "width", "height", "deleted", "anchorId"] as const).some((field) => current[field] !== proposed[field]));
    if (!movesAttachments) return [];
    const live = this.classroomObjects(lessonId);
    const proposed = new Map(changes.map(({ proposed }) => [proposed.id, proposed]));
    const before = new Map(layoutObjects(live).map((object) => [object.id, object]));
    const after = new Map(layoutObjects([
      ...live.filter((object) => !proposed.has(object.id)),
      ...changes.map((change) => change.proposed).filter((object) => !object.deleted),
    ]).map((object) => [object.id, object]));
    const attachments: (UndoPreview["affectedAttachments"][number] & { revision: number })[] = [];
    for (const { id, text, revision, anchorId, fromId, toId } of live) {
      if (proposed.has(id) || (!anchorId && !fromId && !toId)) continue;
      const a = before.get(id);
      const b = after.get(id);
      if (anchorId) {
        if (a && !b) attachments.push({ objectId: id, text, revision, effect: "label_hidden" });
        else if (!a && b) attachments.push({ objectId: id, text, revision, effect: "label_shown" });
        else if (a && b && (a.x !== b.x || a.y !== b.y)) attachments.push({ objectId: id, text, revision, effect: "label_moved" });
      } else if (!sameValue(a?.ends, b?.ends)) {
        attachments.push({ objectId: id, text, revision, effect: "arrow_changed" });
      }
    }
    return attachments;
  }

  // ------------------------------------------------------------ history

  /** Canvas history as steps (one per gesture, tutor turn, undo or redo), oldest first. */
  history(lessonId: string): CanvasHistory {
    return this.db.read(() => {
      const lesson = this.store.lessonRow(lessonId);
      const rows = this.db.all("SELECT * FROM object_revisions WHERE lesson_id = ? ORDER BY sequence, object_id, revision", lessonId);
      const groups = new Map<string, Row[]>();
      for (const r of rows) {
        const key = s(r.gesture_key);
        const g = groups.get(key);
        if (g) g.push(r);
        else groups.set(key, [r]);
      }
      const summaries = new Map<string, string>();
      const steps: HistoryStep[] = [];
      for (const [key, revs] of groups) {
        const head = revs[0]!;
        const action = (sn(head.history_action) ?? "edit") as HistoryStep["action"];
        const target = sn(head.target_gesture_id);
        const objectIds = [...new Set(revs.map((r) => s(r.object_id)))];
        const summary =
          key === EXPLORATION_BASELINE ? "Canvas at the start of the exploration"
            : action === "edit"
            ? describeEdit(revs, objectIds.length)
            : `${action === "undo" ? "Undid" : "Redid"}: ${lowerFirst(summaries.get(target ?? "") ?? "a change")}`;
        if (action === "edit") summaries.set(key, summary);
        steps.push({
          gestureId: key,
          author: s(head.author) as EditAuthor,
          turnId: sn(head.turn_id),
          action,
          targetGestureId: target,
          firstSequence: Number(head.sequence),
          sequence: Math.max(...revs.map((r) => Number(r.sequence))),
          objectIds,
          summary,
          createdAt: s(revs.at(-1)!.created_at),
        });
      }
      steps.sort((a, b) => a.sequence - b.sequence);
      const { done, undone } = this.stacks(lessonId);
      const step = (key: string | undefined) => (key ? (steps.find((st) => st.gestureId === key) ?? null) : null);
      return {
        lessonId,
        latestSequence: Number(lesson.last_sequence),
        steps,
        undo: step(done.at(-1)),
        redo: step(undone.at(-1)),
      };
    });
  }

  // ------------------------------------------------------------ view state

  view(lessonId: string, clientId: string, resume?: string): ViewState | null {
    return this.db.read(() => {
      this.store.lessonRow(lessonId);
      const own = this.db.get("SELECT * FROM view_states WHERE client_id = ? AND lesson_id = ?", clientId, lessonId);
      if (own || !resume) return own ? toView(own) : null;

      const last = this.db.get(
        `SELECT * FROM view_states WHERE lesson_id = ?
         ORDER BY updated_at DESC, client_id = ? DESC, client_id LIMIT 1`,
        lessonId, resume,
      );
      if (!last) return null;
      const view = toView(last);
      const object = view.selectedObjectId
        ? layoutObjects(this.classroomObjects(lessonId)).find((entry) => entry.id === view.selectedObjectId)
        : undefined;
      const selectedObjectId = object?.id ?? null;
      if (view.clientId === resume || (/^web_[a-f0-9]{32}$/.test(resume) && view.clientId.startsWith(`${resume}_`))) {
        return { ...view, clientId, selectedObjectId };
      }
      // Carry the selections to a new client and adapt the layout to its screen.
      const bounds = object && placedBounds(object);
      const viewport = bounds ? panBy(DEFAULT_VIEWPORT, -bounds.x, -bounds.y) : DEFAULT_VIEWPORT;
      return { ...view, clientId, viewport, selectedObjectId, split: null };
    });
  }

  saveView(lessonId: string, clientId: string, req: SaveViewStateRequest): ViewState {
    return this.db.write(() => this.saveViewIn(lessonId, clientId, req));
  }

  saveViewIn(lessonId: string, clientId: string, req: SaveViewStateRequest): ViewState {
    this.store.lessonRow(lessonId);
    this.db.run(
      `INSERT INTO view_states (client_id, lesson_id, viewport_x, viewport_y, viewport_zoom, selected_object_id, split, updated_at, selected_question_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (client_id, lesson_id) DO UPDATE SET
         viewport_x = excluded.viewport_x, viewport_y = excluded.viewport_y, viewport_zoom = excluded.viewport_zoom,
         selected_object_id = excluded.selected_object_id, split = excluded.split, updated_at = excluded.updated_at,
         selected_question_id = CASE WHEN ? THEN excluded.selected_question_id ELSE view_states.selected_question_id END`,
      clientId,
      lessonId,
      req.viewport.x,
      req.viewport.y,
      req.viewport.zoom,
      req.selectedObjectId,
      req.split,
      utcnow(),
      req.selectedQuestionId ?? null,
      req.selectedQuestionId === undefined ? 0 : 1,
    );
    return toView(this.db.get("SELECT * FROM view_states WHERE client_id = ? AND lesson_id = ?", clientId, lessonId)!);
  }
}

function toView(row: Row): ViewState {
  return {
    clientId: s(row.client_id),
    lessonId: s(row.lesson_id),
    viewport: { x: Number(row.viewport_x), y: Number(row.viewport_y), zoom: Number(row.viewport_zoom) },
    selectedObjectId: sn(row.selected_object_id),
    selectedQuestionId: sn(row.selected_question_id),
    split: nn(row.split),
    updatedAt: s(row.updated_at),
  };
}

const lowerFirst = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);

/** A short sentence for an edit step, from its revisions (oldest first). */
function describeEdit(revs: Row[], objects: number): string {
  const ops = revs.map((r) => ({ op: s(r.op) as RevisionOp, state: JSON.parse(s(r.state_json)) as State, payload: JSON.parse(s(r.payload_json)) as Record<string, unknown> }));
  const who = s(revs[0]!.author) === "tutor" ? "Tutor " : "";
  const verb = (w: string) => (who ? `${who}${w}` : w.charAt(0).toUpperCase() + w.slice(1));
  if (objects > 1) {
    const allCreate = ops.every((o) => o.op === "create");
    return verb(`${allCreate ? "added" : "changed"} ${objects} objects`);
  }
  const first = ops[0]!;
  const last = ops.at(-1)!;
  const n = noun(last.state);
  if (first.op === "create") {
    if (last.state.kind === "pen") return verb("drew a stroke");
    if (last.state.kind === "arrow") return verb("drew an arrow");
    if (last.state.kind === "mark") return verb("marked a candidate");
    return verb(`added ${n === "arrow" ? "an" : "a"} ${n}${last.state.text ? ` “${clip(last.state.text)}”` : ""}`);
  }
  if (last.op === "delete") return verb(last.state.kind === "mark" ? "removed a candidate mark" : `deleted ${n}`);
  if (last.op === "restore") return verb(`restored ${n}`);
  const changed = new Set(ops.flatMap((o) => Object.keys((o.payload.patch as object | undefined) ?? (o.payload.text !== undefined ? { text: 1 } : {}))));
  if (changed.has("chessNavigate")) {
    const action = (last.payload.patch as { chessNavigate?: { kind: string } } | undefined)?.chessNavigate;
    return verb(action?.kind === "undo" ? "took back a chess move" : "switched chess variations");
  }
  if (changed.has("chessMove")) return verb(last.state.chess?.lastMove
    ? `played ${last.state.chess.lastMove}` : "returned to the starting position");
  if (changed.has("text")) return verb(`edited ${n} “${clip(last.state.text)}”`);
  if (changed.has("anchorId")) return verb(last.state.anchorId ? "attached a label" : "detached a label");
  if (changed.has("width") || changed.has("height")) return verb(`resized ${n}`);
  if (changed.has("fromId") || changed.has("toId") || changed.has("points")) return verb(`reshaped ${n}`);
  if (last.state.kind === "ring") return verb(`moved ${last.state.text ? `${clip(last.state.text)}'s` : "a ring's"} center`);
  return verb(`moved ${n}`);
}

const clip = (t: string) => {
  const one = t.trim().replace(/\s+/g, " ");
  return one.length > 32 ? `${one.slice(0, 31)}…` : one;
};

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
 *   GET  /lessons/{id}/history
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
  const m = /^\/lessons\/([^/]+)\/(objects|canvas|views|history)(?:\/([^/]+)(?:\/(revisions))?)?$/.exec(route);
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
  if (section === "history" && sub === undefined) {
    if (!get) return notAllowed;
    return { status: 200, body: canvas.history(lessonId) };
  }
  if (section === "history" && sub === "tutor-undo" && !m[4]) {
    if (!get) return notAllowed;
    const gestureId = query.get("gestureId");
    if (!gestureId || gestureId.length > 160) throw new InvalidPayload("gestureId: expected a tutor history step");
    return { status: 200, body: canvas.previewTutorUndo(lessonId, gestureId) };
  }
  if (section === "views" && sub !== undefined && !m[4]) {
    const clientId = checked(clientIdCheck, sub, "clientId");
    if (get) {
      const resume = query.get("resume");
      return { status: 200, body: { view: canvas.view(lessonId, clientId, resume === null ? undefined : checked(clientIdCheck, resume, "resume")) } };
    }
    if (method === "PUT") return { status: 200, body: { view: canvas.saveView(lessonId, clientId, parseSaveViewState(await readBody())) } };
    return notAllowed;
  }
  return null;
}
