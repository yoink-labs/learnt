import { describe, expect, it } from "vitest";
import type { ContinuePreview, Message, ReadingUpdate } from "@learnt/protocol";
import { anchorScrollTop, captureAnchor, clientId, continueCard, DraftKeeper, snippet, type KeyValueStore } from "../resume.ts";

class MemoryStore implements KeyValueStore {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}

/** A keeper with a manual clock, manual timers and a recording (or failing) host. */
function keeper(storage = new MemoryStore(), opts: { failing?: boolean } = {}) {
  let clock = 1000;
  const saves: ReadingUpdate[] = [];
  const keepalive: boolean[] = [];
  const timers: Array<() => void> = [];
  const k = new DraftKeeper({
    lessonId: "lsn_1",
    clientId: "web-a",
    storage,
    now: () => clock,
    save: async (u, o) => {
      if (opts.failing) throw new Error("host down");
      saves.push(u);
      keepalive.push(o.keepalive);
    },
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => timers.splice(0),
  });
  return {
    k,
    storage,
    saves,
    keepalive,
    tick: (ms: number) => (clock += ms),
    fire: async () => {
      for (const fn of timers.splice(0)) fn();
      await Promise.resolve();
    },
  };
}

describe("client ID", () => {
  it("is created once per browser and reused after the tab is closed", () => {
    const storage = new MemoryStore();
    const id = clientId(storage, () => "1234-5678-9abc");
    expect(id).toBe("web_123456789abc");
    expect(storage.getItem("learnt:clientId")).toBe(id); // the same key the canvas view state uses
    expect(clientId(storage, () => "other")).toBe(id);
  });
});

describe("drafts", () => {
  it("mirrors each keystroke locally and saves to the host after a pause", async () => {
    const t = keeper();
    t.k.change("Wh");
    t.k.change("What about drag?");
    expect(JSON.parse(t.storage.getItem("learnt:draft:lsn_1")!).text).toBe("What about drag?");
    expect(t.saves).toEqual([]);
    await t.fire();
    expect(t.saves).toEqual([{ clientId: "web-a", draft: "What about drag?", draftAt: expect.any(Number) }]);
  });

  it("flushes with keepalive when the tab hides or closes", async () => {
    const t = keeper();
    t.k.change("closing the tab now");
    await t.k.flush({ keepalive: true });
    expect(t.saves.map((s) => s.draft)).toEqual(["closing the tab now"]);
    expect(t.keepalive).toEqual([true]);
    await t.k.flush({ keepalive: true }); // nothing pending: no second save
    expect(t.saves).toHaveLength(1);
  });

  it("restores the host's draft after the tab was closed (new page, same browser)", () => {
    const t = keeper();
    expect(t.k.restore({ draft: "saved on the host", draftAt: 5000 })).toBe("saved on the host");
  });

  it("prefers a newer local copy typed while the host was down, and sends it once the host is back", async () => {
    const storage = new MemoryStore();
    const offline = keeper(storage, { failing: true });
    offline.tick(10_000);
    offline.k.change("typed while the host crashed");
    await offline.fire(); // the save fails; the local copy remains

    const reopened = keeper(storage);
    expect(reopened.k.restore({ draft: "older host copy", draftAt: 2000 })).toBe("typed while the host crashed");
    await Promise.resolve();
    expect(reopened.saves.map((s) => s.draft)).toEqual(["typed while the host crashed"]);
  });

  it("a newer host copy (from a send on this client) beats an older local copy and updates local storage", () => {
    const storage = new MemoryStore();
    storage.setItem("learnt:draft:lsn_1", JSON.stringify({ text: "already sent", at: 1000 }));
    expect(keeper(storage).k.restore({ draft: "", draftAt: 9000 })).toBe("");
    // A subsequent offline reload must not resurrect the stale local draft.
    expect(keeper(storage).k.restore(null)).toBe("");
  });

  it("syncs a selection-only edit from offline and keeps it with the winning draft", async () => {
    const storage = new MemoryStore();
    const offline = keeper(storage, { failing: true });
    const initial = { draft: "check the units", draftAt: 1000, draftSelection: { start: 15, end: 15 } };
    offline.k.restore(initial);
    offline.k.select("a replaced draft", { start: 2, end: 7 });
    expect(offline.k.revision).toBe(initial.draftAt);
    const sibling = keeper(storage);
    sibling.k.restore(initial);
    offline.k.select(initial.draft, { start: 10, end: 15 });
    expect(sibling.k.sharedDraft()).toBe(initial.draft);
    expect(sibling.k.selection).toEqual({ start: 10, end: 15 });
    await offline.fire();

    const reopened = keeper(storage);
    expect(reopened.k.restore(initial)).toBe(initial.draft);
    expect(reopened.saves).toEqual([{ clientId: "web-a", draft: initial.draft, draftAt: 1001, draftSelection: { start: 10, end: 15 } }]);
    reopened.k.restore({ draft: "other text", draftAt: 1002 });
    expect(reopened.k.selection).toBeNull();
  });

  it("preserves a sibling tab's edit made before the send receipt arrives, even on the same clock tick", () => {
    const sender = keeper();
    const sibling = keeper(sender.storage);
    sender.k.change("same words");
    const submitted = sender.k.revision;
    sibling.k.change("same words");
    expect(sibling.k.revision).toBeGreaterThan(submitted);
    sender.k.select("same words", { start: 1, end: 4 });
    expect(sender.k.revision).toBe(submitted);
    expect(sender.k.sent(submitted)).toBe("same words");
    expect(sender.k.revision).toBe(sibling.k.revision);
  });

  it("clears the local draft and drops its pending save on receipt", async () => {
    const t = keeper();
    t.k.change("What about drag?");
    t.tick(10);
    t.k.sent(t.k.revision);
    await Promise.resolve();
    expect(t.saves).toEqual([]);
    await t.fire();
    expect(t.saves).toEqual([]);
    expect(JSON.parse(t.storage.getItem("learnt:draft:lsn_1")!).text).toBe("");
    // Stamps only move forward, so the clear is newer than the text it replaces.
    expect(keeper(t.storage).k.restore({ draft: "What about drag?", draftAt: 999 })).toBe("");
  });
});

describe("transcript anchor", () => {
  const tops = [
    { id: "m1", top: 0 },
    { id: "m2", top: 300 },
    { id: "m3", top: 900 },
  ];

  it("records the message at the top of the view and the offset into it", () => {
    expect(captureAnchor({ scrollTop: 420, scrollHeight: 2000, clientHeight: 500 }, tops)).toEqual({ messageId: "m2", offset: 120, atEnd: false });
    expect(captureAnchor({ scrollTop: 0, scrollHeight: 2000, clientHeight: 500 }, tops)).toEqual({ messageId: "m1", offset: 0, atEnd: false });
  });

  it("records following the end of the conversation", () => {
    expect(captureAnchor({ scrollTop: 1480, scrollHeight: 2000, clientHeight: 500 }, tops)).toEqual({ messageId: null, offset: 0, atEnd: true });
  });

  it("restores to the same message even if earlier content changed height", () => {
    const anchor = { messageId: "m2", offset: 120, atEnd: false };
    const taller = tops.map((m) => (m.id === "m1" ? m : { ...m, top: m.top + 50 }));
    expect(anchorScrollTop(anchor, { scrollHeight: 2050, clientHeight: 500 }, taller)).toBe(470);
  });

  it("opens at the end with no anchor, an end anchor, or a message that is gone", () => {
    const v = { scrollHeight: 2000, clientHeight: 500 };
    expect(anchorScrollTop(null, v, tops)).toBe(1500);
    expect(anchorScrollTop({ messageId: null, offset: 0, atEnd: true }, v, tops)).toBe(1500);
    expect(anchorScrollTop({ messageId: "gone", offset: 10, atEnd: false }, v, tops)).toBe(1500);
    expect(anchorScrollTop({ messageId: "m3", offset: 900, atEnd: false }, v, tops)).toBe(1500); // clamped
  });
});

describe("Continue card", () => {
  const msg = (author: Message["author"], text: string): Message => ({ id: `m_${author}`, lessonId: "lsn_1", turnId: "t1", author, text, createdAt: "2026-12-04T10:00:00Z" });
  const preview = (p: Partial<ContinuePreview> = {}): ContinuePreview => ({
    lesson: { id: "lsn_1", title: "Spinning wheels", createdAt: "2026-12-04T09:00:00Z", updatedAt: "2026-12-04T10:00:00Z", latestSequence: 4 },
    lastLearner: msg("learner", "Why does flipping a spinning wheel turn the chair?"),
    lastTutor: msg("tutor", "Angular momentum is conserved.\n\nSo the chair turns the other way."),
    lastTurnStatus: "completed",
    lastActivityAt: "2026-12-04T10:00:00Z",
    draft: "",
    ...p,
  });

  it("is absent in an empty library", () => {
    expect(continueCard(preview({ lesson: null }))).toBeNull();
  });

  it("shows the title, the last exchange and when", () => {
    expect(continueCard(preview())).toEqual({
      lessonId: "lsn_1",
      title: "Spinning wheels",
      asked: "Why does flipping a spinning wheel turn the chair?",
      answer: "Angular momentum is conserved.\n\nSo the chair turns the other way.",
      note: null,
      draft: null,
      lastActivityAt: "2026-12-04T10:00:00Z",
    });
  });

  it("mentions an unsent draft and an interrupted reply", () => {
    const card = continueCard(preview({ draft: "  And if it spins faster?  ", lastTutor: null, lastTurnStatus: "interrupted" }))!;
    expect(card.draft).toBe("And if it spins faster?");
    expect(card.answer).toBeNull();
    expect(card.note).toMatch(/cut off/);
  });

  it("shortens long text at a word boundary", () => {
    const long = "word ".repeat(100);
    const s = snippet(long, 50);
    expect(s.length).toBeLessThanOrEqual(50);
    expect(s.endsWith("…")).toBe(true);
    expect(s).not.toMatch(/wor…$/);
  });
});
