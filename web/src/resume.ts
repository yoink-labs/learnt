/**
 * Leave and resume (S05), without React or the DOM so it is testable:
 *  - this browser's client ID (view state is per client and lesson),
 *  - DraftKeeper: the composer draft, mirrored locally at once and saved to
 *    the host after a typing pause, so it survives a closed tab or a host crash,
 *  - transcript anchor capture and restore,
 *  - the Continue card's text.
 */
import { normalizeDraftSelection, sameDraftSelection, type ContinuePreview, type DraftSelection, type LessonDraft, type ReadingState, type ReadingUpdate, type TranscriptAnchor } from "@learnt/protocol";

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Shared with the canvas view state (web/src/canvas/canvasApi.ts), so both are keyed by the same client. */
export const CLIENT_KEY = "learnt:clientId";
const VALID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** One ID per browser profile, kept in localStorage: a closed and reopened tab is the same client. */
export function clientId(storage: KeyValueStore | null, random: () => string = () => crypto.randomUUID()): string {
  const existing = storage?.getItem(CLIENT_KEY);
  if (existing && VALID.test(existing)) return existing;
  const id = `web_${random().replaceAll("-", "")}`;
  try {
    storage?.setItem(CLIENT_KEY, id);
  } catch {
    // Private mode / quota: this tab still works with a per-load ID.
  }
  return id;
}

// ---------------------------------------------------------------- drafts

export type SaveReading = (update: ReadingUpdate, opts: { keepalive: boolean }) => Promise<unknown>;

export interface DraftKeeperOptions {
  lessonId: string;
  clientId: string;
  save: SaveReading;
  storage: KeyValueStore | null;
  now?: () => number;
  delayMs?: number;
  onSent?: (key: string) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * The composer draft for one lesson. Every change goes to localStorage at
 * once (survives a closed tab even while the host is down) and to the host
 * after `delayMs` of quiet (survives a different browser profile, and is what
 * Home's Continue shows). On reopen, the newer of the two wins.
 */
export class DraftKeeper {
  private pending: LessonDraft | null = null;
  private timer: unknown = null;
  private readonly now: () => number;
  private readonly delayMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private lastAt = 0;
  private text = "";
  private range: DraftSelection | null = null;

  constructor(private readonly opts: DraftKeeperOptions) {
    this.now = opts.now ?? Date.now;
    this.delayMs = opts.delayMs ?? 400;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  get key() {
    return `learnt:draft:${this.opts.lessonId}`;
  }

  /** Strictly increasing, so two changes in the same millisecond still order. */
  private stamp(): number {
    this.lastAt = Math.max(this.now(), this.lastAt + 1, (this.readLocal()?.at ?? 0) + 1);
    return this.lastAt;
  }

  private readLocal(): LessonDraft | null {
    try {
      const raw = this.opts.storage?.getItem(this.key);
      if (!raw) return null;
      const v = JSON.parse(raw) as LessonDraft;
      return typeof v.text === "string" && Number.isSafeInteger(v.at) && v.at >= 0
        ? { ...v, selection: normalizeDraftSelection(v.text, v.selection) } : null;
    } catch {
      return null;
    }
  }

  private writeLocal(d: LessonDraft): void {
    try {
      this.opts.storage?.setItem(this.key, JSON.stringify(d));
    } catch {
      // The host copy still saves it.
    }
  }

  /**
   * The draft to show when the lesson opens: the newer of the host's and this
   * browser's copy. A newer local copy (typed while the host was down) is
   * sent to the host.
   */
  restore(host: Pick<ReadingState, "draft" | "draftAt" | "draftSelection"> | null): string {
    const local = this.readLocal();
    const hostAt = host?.draftAt ?? 0;
    if (local && local.at === hostAt && local.text === "" && host?.draft) {
      // A delayed GET can predate the send that cleared this exact revision.
      this.lastAt = hostAt;
      this.text = "";
      this.range = null;
      return this.text;
    }
    if (local && local.at > hostAt) {
      this.text = local.text;
      this.range = local.selection ?? null;
      this.lastAt = Math.max(this.lastAt, local.at);
      this.pending = local;
      void this.flush();
      return local.text;
    }
    this.lastAt = Math.max(this.lastAt, hostAt);
    const text = host?.draft ?? "";
    this.text = text;
    // An older host omits the field. Its matching local mirror may still have the range.
    const selection = host?.draftSelection === undefined && local?.at === hostAt && local.text === text
      ? local.selection : host?.draftSelection;
    this.range = normalizeDraftSelection(text, selection);
    if (host && (local === null || local.text !== text || local.at !== hostAt || !sameDraftSelection(local.selection, this.range))) {
      this.writeLocal({ text, at: hostAt, selection: this.range });
    }
    return text;
  }

  change(text: string, selection?: DraftSelection | null): void {
    this.text = text;
    this.range = normalizeDraftSelection(text, selection);
    const d = { text, at: this.stamp(), selection: this.range };
    this.writeLocal(d);
    this.pending = d;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.flush();
    }, this.delayMs);
  }

  select(text: string, selection: DraftSelection): void {
    const range = normalizeDraftSelection(text, selection);
    // A sibling may have replaced the draft before its storage event reaches this tab.
    const latest = this.readLocal();
    if (latest && (latest.at > this.lastAt || (latest.at === this.lastAt && latest.text !== text))) return;
    if (text === this.text && !sameDraftSelection(this.range, range)) this.change(text, range);
  }

  get selection(): DraftSelection | null {
    return this.range;
  }

  /** Observe a sibling tab's write without echoing it back to the host. */
  sharedDraft(): string | undefined {
    const local = this.readLocal();
    if (!local || local.at < this.lastAt || (local.at === this.lastAt && local.text === this.text && sameDraftSelection(local.selection, this.range))) return;
    this.text = local.text;
    this.range = local.selection ?? null;
    this.lastAt = local.at;
    this.pending = null;
    return local.text;
  }

  get revision(): number {
    return this.lastAt;
  }

  /** Apply a committed send only to the revision that was actually submitted. */
  sent(at: number): string {
    const current = this.readLocal();
    if (current && current.at > at) {
      this.sharedDraft();
      return this.text;
    }
    if (this.lastAt > at) return this.text;
    this.text = "";
    this.range = null;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.pending = null;
    this.lastAt = at;
    this.writeLocal({ text: "", at });
    this.opts.onSent?.(this.key);
    return "";
  }

  /** Save now (on a typing pause, when leaving the lesson, or as the page hides). */
  async flush(opts: { keepalive?: boolean } = {}): Promise<void> {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    const d = this.pending;
    if (!d) return;
    try {
      await this.opts.save({ clientId: this.opts.clientId, draft: d.text, draftAt: d.at, ...(d.selection ? { draftSelection: d.selection } : {}) }, { keepalive: opts.keepalive ?? false });
      if (this.pending === d) this.pending = null;
    } catch {
      // Host unreachable: the local copy stays newer and is resent on the next restore.
    }
  }

  get hasPending(): boolean {
    return this.pending !== null;
  }
}

// ---------------------------------------------------------------- transcript anchor

export interface Viewport {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** A message's top edge in scroll coordinates (0 = top of the transcript). */
export interface MessageTop {
  id: string;
  top: number;
}

/** Within this many pixels of the end, the learner is following the conversation. */
export const AT_END_PX = 40;

export function atEnd(v: Viewport): boolean {
  return v.scrollHeight - v.scrollTop - v.clientHeight < AT_END_PX;
}

/** The message at the top of the view and how far into it the view starts. */
export function captureAnchor(v: Viewport, messages: MessageTop[]): TranscriptAnchor {
  if (atEnd(v)) return { messageId: null, offset: 0, atEnd: true };
  let top: MessageTop | null = null;
  for (const m of messages) {
    if (m.top <= v.scrollTop + 1) top = m;
    else break;
  }
  return top
    ? { messageId: top.id, offset: Math.max(0, Math.round(v.scrollTop - top.top)), atEnd: false }
    : { messageId: null, offset: Math.max(0, Math.round(v.scrollTop)), atEnd: false };
}

/** Where to scroll for a saved anchor. No anchor, or a message that no longer exists: the end. */
export function anchorScrollTop(anchor: TranscriptAnchor | null, v: Pick<Viewport, "scrollHeight" | "clientHeight">, messages: MessageTop[]): number {
  const end = Math.max(0, v.scrollHeight - v.clientHeight);
  if (!anchor || anchor.atEnd) return end;
  if (anchor.messageId === null) return Math.min(end, anchor.offset);
  const m = messages.find((x) => x.id === anchor.messageId);
  return m ? Math.min(end, Math.max(0, m.top + anchor.offset)) : end;
}

export const sameAnchor = (a: TranscriptAnchor | null, b: TranscriptAnchor | null) =>
  a === b || (!!a && !!b && a.messageId === b.messageId && a.offset === b.offset && a.atEnd === b.atEnd);

// ---------------------------------------------------------------- Continue card

export function snippet(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > max * 0.6 ? cut.slice(0, space) : cut}…`;
}

export interface ContinueCard {
  lessonId: string;
  title: string;
  /** "You asked …" */
  asked: string | null;
  /** The tutor's Markdown source, clipped when displayed. */
  answer: string | null;
  /** A state worth knowing before continuing, e.g. an interrupted reply. */
  note: string | null;
  /** This browser's unsent draft, shortened. */
  draft: string | null;
  lastActivityAt: string | null;
}

export function continueCard(p: ContinuePreview): ContinueCard | null {
  if (!p.lesson) return null;
  const note =
    p.lastTurnStatus === "interrupted"
      ? "The last reply was cut off — Retry is waiting."
      : p.lastTurnStatus === "failed"
        ? "The last reply failed — Retry is waiting."
        : p.lastTurnStatus === "streaming"
          ? "The tutor is replying."
          : null;
  return {
    lessonId: p.lesson.id,
    title: p.lesson.title,
    asked: p.lastLearner ? snippet(p.lastLearner.text, 140) : null,
    answer: p.lastTutor?.text ?? null,
    note,
    draft: p.draft.trim() ? snippet(p.draft, 120) : null,
    lastActivityAt: p.lastActivityAt,
  };
}
