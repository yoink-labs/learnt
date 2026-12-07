/**
 * Canvas history and Undo/Redo for one lesson, without React, so it is testable:
 *
 *  - `history` mirrors GET /history (steps plus the current undo/redo
 *    targets) and refreshes when the live canvas reaches a newer sequence;
 *  - scrubbing selects a position 0…n (n = live) and previews the canvas
 *    after that many steps, read-only, from GET /canvas?atSequence. The live
 *    canvas keeps syncing underneath; Return to live drops the preview;
 *  - Undo/Redo send `canvas.undo` / `canvas.redo` naming the step the learner
 *    sees, after this client's queued edits have been answered, so one press
 *    reverts exactly the latest finished gesture.
 */
import type {
  Attempt,
  CanvasAtSequence,
  CanvasHistory,
  CanvasObject,
  CommandReceipt,
  HistoryCommand,
  HistoryCommandResult,
  HistoryStep,
  Question,
  TutorUndoPreview,
  UndoPreview,
} from "@learnt/protocol";
import { HttpError } from "../api.ts";

export interface HistoryTransport {
  attempt(lessonId: string, id: string): Promise<{ question: Question; objects: CanvasObject[] }>;
  history(lessonId: string): Promise<CanvasHistory>;
  tutorUndoPreview(lessonId: string, gestureId: string): Promise<TutorUndoPreview>;
  canvasAt(lessonId: string, sequence: number): Promise<CanvasAtSequence>;
  command(lessonId: string, command: HistoryCommand): Promise<CommandReceipt<HistoryCommandResult>>;
  newId(): string;
}

export interface Preview {
  /** Steps applied: 0 = before the first step. */
  position: number;
  sequence: number;
  /** The step this position ends on (null at position 0). */
  step: HistoryStep | null;
  /** The version at `sequence`; while it loads, the previous preview's objects (null if none). */
  objects: CanvasObject[] | null;
  loading: boolean;
  /** Set when this preview reopens a submitted attempt (the version it was graded on). */
  attempt?: Attempt | null;
  question?: Question;
}

export interface HistoryView {
  history: CanvasHistory | null;
  preview: Preview | null;
  undoReview: { author: "learner" | "tutor"; plan: UndoPreview } | null;
  busy: boolean;
  error: string | null;
}

export class HistoryStore {
  private view: HistoryView = { history: null, preview: null, undoReview: null, busy: false, error: null };
  private listeners = new Set<(v: HistoryView) => void>();
  private loading: Promise<void> | null = null;
  private again = false;
  private cache = new Map<number, CanvasObject[]>();

  constructor(
    readonly lessonId: string,
    private readonly transport: HistoryTransport,
    /** Wait for this client's queued canvas edits (CanvasSync.idle). */
    private readonly settled: () => Promise<void> = async () => {},
    /** Apply committed objects from an undo/redo receipt to the live canvas at once. */
    private readonly adopt: (objects: CanvasObject[]) => void = () => {},
    private readonly pendingGesture: () => string | undefined = () => undefined,
  ) {}

  get state(): HistoryView {
    return this.view;
  }

  subscribe(fn: (v: HistoryView) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<HistoryView>): void {
    this.view = { ...this.view, ...patch };
    for (const fn of this.listeners) fn(this.view);
  }

  get steps(): HistoryStep[] {
    return this.view.history?.steps ?? [];
  }

  get canUndo(): boolean {
    return !!this.view.history?.undo && !this.view.busy && !this.view.undoReview;
  }

  get canRedo(): boolean {
    return !!this.view.history?.redo && !this.view.busy && !this.view.undoReview;
  }

  /** The live canvas has its own stop after the last historical step. */
  get position(): number {
    return this.view.preview?.position ?? this.steps.length + 1;
  }

  // ------------------------------------------------------------ loading

  /** Fetch history; concurrent calls coalesce into one more fetch after the current one. */
  refresh(): Promise<void> {
    if (this.loading) {
      this.again = true;
      return this.loading;
    }
    this.loading = (async () => {
      do {
        this.again = false;
        try {
          const history = await this.transport.history(this.lessonId);
          this.set({ history });
        } catch {
          /* keep the last history; the next sequence change retries */
        }
      } while (this.again);
    })().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** The live canvas reached `sequence`: refresh when history is behind. */
  noteSequence(sequence: number): void {
    const known = this.view.history?.latestSequence ?? -1;
    if (sequence > known) void this.refresh();
  }

  // ------------------------------------------------------------ scrubbing

  /** Preview the canvas after `position` steps. */
  async scrubTo(position: number): Promise<void> {
    const steps = this.steps;
    const p = Math.max(0, Math.round(position));
    if (!steps.length || p > steps.length) return this.returnToLive();
    const step = p === 0 ? null : steps[p - 1]!;
    const sequence = step ? step.sequence : steps.reduce((earliest, s) => Math.min(earliest, s.firstSequence), Infinity) - 1;
    return this.load(p, sequence, step, null);
  }

  /**
   * Preview the canvas exactly as it was at a lesson sequence — e.g. a
   * submitted attempt's `canvasSequence`. The scrubber shows the last step at
   * or before it. Read-only like any preview, even when nothing changed since.
   */
  async showVersion(sequence: number, attempt: Attempt | null = null): Promise<void> {
    if (!this.view.history) await this.refresh();
    const steps = this.steps;
    let p = 0;
    while (p < steps.length && steps[p]!.sequence <= sequence) p++;
    return this.load(p, sequence, p === 0 ? null : steps[p - 1]!, attempt);
  }

  private async load(p: number, sequence: number, step: HistoryStep | null, attempt: Attempt | null): Promise<void> {
    const cached = attempt ? null : this.cache.get(sequence) ?? null;
    // While a version loads keep showing the last one, so scrubbing doesn't flash an empty canvas.
    this.set({ preview: { position: p, sequence, step, objects: cached ?? (attempt ? null : this.view.preview?.objects ?? null), loading: !cached, attempt }, undoReview: null, error: null });
    if (cached) return;
    try {
      const at = attempt
        ? await this.transport.attempt(this.lessonId, attempt.id)
        : { ...(await this.transport.canvasAt(this.lessonId, sequence)), question: undefined };
      this.cache.set(sequence, at.objects);
      // Only if the learner is still looking at this position.
      if (this.view.preview?.sequence === sequence && this.view.preview.attempt?.id === attempt?.id) this.set({ preview: { ...this.view.preview, objects: at.objects, question: at.question, loading: false } });
    } catch {
      if (this.view.preview?.sequence === sequence && this.view.preview.attempt?.id === attempt?.id) this.set({ preview: null, error: "Couldn't load that version of the canvas." });
    }
  }

  scrubBy(delta: number): Promise<void> {
    return this.scrubTo(this.position + delta);
  }

  returnToLive(): void {
    if (this.view.preview || this.view.undoReview) this.set({ preview: null, undoReview: null });
  }

  // ------------------------------------------------------------ undo / redo

  undo(): Promise<boolean> {
    return this.send("canvas.undo");
  }

  redo(): Promise<boolean> {
    return this.send("canvas.redo");
  }

  async reviewTutorUndo(): Promise<void> {
    const { preview, busy } = this.view;
    const step = preview?.step;
    if (busy || preview?.attempt || preview?.loading || step?.author !== "tutor" || step.action !== "edit") return;
    this.set({ busy: true, error: null });
    try {
      await this.settled();
      const plan = await this.transport.tutorUndoPreview(this.lessonId, step.gestureId);
      if (this.view.preview === preview) this.set({ undoReview: { author: "tutor", plan } });
    } catch (err) {
      if (this.view.preview === preview) this.set({ error: (err as Error).message });
    } finally {
      this.set({ busy: false });
    }
  }

  cancelUndoReview(): void {
    this.set({ undoReview: null });
  }

  async confirmUndoReview(): Promise<void> {
    const { undoReview, busy } = this.view;
    if (!undoReview || busy) return;
    const { author, plan } = undoReview;
    this.set({ busy: true, error: null });
    try {
      await this.settled();
      await this.sendCommand({
        commandId: this.transport.newId(), kind: author === "tutor" ? "canvas.undo_tutor" : "canvas.confirm_undo",
        gestureId: plan.gestureId, previewToken: plan.previewToken,
      });
      if (this.view.undoReview === undoReview) this.returnToLive();
    } catch (err) {
      if (this.view.undoReview === undoReview) {
        this.set({ undoReview: null, error: (err as Error).message });
      }
    } finally {
      await this.refresh();
      this.set({ busy: false });
    }
  }

  private async send(kind: "canvas.undo" | "canvas.redo"): Promise<boolean> {
    if (this.view.busy || this.view.preview?.attempt || this.view.undoReview) return false;
    const target = kind === "canvas.undo" ? this.pendingGesture() ?? this.view.history?.undo?.gestureId : this.view.history?.redo?.gestureId;
    this.set({ busy: true, error: null, preview: null });
    try {
      await this.settled();
      if (!target) return false;
      const command: HistoryCommand = { commandId: this.transport.newId(), kind, expectedGestureId: target };
      await this.sendCommand(command);
      await this.refresh();
      return true;
    } catch (err) {
      const e = err as HttpError;
      if (kind === "canvas.undo" && e.code === "history_conflict" && e.undoPreview && !this.view.preview) {
        this.set({ undoReview: { author: "learner", plan: e.undoPreview } });
      } else {
        const what = kind === "canvas.undo" ? "undo" : "redo";
        this.set({
          error:
            e.code === "history_moved"
              ? `The canvas changed — press ${what === "undo" ? "Undo" : "Redo"} again.`
              : e.code === "history_conflict"
                ? `${e.message} Nothing was changed.`
                : e.status
                  ? e.message
                  : `Couldn't ${what} — the host is unreachable.`,
        });
      }
      await this.refresh();
      return false;
    } finally {
      this.set({ busy: false });
    }
  }

  private async sendCommand(command: HistoryCommand): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      try {
        const receipt = await this.transport.command(this.lessonId, command);
        this.adopt(receipt.result.objects);
        return;
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 0;
        if ((status === 0 || status >= 500) && attempt < 2) continue; // same command ID: applied once
        throw err;
      }
    }
  }

  clearError(): void {
    if (this.view.error) this.set({ error: null });
  }
}
