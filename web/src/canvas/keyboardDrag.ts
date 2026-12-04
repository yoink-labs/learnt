/**
 * Keyboard equivalent of dragging (PRD Runtime architecture, Web row): arrow
 * keys move the focused object — a ring's center, a candidate mark, any box.
 *
 *  - Arrow = 10 world units, Shift+Arrow = 50, Alt/Option+Arrow = 1.
 *  - Presses on one object coalesce into one move, committed after a short
 *    pause (or when focus moves on), so a keyboard drag is one gesture and
 *    one Undo step, exactly like a mouse drag.
 *  - The pending offset is shown live (intersections follow it) before the
 *    commit, through `onOffset`.
 */
import type { Point } from "@learnt/protocol";

export const NUDGE = 10;
export const NUDGE_FAST = 50;
export const NUDGE_FINE = 1;
export const NUDGE_COMMIT_MS = 450;

const ARROWS: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};

/** The world-space step for a key press, or null when it isn't an arrow key. */
export function nudgeFor(e: { key: string; shiftKey?: boolean; altKey?: boolean }): Point | null {
  const dir = ARROWS[e.key];
  if (!dir) return null;
  const step = e.shiftKey ? NUDGE_FAST : e.altKey ? NUDGE_FINE : NUDGE;
  return { x: dir.x * step, y: dir.y * step };
}

export interface KeyboardDragOptions {
  /** Commit the coalesced move: one gesture, based on the revision the first press saw. */
  commit(objectId: string, offset: Point, gestureId: string, baseRevision: number): void;
  /** Show (or clear, with null) the uncommitted offset of an object. */
  onOffset(objectId: string, offset: Point | null): void;
  newGestureId(): string;
  delayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

interface Session {
  id: string;
  base: number;
  gestureId: string;
  offset: Point;
  timer: unknown;
}

export class KeyboardDrag {
  private session: Session | null = null;

  constructor(private readonly opts: KeyboardDragOptions) {}

  /** The object being moved and its uncommitted offset. */
  get active(): { id: string; offset: Point } | null {
    return this.session ? { id: this.session.id, offset: this.session.offset } : null;
  }

  /** Move `objectId` by `step`. `baseRevision` is read only on the first press of a gesture. */
  nudge(objectId: string, baseRevision: number, step: Point): void {
    if (this.session && this.session.id !== objectId) this.flush();
    const s: Session = this.session ?? { id: objectId, base: baseRevision, gestureId: this.opts.newGestureId(), offset: { x: 0, y: 0 }, timer: null };
    this.clear(s);
    s.offset = { x: s.offset.x + step.x, y: s.offset.y + step.y };
    s.timer = (this.opts.setTimer ?? setTimeout)(() => this.flush(), this.opts.delayMs ?? NUDGE_COMMIT_MS);
    this.session = s;
    this.opts.onOffset(objectId, s.offset);
  }

  /** Commit the pending move now (focus left, another tool, a submit). No-op when idle or back where it started. */
  flush(): void {
    const s = this.session;
    if (!s) return;
    this.clear(s);
    this.session = null;
    if (s.offset.x || s.offset.y) this.opts.commit(s.id, s.offset, s.gestureId, s.base);
    this.opts.onOffset(s.id, null);
  }

  /** Drop the pending move without committing it. */
  cancel(): void {
    const s = this.session;
    if (!s) return;
    this.clear(s);
    this.session = null;
    this.opts.onOffset(s.id, null);
  }

  private clear(s: Session): void {
    if (s.timer !== null) (this.opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)))(s.timer);
    s.timer = null;
  }
}
