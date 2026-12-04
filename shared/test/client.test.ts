import { describe, expect, it } from "vitest";
import {
  createHostApi,
  HttpError,
  newCommandId,
  openLessonFeed,
  type LessonFeedState,
  type SocketLike,
} from "../src/client.ts";
import { Intents, CommandIds, errorText } from "../src/chat.ts";
import type { LessonEvent, LessonSnapshot, Message, ServerFrame, Turn } from "../src/host.ts";

const LESSON = "lsn_1";
const at = "2026-12-04T12:00:00Z";

function snapshot(latestSequence: number, messages: Message[] = [], turns: Turn[] = []): LessonSnapshot {
  return {
    schemaVersion: 1,
    lesson: { id: LESSON, title: "Wheels", createdAt: at, updatedAt: at, latestSequence },
    latestSequence,
    turns,
    messages,
    objects: [],
  };
}

const turn = (status: Turn["status"]): Turn => ({
  id: "trn_1", lessonId: LESSON, status, learnerMessageId: "msg_1", adapter: "demo", model: null, createdAt: at, completedAt: null,
});
const msg = (id: string, author: Message["author"], text: string): Message => ({
  id, lessonId: LESSON, turnId: "trn_1", author, text, createdAt: at,
});
const ev = (sequence: number, type: LessonEvent["type"], result: unknown): ServerFrame =>
  ({ kind: "event", event: { schemaVersion: 1, sequence, type, lessonId: LESSON, commandId: null, result } }) as ServerFrame;

class FakeSocket implements SocketLike {
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  sent: unknown[] = [];
  closed = false;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.({});
  }
  frame(f: ServerFrame) {
    this.onmessage?.({ data: JSON.stringify(f) });
  }
  drop(code = 1006) {
    this.onclose?.({ code });
  }
}

function harness(snapshots: LessonSnapshot[]) {
  const sockets: FakeSocket[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const states: LessonFeedState[] = [];
  let loads = 0;
  const stop = openLessonFeed({
    lessonId: LESSON,
    loadSnapshot: async () => snapshots[Math.min(loads++, snapshots.length - 1)]!,
    openSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    onChange: (s) => states.push(s),
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    clearTimer: () => {},
  });
  return { sockets, timers, states, stop, last: () => states.at(-1)!, loads: () => loads };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("lesson feed", () => {
  it("subscribes from the snapshot sequence and replaces streamed text with the committed message", async () => {
    const h = harness([snapshot(1)]);
    await tick();
    expect(h.last().state?.sequence).toBe(1);
    const ws = h.sockets[0]!;
    ws.open();
    expect(ws.sent).toEqual([{ kind: "subscribe", lessonId: LESSON, afterSequence: 1 }]);
    ws.frame({ kind: "subscribed", lessonId: LESSON, latestSequence: 1 });
    expect(h.last().connection).toBe("live");

    ws.frame(ev(2, "message.committed", { message: msg("msg_1", "learner", "why?") }));
    ws.frame(ev(3, "turn.started", { turn: turn("streaming") }));
    ws.frame({ kind: "delta", lessonId: LESSON, turnId: "trn_1", index: 1, text: "Because" });
    expect(h.last().state?.provisional.trn_1?.text).toBe("Because");
    ws.frame(ev(4, "turn.completed", { turn: turn("completed"), message: msg("msg_2", "tutor", "Because momentum.") }));
    const state = h.last().state!;
    expect(state.provisional).toEqual({});
    expect(state.messages.map((m) => m.text)).toEqual(["why?", "Because momentum."]);
    // A replayed (already applied) event changes nothing.
    const before = h.states.length;
    ws.frame(ev(4, "turn.completed", { turn: turn("completed"), message: msg("msg_2", "tutor", "Because momentum.") }));
    expect(h.states.length).toBe(before);
    h.stop();
  });

  it("reconnects with backoff and resubscribes from the last applied sequence", async () => {
    const h = harness([snapshot(1)]);
    await tick();
    h.sockets[0]!.open();
    h.sockets[0]!.frame(ev(2, "message.committed", { message: msg("msg_1", "learner", "q") }));
    h.sockets[0]!.drop();
    expect(h.last().connection).toBe("reconnecting");
    expect(h.timers.map((t) => t.ms)).toEqual([250]);
    h.timers[0]!.fn();
    h.sockets[1]!.drop();
    expect(h.timers.map((t) => t.ms)).toEqual([250, 500]);
    h.timers[1]!.fn();
    h.sockets[2]!.open();
    expect(h.sockets[2]!.sent).toEqual([{ kind: "subscribe", lessonId: LESSON, afterSequence: 2 }]);
    h.stop();
  });

  it("reloads the snapshot on a gap or reset", async () => {
    const h = harness([snapshot(1), snapshot(5)]);
    await tick();
    h.sockets[0]!.open();
    h.sockets[0]!.frame(ev(3, "message.committed", { message: msg("msg_1", "learner", "q") })); // gap: 2 missing
    expect(h.sockets[0]!.closed).toBe(true);
    await tick();
    expect(h.loads()).toBe(2);
    expect(h.last().state?.sequence).toBe(5);
    expect(h.last().state?.needsSnapshot).toBe(false);
    h.sockets[1]!.open();
    expect(h.sockets[1]!.sent).toEqual([{ kind: "subscribe", lessonId: LESSON, afterSequence: 5 }]);
    // The old socket's late close is ignored.
    h.sockets[0]!.drop();
    expect(h.timers).toEqual([]);
    h.sockets[1]!.frame({ kind: "reset", lessonId: LESSON, reason: "ahead_of_host" });
    await tick();
    expect(h.loads()).toBe(3);
    h.stop();
  });

  it("stops on a signed-out close and reports it", async () => {
    const h = harness([snapshot(1)]);
    await tick();
    h.sockets[0]!.drop(4401);
    expect(h.last().error).toMatch(/Session expired/);
    expect(h.timers).toEqual([]);
  });

  it("uses the same sign-out message if snapshot authorization fails before the socket opens", async () => {
    let state: LessonFeedState | undefined;
    const stop = openLessonFeed({
      lessonId: LESSON,
      loadSnapshot: async () => { throw new HttpError(401, "unauthorized", "Sign in"); },
      openSocket: () => { throw new Error("Unexpected connection"); },
      signedOutMessage: "Pair again",
      onChange: (next) => { state = next; },
    });
    await tick();
    expect(state?.error).toBe("Pair again");
    stop();
  });

  it("retries a failed snapshot load, reports not-found, and ignores events after stop", async () => {
    let calls = 0;
    const timers: Array<() => void> = [];
    const seen: LessonFeedState[] = [];
    openLessonFeed({
      lessonId: LESSON,
      loadSnapshot: async () => {
        if (++calls === 1) throw new HttpError(0, "network", "down");
        return snapshot(1);
      },
      openSocket: () => new FakeSocket(),
      onChange: (s) => seen.push(s),
      setTimer: (fn) => timers.push(fn),
      clearTimer: () => {},
    });
    await tick();
    expect(seen.at(-1)?.connection).toBe("reconnecting");
    timers[0]!();
    await tick();
    expect(seen.at(-1)?.state?.sequence).toBe(1);

    const states: LessonFeedState[] = [];
    openLessonFeed({
      lessonId: LESSON,
      loadSnapshot: () => Promise.reject(new HttpError(404, "not_found", "Unknown lesson")),
      openSocket: () => new FakeSocket(),
      onChange: (s) => states.push(s),
    });
    await tick();
    expect(states.at(-1)?.error).toBe("Unknown lesson");

    const h = harness([snapshot(1)]);
    await tick();
    h.stop();
    expect(h.sockets[0]!.closed).toBe(true);
    h.sockets[0]!.open();
    expect(h.sockets[0]!.sent).toEqual([]);
    const n = h.states.length;
    h.sockets[0]!.frame(ev(2, "message.committed", { message: msg("msg_1", "learner", "q") }));
    h.sockets[0]!.drop();
    expect(h.states.length).toBe(n);
    expect(h.timers).toEqual([]);
  });
});

describe("retry-safe intents", () => {
  it("reuses the command ID after a network failure and mints a new one after a rejection", async () => {
    let n = 0;
    const intents = new Intents(new CommandIds(() => `cmd_${++n}`));
    const seen: string[] = [];
    await expect(intents.once("send:hi", async (id) => { seen.push(id); throw new HttpError(0, "network", "down"); })).rejects.toThrow();
    await expect(intents.once("send:hi", async (id) => { seen.push(id); throw new HttpError(409, "turn_in_progress", "busy"); })).rejects.toThrow();
    expect(await intents.once("send:hi", async (id) => { seen.push(id); })).toBe(true);
    expect(seen).toEqual(["cmd_1", "cmd_1", "cmd_2"]);
    // A double click while in flight runs once.
    let release!: () => void;
    const first = intents.once("stop:t1", () => new Promise<void>((r) => (release = r)));
    expect(intents.busy("stop:t1")).toBe(true);
    expect(await intents.once("stop:t1", async () => {})).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(errorText(new HttpError(0, "network", "x"))).toMatch(/Couldn't reach/);
    expect(errorText(new HttpError(400, "bad_request", "Empty"))).toBe("Empty");
  });

  it("mints unique IDs with or without crypto.randomUUID", () => {
    const ids = new Set(Array.from({ length: 200 }, newCommandId));
    expect(ids.size).toBe(200);
    const saved = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
    try {
      const fallback = new Set(Array.from({ length: 200 }, newCommandId));
      expect(fallback.size).toBe(200);
      for (const id of fallback) expect(id).toMatch(/^cmd_[0-9a-f]{30,}$/);
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: saved, configurable: true });
    }
  });
});

describe("host api", () => {
  it("prefixes the base URL, adds auth headers and maps errors", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const responses = [
      new Response(JSON.stringify({ lessons: [] }), { status: 200 }),
      new Response(JSON.stringify({ error: { code: "unauthorized", message: "Sign in" } }), { status: 401 }),
    ];
    const api = createHostApi({
      baseUrl: "http://127.0.0.1:8765",
      headers: () => ({ authorization: "Bearer t" }),
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return responses.shift()!;
      }) as typeof fetch,
    });
    expect(await api.lessons()).toEqual({ lessons: [] });
    expect(calls[0]!.url).toBe("http://127.0.0.1:8765/api/v1/lessons");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer t");
    expect(calls[0]!.init.credentials).toBeUndefined();
    await expect(api.snapshot("a/b")).rejects.toMatchObject({ status: 401, code: "unauthorized", message: "Sign in" });
    expect(calls[1]!.url).toBe("http://127.0.0.1:8765/api/v1/lessons/a%2Fb/snapshot");

    const down = createHostApi({ fetch: (async () => { throw new TypeError("refused"); }) as typeof fetch });
    await expect(down.session()).rejects.toMatchObject({ status: 0, code: "network" });
  });
});
