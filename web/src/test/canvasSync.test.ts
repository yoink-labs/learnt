import { describe, expect, it } from "vitest";
import {
  visibleObjects,
  type CanvasObject,
  type CommandReceipt,
  type LessonEvent,
  type LessonSnapshot,
  type ObjectCommand,
  type ObjectCommandResult,
  type ServerFrame,
} from "@learnt/protocol";
import { HttpError } from "../api.ts";
import { ConflictError, clientId } from "../canvas/canvasApi.ts";
import { CanvasSync, type CanvasTransport } from "../canvas/canvasSync.ts";

const L = "lsn_1";

/** A tiny in-memory host: revisions per object, stale checks, receipts per command ID. */
class FakeHost implements CanvasTransport {
  objects = new Map<string, CanvasObject>();
  sequence = 1;
  receipts = new Map<string, CommandReceipt<ObjectCommandResult>>();
  sent: ObjectCommand[] = [];
  /** Fail the next N command calls with this status (0 = network). */
  failNext: { count: number; status: number } = { count: 0, status: 0 };
  frames: ((f: ServerFrame) => void) | null = null;
  subscribedFrom: number[] = [];
  private ids = 0;

  newId(prefix: string) {
    return `${prefix}_${++this.ids}`;
  }
  async sleep() {}
  async snapshot(): Promise<LessonSnapshot> {
    return {
      schemaVersion: 1,
      lesson: { id: L, title: "t", createdAt: "", updatedAt: "", latestSequence: this.sequence },
      latestSequence: this.sequence,
      turns: [],
      messages: [],
      objects: [...this.objects.values()].filter((o) => !o.deleted),
    };
  }
  connect(h: { onOpen(): void; onFrame(f: ServerFrame): void; onClose(): void }) {
    this.frames = h.onFrame;
    queueMicrotask(() => h.onOpen());
    return {
      send: (f: { kind: string; afterSequence?: number }) => {
        if (f.kind === "subscribe") this.subscribedFrom.push(f.afterSequence ?? -1);
      },
      close: () => {},
    };
  }

  /** Another client's edit: commits and publishes an event. */
  external(objectId: string, patch: Partial<CanvasObject>) {
    const cur = this.objects.get(objectId)!;
    this.commit({ ...cur, ...patch, revision: cur.revision + 1 }, "object.updated", null);
  }

  private commit(object: CanvasObject, type: LessonEvent["type"], commandId: string | null) {
    this.objects.set(object.id, object);
    this.sequence++;
    const event = {
      schemaVersion: 1,
      sequence: this.sequence,
      type,
      lessonId: L,
      commandId,
      result: { object, revision: { revision: object.revision, parentRevision: object.revision - 1 || null, author: "learner", turnId: null, gestureId: null } },
    } as LessonEvent;
    this.frames?.({ kind: "event", event });
  }

  async command(_l: string, cmd: ObjectCommand): Promise<CommandReceipt<ObjectCommandResult>> {
    this.sent.push(cmd);
    if (this.failNext.count > 0) {
      this.failNext.count--;
      throw new HttpError(this.failNext.status, "x", "fail");
    }
    const saved = this.receipts.get(cmd.commandId);
    if (saved) return saved;
    let object: CanvasObject;
    if (cmd.kind === "object.create") {
      object = { id: cmd.objectId!, lessonId: L, ...cmd.object, text: cmd.object.text ?? "", revision: 1, deleted: false, author: "learner", createdBy: "learner", createdAt: "a", updatedAt: "a" };
      this.commit(object, "object.created", cmd.commandId);
    } else {
      const cur = this.objects.get(cmd.objectId)!;
      if (cur.revision !== cmd.expectedRevision) throw new ConflictError("stale_revision", "stale", cur);
      const patch =
        cmd.kind === "object.update" ? cmd.patch : cmd.kind === "object.label" ? { text: cmd.text } : { deleted: cmd.kind === "object.delete" };
      object = { ...cur, ...patch, revision: cur.revision + 1 };
      this.commit(object, cmd.kind === "object.delete" ? "object.deleted" : cmd.kind === "object.restore" ? "object.restored" : "object.updated", cmd.commandId);
    }
    const receipt = { commandId: cmd.commandId, lessonId: L, sequence: this.sequence, result: { objectId: object.id, revision: object.revision, object } };
    this.receipts.set(cmd.commandId, receipt);
    return receipt;
  }
}

async function started(host = new FakeHost()) {
  const sync = new CanvasSync(L, host);
  await sync.start();
  await Promise.resolve();
  return { host, sync };
}

const geo = { x: 0, y: 0, width: 100, height: 40 };

describe("canvas store", () => {
  it("creates optimistically with a stable client ID and settles to revision 1", async () => {
    const { host, sync } = await started();
    expect(host.subscribedFrom).toEqual([1]);
    const id = sync.create("text", geo, "hello");
    expect(visibleObjects(sync.state).map((o) => [o.id, o.revision])).toEqual([[id, 0]]);
    await sync.idle();
    expect(visibleObjects(sync.state).map((o) => [o.id, o.revision, o.text])).toEqual([[id, 1, "hello"]]);
    expect(sync.state.sequence).toBe(2);
  });

  it("sends quick successive edits to one object in order with chained revisions", async () => {
    const { host, sync } = await started();
    const id = sync.create("rect", geo);
    sync.update(id, { x: 10 });
    sync.update(id, { text: "label" });
    expect(visibleObjects(sync.state)[0]).toMatchObject({ x: 10, text: "label" });
    await sync.idle();
    expect(host.sent.map((c) => [c.kind, "expectedRevision" in c ? c.expectedRevision : 0])).toEqual([
      ["object.create", 0],
      ["object.update", 1],
      ["object.update", 2],
    ]);
    expect(sync.state.objects[id]).toMatchObject({ revision: 3, x: 10, text: "label" });
    expect(sync.state.pending).toEqual([]);
  });

  it("a stale label edit from a second client keeps the draft; reapply wins, discard keeps theirs", async () => {
    const host = new FakeHost();
    const { sync } = await started(host);
    const id = sync.create("rect", geo, "Satellite A");
    await sync.idle();

    // The learner opens the label editor at revision 1…
    const base = sync.baseRevision(id);
    // …meanwhile the other tab relabels it (revision 2), and that event arrives here.
    host.external(id, { text: "From tab A" });
    expect(sync.state.objects[id]?.text).toBe("From tab A");

    // Committing the editor's draft against revision 1 is rejected; the draft is kept.
    sync.update(id, { text: "From tab B" }, { baseRevision: base });
    await sync.idle();
    const conflict = sync.state.conflicts[id]!;
    expect(conflict.draft).toEqual({ text: "From tab B" });
    expect(conflict.current).toMatchObject({ revision: 2, text: "From tab A" });
    expect(visibleObjects(sync.state)[0]?.text).toBe("From tab A");
    expect(host.objects.get(id)?.text).toBe("From tab A");

    sync.reapply(id);
    await sync.idle();
    expect(sync.state.conflicts).toEqual({});
    expect(host.objects.get(id)).toMatchObject({ revision: 3, text: "From tab B" });
    expect(host.sent.at(-1)).toMatchObject({ kind: "object.update", expectedRevision: 2, patch: { text: "From tab B" } });

    // Discard: the host's object stays, the draft goes.
    host.external(id, { text: "Theirs again" });
    sync.update(id, { text: "mine" }, { baseRevision: 3 });
    await sync.idle();
    expect(sync.state.conflicts[id]).toBeDefined();
    sync.discard(id);
    expect(sync.state.conflicts).toEqual({});
    expect(visibleObjects(sync.state)[0]?.text).toBe("Theirs again");
  });

  it("keeps queued label and move drafts when another writer took their parent revision", async () => {
    const { host, sync } = await started();
    const id = sync.create("rect", geo);
    await sync.idle();
    sync.update(id, { text: "my label" });
    sync.update(id, { x: 15 });
    host.external(id, { text: "their label" });
    await sync.idle();
    expect(host.objects.get(id)).toMatchObject({ revision: 2, x: 0, text: "their label" });
    expect(sync.state.conflicts[id]?.draft).toEqual({ text: "my label", x: 15 });
  });

  it("does not count a published edit again while waiting for its HTTP receipt", async () => {
    const { sync } = await started();
    const id = sync.create("rect", geo);
    await Promise.resolve(); // command published, receipt still pending
    expect(sync.state.objects[id]?.revision).toBe(1);
    expect(sync.baseRevision(id)).toBe(1);
    await sync.idle();
  });

  it("retries a network failure with the same command ID, applied once", async () => {
    const { host, sync } = await started();
    const id = sync.create("rect", geo);
    await sync.idle();
    host.failNext = { count: 2, status: 0 };
    sync.update(id, { y: 5 });
    await sync.idle();
    const updates = host.sent.filter((c) => c.kind === "object.update");
    expect(updates).toHaveLength(3);
    expect(new Set(updates.map((c) => c.commandId)).size).toBe(1);
    expect(host.objects.get(id)).toMatchObject({ revision: 2, y: 5 });
    expect(sync.error).toBeNull();
  });

  it("gives up after repeated failures and drops the optimistic change", async () => {
    const { host, sync } = await started();
    const id = sync.create("rect", geo);
    await sync.idle();
    host.failNext = { count: 10, status: 503 };
    sync.update(id, { y: 5 });
    await sync.idle();
    expect(sync.state.pending).toEqual([]);
    expect(visibleObjects(sync.state)[0]?.y).toBe(0);
    expect(sync.error).toMatch(/unreachable/);
  });

  it("delete then Undo restores the same object", async () => {
    const { host, sync } = await started();
    const id = sync.create("ellipse", geo, "ring");
    await sync.idle();
    sync.delete(id);
    expect(visibleObjects(sync.state)).toEqual([]);
    await sync.idle();
    expect(sync.lastDeleted).toBe(id);
    sync.restore(id);
    await sync.idle();
    expect(visibleObjects(sync.state).map((o) => [o.id, o.revision, o.text])).toEqual([[id, 3, "ring"]]);
    expect(host.sent.map((c) => c.kind)).toEqual(["object.create", "object.delete", "object.restore"]);
  });

  it("reloads the snapshot on an event gap and keeps conflicts", async () => {
    const { host, sync } = await started();
    const id = sync.create("rect", geo);
    await sync.idle();
    host.external(id, { text: "x" });
    sync.update(id, { text: "draft" }, { baseRevision: 1 });
    await sync.idle();
    // Simulate missed events: the host moves on without telling us, then sends a later one.
    host.objects.set(id, { ...host.objects.get(id)!, revision: 5, text: "much later" });
    host.sequence += 3;
    sync.receive({ kind: "event", event: { schemaVersion: 1, sequence: host.sequence + 1, type: "turn.started", lessonId: L, commandId: null, result: {} } as LessonEvent });
    await new Promise((r) => setTimeout(r, 0));
    expect(sync.state.sequence).toBe(host.sequence);
    expect(sync.state.objects[id]?.revision).toBe(5);
    expect(sync.state.conflicts[id]?.current.revision).toBe(5);
    expect(sync.state.conflicts[id]?.draft).toEqual({ text: "draft" });
  });

  it("reapplying an edit against an object deleted in another window restores then updates it", async () => {
    const { host, sync } = await started();
    const id = sync.create("rect", geo, "before");
    await sync.idle();
    host.external(id, { deleted: true });
    sync.update(id, { text: "my draft" }, { baseRevision: 1 });
    await sync.idle();
    expect(sync.state.conflicts[id]?.current.deleted).toBe(true);
    expect(sync.state.conflicts[id]?.draft).toEqual({ text: "my draft" });

    sync.reapply(id);
    await sync.idle();
    expect(sync.state.conflicts).toEqual({});
    expect(visibleObjects(sync.state)).toMatchObject([{ id, revision: 4, text: "my draft", deleted: false }]);
    expect(host.sent.slice(-2).map((c) => c.kind)).toEqual(["object.restore", "object.update"]);
  });
});

describe("client ID", () => {
  it("is created once and reused", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const a = clientId(storage);
    expect(a).toMatch(/^web_[0-9a-f]{32}$/);
    expect(clientId(storage)).toBe(a);
  });
});
