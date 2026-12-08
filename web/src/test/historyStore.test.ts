import { describe, expect, it } from "vitest";
import type { CanvasHistory, CanvasObject, CommandReceipt, HistoryCommand, HistoryCommandResult, HistoryStep } from "@learnt/protocol";
import { HttpError } from "../api.ts";
import { HistoryStore, type HistoryTransport } from "../canvas/historyStore.ts";

const L = "lsn_1";

const obj = (id: string, x: number): CanvasObject => ({
  id,
  lessonId: L,
  kind: "rect",
  x,
  y: 0,
  width: 10,
  height: 10,
  text: "",
  revision: 1,
  deleted: false,
  author: "learner",
  createdBy: "learner",
  createdAt: "a",
  updatedAt: "a",
});

const step = (gestureId: string, sequence: number, extra: Partial<HistoryStep> = {}): HistoryStep => ({
  gestureId,
  author: "learner",
  turnId: null,
  action: "edit",
  targetGestureId: null,
  firstSequence: sequence,
  sequence,
  objectIds: ["a"],
  summary: `step ${gestureId}`,
  createdAt: "a",
  ...extra,
});

/** A host whose history is a learner stack over steps; canvasAt returns one object at x = sequence. */
class FakeHistoryHost implements HistoryTransport {
  async attempt(): Promise<never> { throw new Error("unexpected attempt"); }
  steps: HistoryStep[] = [step("g1", 2), step("g2", 3), step("g3", 4)];
  done = ["g1", "g2", "g3"];
  undone: string[] = [];
  latest = 4;
  historyCalls = 0;
  atCalls: number[] = [];
  sent: HistoryCommand[] = [];
  fail: HttpError | null = null;
  failTimes = 0;
  /** Resolve canvasAt only when released (to test a stale response). */
  hold = false;
  private held: Array<() => void> = [];
  private ids = 0;

  newId() {
    return `cmd_${++this.ids}`;
  }

  async history(): Promise<CanvasHistory> {
    this.historyCalls++;
    const find = (k?: string) => (k ? (this.steps.find((s) => s.gestureId === k) ?? null) : null);
    return { lessonId: L, latestSequence: this.latest, steps: [...this.steps], undo: find(this.done.at(-1)), redo: find(this.undone.at(-1)) };
  }

  async canvasAt(_l: string, sequence: number) {
    this.atCalls.push(sequence);
    if (this.hold) await new Promise<void>((r) => this.held.push(r));
    return { sequence, objects: [obj("a", sequence)] };
  }

  async tutorUndoPreview(_lessonId: string, gestureId: string) {
    return { gestureId, previewToken: "token", changes: [], affectedAttachments: [] };
  }

  release() {
    for (const r of this.held.splice(0)) r();
  }

  async command(_l: string, cmd: HistoryCommand): Promise<CommandReceipt<HistoryCommandResult>> {
    this.sent.push(cmd);
    if (this.fail && this.failTimes-- > 0) throw this.fail;
    if (cmd.kind === "canvas.undo_tutor") {
      return { commandId: cmd.commandId, lessonId: L, sequence: ++this.latest,
        result: { action: "undo", gestureId: cmd.gestureId, objects: [obj("a", -1)] } };
    }
    const undo = cmd.kind !== "canvas.redo";
    const target = (undo ? this.done : this.undone).pop()!;
    expect(cmd.kind === "canvas.confirm_undo" ? cmd.gestureId : cmd.expectedGestureId).toBe(target);
    (undo ? this.undone : this.done).push(target);
    this.latest++;
    this.steps.push(step(`cmd:${cmd.commandId}`, this.latest, { action: undo ? "undo" : "redo", targetGestureId: target }));
    return { commandId: cmd.commandId, lessonId: L, sequence: this.latest, result: { action: undo ? "undo" : "redo", gestureId: target, objects: [obj("a", -1)] } };
  }
}

function setup() {
  const host = new FakeHistoryHost();
  const order: string[] = [];
  const adopted: CanvasObject[][] = [];
  const store = new HistoryStore(
    L,
    host,
    async () => {
      order.push("settled");
    },
    (objects) => adopted.push(objects),
  );
  return { host, store, order, adopted };
}

describe("HistoryStore", () => {
  it("loads steps and refreshes only when the live canvas passes its sequence", async () => {
    const { host, store } = setup();
    await store.refresh();
    expect(store.steps.map((s) => s.gestureId)).toEqual(["g1", "g2", "g3"]);
    expect(store.position).toBe(4);
    expect(store.canUndo).toBe(true);
    expect(store.canRedo).toBe(false);
    store.noteSequence(4);
    expect(host.historyCalls).toBe(1);
    host.steps.push(step("g4", 5));
    host.done.push("g4");
    host.latest = 5;
    store.noteSequence(5);
    store.noteSequence(5); // coalesces with the fetch in flight
    await store.refresh();
    expect(store.steps).toHaveLength(4);
    expect(host.historyCalls).toBeLessThanOrEqual(3);
  });

  it("scrubs to a read-only preview of each step and returns to live", async () => {
    const { host, store } = setup();
    await store.refresh();
    await store.scrubTo(1);
    expect(store.state.preview).toMatchObject({ position: 1, sequence: 2, step: { gestureId: "g1" }, objects: [{ x: 2 }] });
    expect(store.position).toBe(1);
    await store.scrubTo(0); // before any step
    expect(store.state.preview).toMatchObject({ position: 0, sequence: 1, step: null });
    await store.scrubBy(2);
    expect(store.state.preview?.sequence).toBe(3);
    // Versions are cached: going back doesn't refetch.
    await store.scrubTo(1);
    expect(host.atCalls).toEqual([2, 1, 3]);
    // The last position is the live canvas.
    await store.scrubTo(3);
    expect(store.state.preview?.step).toBe(store.steps[2]);
    await store.scrubTo(4);
    expect(store.state.preview).toBeNull();
    await store.scrubTo(2);
    store.returnToLive();
    expect(store.state.preview).toBeNull();
    expect(store.position).toBe(4);
  });

  it("previews an empty canvas before interleaved gestures", async () => {
    const { host, store } = setup();
    host.steps = [step("short", 3), step("long", 4, { firstSequence: 2 })];
    await store.refresh();
    await store.scrubTo(0);
    expect(host.atCalls).toEqual([1]);
  });

  it("keeps the undo target visible when a remote edit wins the race", async () => {
    const { host, store } = setup();
    await store.refresh();
    host.steps.push(step("remote", 5));
    host.done.push("remote");
    host.fail = new HttpError(409, "history_moved", "moved");
    host.failTimes = 1;
    expect(await store.undo()).toBe(false);
    expect(host.sent[0]).toMatchObject({ expectedGestureId: "g3" });
    expect(store.state.history?.undo?.gestureId).toBe("remote");
  });

  it("ignores a preview response for a position the learner already left", async () => {
    const { host, store } = setup();
    await store.refresh();
    host.hold = true;
    const first = store.scrubTo(1);
    expect(store.state.preview).toMatchObject({ position: 1, objects: null, loading: true });
    host.hold = false;
    await store.scrubTo(2);
    host.release();
    await first;
    expect(store.state.preview).toMatchObject({ position: 2, objects: [{ x: 3 }], loading: false });
  });

  it("undo waits for queued edits, names the step it reverts, adopts the result and leaves the preview", async () => {
    const { host, store, order, adopted } = setup();
    await store.refresh();
    await store.scrubTo(1);
    expect(await store.undo()).toBe(true);
    expect(order).toEqual(["settled"]);
    expect(host.sent).toEqual([{ commandId: "cmd_1", kind: "canvas.undo", expectedGestureId: "g3" }]);
    expect(adopted).toEqual([[obj("a", -1)]]);
    expect(store.state.preview).toBeNull();
    expect(store.state.history?.undo?.gestureId).toBe("g2");
    expect(store.state.history?.redo?.gestureId).toBe("g3");
    expect(store.steps.at(-1)).toMatchObject({ action: "undo", targetGestureId: "g3" });

    expect(await store.redo()).toBe(true);
    expect(host.sent.at(-1)).toMatchObject({ kind: "canvas.redo", expectedGestureId: "g3" });
    expect(store.canRedo).toBe(false);
  });

  it("does nothing when there is nothing to undo, and runs one undo at a time", async () => {
    const { host, store } = setup();
    host.done = [];
    await store.refresh();
    expect(store.canUndo).toBe(false);
    expect(await store.undo()).toBe(false);
    expect(host.sent).toEqual([]);

    host.done = ["g1", "g2"];
    await store.refresh();
    const a = store.undo();
    const b = store.undo(); // busy: ignored, so one press = one step
    expect(await b).toBe(false);
    expect(await a).toBe(true);
    expect(host.sent).toHaveLength(1);
  });

  it("retries a network failure with the same command ID and reports a refused undo", async () => {
    const { host, store } = setup();
    await store.refresh();
    host.fail = new HttpError(0, "network", "down");
    host.failTimes = 1;
    expect(await store.undo()).toBe(true);
    expect(host.sent.map((c) => c.commandId)).toEqual(["cmd_1", "cmd_1"]);

    host.fail = new HttpError(409, "history_conflict", "Can't undo that step: this box was changed after it.");
    host.failTimes = 1;
    expect(await store.undo()).toBe(false);
    expect(store.state.error).toBe("Can't undo that step: this box was changed after it. Nothing was changed.");
    expect(store.state.busy).toBe(false);
    store.clearError();
    expect(store.state.error).toBeNull();

    host.fail = new HttpError(409, "history_moved", "moved");
    host.failTimes = 1;
    expect(await store.undo()).toBe(false);
    expect(store.state.error).toMatch(/press Undo again/);
  });
});
