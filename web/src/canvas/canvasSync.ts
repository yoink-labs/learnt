/**
 * The canvas store for one lesson, without React or a real socket, so its
 * reconciliation is testable:
 *
 *  - snapshot + ordered events (its own subscription) → committed objects;
 *  - local edits are shown at once and sent in order per object, each with
 *    the revision the learner was looking at (`expectedRevision`);
 *  - a stale edit becomes a conflict that keeps the draft until the learner
 *    reapplies or discards it;
 *  - a network failure retries with the same command ID (the host applies a
 *    command once), then gives up and drops the optimistic change.
 */
import {
  learnerGestureKey,
  applyCanvasFrame,
  canvasFromSnapshot,
  conflictFor,
  discardConflict,
  dropEdit,
  emptyCanvas,
  reapplyConflict,
  upsertObject,
  rejectEdit,
  settleEdit,
  submitEdit,
  type CanvasState,
  type ClientFrame,
  type CommandReceipt,
  type LessonSnapshot,
  type ObjectCommand,
  type ObjectCommandResult,
  type ObjectGeometry,
  type ObjectKind,
  type ObjectPatch,
  type ObjectProps,
  type PendingEdit,
  type ServerFrame,
} from "@learnt/protocol";
import { HttpError } from "../api.ts";
import type { CanvasObject } from "@learnt/protocol";
import { ConflictError } from "./canvasApi.ts";

export interface Socket {
  send(frame: ClientFrame): void;
  close(): void;
}

export interface CanvasTransport {
  snapshot(lessonId: string): Promise<LessonSnapshot>;
  command(lessonId: string, command: ObjectCommand): Promise<CommandReceipt<ObjectCommandResult>>;
  /** Open the event socket; call `onOpen` when it can send, `onFrame` per frame, `onClose` when it drops. */
  connect(handlers: { onOpen(): void; onFrame(frame: ServerFrame): void; onClose(): void }): Socket;
  newId(prefix: "cmd" | "obj" | "gst"): string;
  sleep(ms: number): Promise<void>;
}

export const RETRY_DELAYS = [250, 1000, 2500];

export class CanvasSync {
  private current: CanvasState;
  private listeners = new Set<(s: CanvasState) => void>();
  private socket: Socket | null = null;
  private closed = false;
  private reconnect = 0;
  /** Per-object send chain: edits to one object go out in order. */
  private pendingGestures = new Map<string, string>();

  get pendingGesture(): string | undefined {
    return [...this.pendingGestures.values()].at(-1);
  }

  private chains = new Map<string, Promise<void>>();
  error: string | null = null;
  /** Last deleted object, for Undo. */
  lastDeleted: string | null = null;

  constructor(
    readonly lessonId: string,
    private readonly transport: CanvasTransport,
  ) {
    this.current = emptyCanvas(lessonId);
  }

  get state(): CanvasState {
    return this.current;
  }

  subscribe(fn: (s: CanvasState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(next: CanvasState): void {
    if (next === this.current) return;
    this.current = next;
    for (const fn of this.listeners) fn(next);
  }

  private setError(error: string | null): void {
    this.error = error;
    for (const fn of this.listeners) fn(this.current);
  }

  // ------------------------------------------------------------ sync

  async start(): Promise<void> {
    this.closed = false;
    await this.load();
  }

  stop(): void {
    this.closed = true;
    this.socket?.close();
    this.socket = null;
  }

  private async load(): Promise<void> {
    for (;;) {
      if (this.closed) return;
      try {
        const snap = await this.transport.snapshot(this.lessonId);
        if (this.closed) return;
        this.set(canvasFromSnapshot(snap, this.current));
        this.connect();
        return;
      } catch (err) {
        const status = (err as HttpError).status;
        if (status === 401 || status === 404) return this.setError((err as Error).message);
        await this.transport.sleep(Math.min(5000, 250 * 2 ** this.reconnect++));
      }
    }
  }

  private connect(): void {
    if (this.closed) return;
    this.socket?.close();
    const socket = this.transport.connect({
      onOpen: () => socket.send({ kind: "subscribe", lessonId: this.lessonId, afterSequence: this.current.sequence }),
      onFrame: (frame) => this.receive(frame),
      onClose: () => {
        if (this.closed || this.socket !== socket) return;
        this.socket = null;
        void this.transport.sleep(Math.min(5000, 250 * 2 ** this.reconnect++)).then(() => {
          if (!this.closed && !this.socket) this.connect();
        });
      },
    });
    this.socket = socket;
  }

  /** Apply a host frame; on a gap or reset reload the snapshot (pending edits and conflicts are kept). */
  receive(frame: ServerFrame): void {
    if (frame.kind === "subscribed") this.reconnect = 0;
    const next = applyCanvasFrame(this.current, frame);
    if (next.needsSnapshot) {
      this.socket?.close();
      this.socket = null;
      this.current = { ...next, needsSnapshot: false };
      void this.load();
      return;
    }
    this.set(next);
  }

  // ------------------------------------------------------------ edits

  /** The revision an edit made now is based on: the committed one plus this client's edits still queued for it. */
  baseRevision(objectId: string): number {
    const committed = this.current.objects[objectId]?.revision ?? 0;
    return committed + this.current.pending.filter((p) => p.objectId === objectId).length;
  }

  /** `extra`: points (arrow, pen), anchorId (a label), fromId/toId (arrow ends). */
  create(
    kind: ObjectKind,
    geometry: ObjectGeometry,
    text = "",
    extra: Pick<ObjectProps, "points" | "anchorId" | "fromId" | "toId"> = {},
    gestureId?: string,
  ): string {
    const objectId = this.transport.newId("obj");
    const props = { ...geometry, text, ...extra };
    const edit: PendingEdit = { commandId: this.transport.newId("cmd"), objectId, op: "create", baseRevision: 0, kind, patch: props };
    this.enqueue(edit, {
      commandId: edit.commandId,
      kind: "object.create",
      objectId,
      object: { kind, ...props },
      ...(gestureId ? { gestureId } : {}),
    });
    return objectId;
  }

  /** Committed objects from another path (an Undo/Redo receipt), before their events arrive. */
  adopt(objects: readonly CanvasObject[]): void {
    let next = this.current;
    for (const o of objects) next = upsertObject(next, o);
    this.set(next);
  }

  /**
   * Move, resize or relabel. Pass `baseRevision` when the learner started from
   * an earlier revision (a label editor opened before another window's edit),
   * so the host can tell that the edit is stale.
   */
  update(objectId: string, patch: ObjectPatch, opts: { gestureId?: string; baseRevision?: number } = {}): void {
    const edit: PendingEdit = {
      commandId: this.transport.newId("cmd"),
      objectId,
      op: "update",
      baseRevision: opts.baseRevision ?? this.baseRevision(objectId),
      patch,
    };
    this.enqueue(edit, this.toCommand(edit, opts.gestureId));
  }

  delete(objectId: string, opts: { gestureId?: string } = {}): void {
    const edit: PendingEdit = { commandId: this.transport.newId("cmd"), objectId, op: "delete", baseRevision: this.baseRevision(objectId), patch: {} };
    this.lastDeleted = objectId;
    this.enqueue(edit, this.toCommand(edit, opts.gestureId));
  }

  restore(objectId: string): void {
    const edit: PendingEdit = { commandId: this.transport.newId("cmd"), objectId, op: "restore", baseRevision: this.baseRevision(objectId), patch: {} };
    if (this.lastDeleted === objectId) this.lastDeleted = null;
    this.enqueue(edit, this.toCommand(edit));
  }

  /** Send a kept draft again, now based on the host's current revision. */
  reapply(objectId: string): void {
    const conflict = conflictFor(this.current, objectId);
    if (!conflict) return;
    if (conflict.current.deleted && conflict.op === "delete") {
      this.discard(objectId);
      return;
    }
    const { state, edit } = reapplyConflict(this.current, objectId, this.transport.newId("cmd"));
    if (!edit) return;
    this.set(dropEdit(state, edit.commandId));
    if (conflict.current.deleted && conflict.op === "update") {
      const restore: PendingEdit = {
        commandId: this.transport.newId("cmd"),
        objectId,
        op: "restore",
        baseRevision: conflict.current.revision,
        patch: {},
      };
      const update: PendingEdit = { ...edit, baseRevision: conflict.current.revision + 1 };
      this.enqueue(restore, this.toCommand(restore));
      this.enqueue(update, this.toCommand(update));
      return;
    }
    this.enqueue(edit, this.toCommand(edit));
  }

  discard(objectId: string): void {
    this.set(discardConflict(this.current, objectId));
  }

  private toCommand(edit: PendingEdit, gestureId?: string): ObjectCommand {
    const common = { commandId: edit.commandId, objectId: edit.objectId, expectedRevision: edit.baseRevision, ...(gestureId ? { gestureId } : {}) };
    switch (edit.op) {
      case "update":
        return { ...common, kind: "object.update", patch: edit.patch };
      case "delete":
        return { ...common, kind: "object.delete" };
      case "restore":
        return { ...common, kind: "object.restore" };
      case "create":
        throw new Error("create is built in create()");
    }
  }

  private enqueue(edit: PendingEdit, command: ObjectCommand): Promise<void> {
    this.pendingGestures.set(edit.commandId, learnerGestureKey(command));
    this.set(submitEdit(this.current, edit));
    this.setError(null);
    const prev = this.chains.get(edit.objectId) ?? Promise.resolve();
    const next = prev.then(() => this.send(edit, command));
    this.chains.set(edit.objectId, next);
    void next.finally(() => {
      this.pendingGestures.delete(edit.commandId);
      if (this.chains.get(edit.objectId) === next) this.chains.delete(edit.objectId);
    });
    return next;
  }

  /** Resolves when every queued edit has been answered (tests, flush on close). */
  async idle(): Promise<void> {
    while (this.chains.size) await Promise.all([...this.chains.values()]);
  }

  private async send(edit: PendingEdit, command: ObjectCommand): Promise<void> {
    const conflict = conflictFor(this.current, edit.objectId);
    if (conflict) {
      // Its predicted parent may now belong to the competing writer.
      if (edit.op === "update" || conflict.op === edit.op) {
        this.set(rejectEdit(this.current, edit.commandId, conflict.current));
      } else {
        this.set(dropEdit(this.current, edit.commandId));
        this.setError("Resolve the earlier conflict before changing this object.");
      }
      return;
    }
    for (let attempt = 0; ; attempt++) {
      try {
        const receipt = await this.transport.command(this.lessonId, command);
        this.set(settleEdit(this.current, edit.commandId, receipt.result.object));
        return;
      } catch (err) {
        if (err instanceof ConflictError) {
          this.set(rejectEdit(this.current, edit.commandId, err.current));
          return;
        }
        const status = err instanceof HttpError ? err.status : 0;
        const transient = status === 0 || status >= 500;
        if (transient && attempt < RETRY_DELAYS.length) {
          await this.transport.sleep(RETRY_DELAYS[attempt]!);
          continue; // same command ID: the host applies it once
        }
        this.set(dropEdit(this.current, edit.commandId));
        this.setError(transient ? "Couldn't save that change — the host is unreachable." : (err as Error).message);
        return;
      }
    }
  }
}
