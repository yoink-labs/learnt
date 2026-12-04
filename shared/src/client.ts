/**
 * Client-side host access shared by web and the native Mac client: the versioned HTTP API, the
 * snapshot + event-stream loop for one lesson, and retry-safe command IDs. Framework-free: no React,
 * no DOM. Each client supplies fetch/WebSocket and how it authenticates (cookie or bearer token).
 */
import {
  API_PREFIX,
  type ApiError,
  type CommandReceipt,
  type CreateLessonResult,
  type Lesson,
  type LessonCommand,
  type LessonSnapshot,
  type ServerFrame,
  type SessionInfo,
} from "./host.ts";
import { applyFrame, fromSnapshot, type LessonViewState } from "./reconcile.ts";

// ---------------------------------------------------------------- HTTP

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface TutorInfo {
  adapter: string;
  readiness: { ready: boolean; detail: string | null };
  models: { id: string; label: string; demo: boolean }[];
}

export interface HostApiOptions {
  /** Origin of the host, e.g. "http://127.0.0.1:8765"; "" for same-origin (web). */
  baseUrl?: string;
  /** Extra headers per request, e.g. the native client's Authorization. */
  headers?: () => Record<string, string>;
  /** Fetch credentials mode; web uses "same-origin" for its cookie. */
  credentials?: "omit" | "same-origin" | "include";
  fetch?: typeof fetch;
}

export type HostApi = ReturnType<typeof createHostApi>;

export function createHostApi(opts: HostApiOptions = {}) {
  const base = `${opts.baseUrl ?? ""}${API_PREFIX}`;
  const doFetch = opts.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));

  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        ...(opts.credentials ? { credentials: opts.credentials } : {}),
        ...init,
        headers: { "content-type": "application/json", ...opts.headers?.(), ...(init?.headers as Record<string, string>) },
      });
    } catch {
      throw new HttpError(0, "network", "Can't reach the learnt host.");
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as ApiError | null;
      throw new HttpError(res.status, body?.error?.code ?? "http_error", body?.error?.message ?? res.statusText);
    }
    return (await res.json()) as T;
  }

  return {
    session: () => call<SessionInfo>("/session"),
    tutor: () => call<TutorInfo>("/tutor"),
    lessons: () => call<{ lessons: Lesson[] }>("/lessons"),
    createLesson: (title: string, commandId = newCommandId()) =>
      call<CommandReceipt<CreateLessonResult>>("/lessons", {
        method: "POST",
        body: JSON.stringify({ commandId, title }),
      }),
    snapshot: (lessonId: string) => call<LessonSnapshot>(`/lessons/${encodeURIComponent(lessonId)}/snapshot`),
    command: <R>(lessonId: string, command: LessonCommand) =>
      call<CommandReceipt<R>>(`/lessons/${encodeURIComponent(lessonId)}/commands`, {
        method: "POST",
        body: JSON.stringify(command),
      }),
  };
}

// ---------------------------------------------------------------- command IDs

/** A unique client command ID. Uses crypto.randomUUID where the runtime has it (not Hermes). */
export function newCommandId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `cmd_${c.randomUUID()}`;
  const rand = () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0");
  return `cmd_${Date.now().toString(16)}${rand()}${rand()}${rand()}`;
}

/** A learner message the host may or may not have received yet. */
export interface PendingSend {
  commandId: string;
  text: string;
}

/** The command ID for sending `text`: reuse the pending one when retrying the same text, so the host applies it once. */
export function sendCommandId(pending: PendingSend | null, text: string, mint: () => string = newCommandId): string {
  return pending && pending.text === text ? pending.commandId : mint();
}

/**
 * After a failed send, keep the pending command (and its ID) for a retry only if the host may not
 * have received it: a network error or a server error. A 4xx was a definite rejection.
 */
export function keepPendingAfter(error: unknown): boolean {
  const status = error instanceof HttpError ? error.status : 0;
  return !(status >= 400 && status < 500);
}

/** Human message for a failed send. */
export function sendErrorMessage(error: unknown): string {
  if (error instanceof HttpError && error.code === "turn_in_progress") return "The tutor is still replying. Stop it or wait.";
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------- lesson feed

/** The subset of the WebSocket API the feed needs (browser WebSocket and React Native's both fit). */
/* eslint-disable @typescript-eslint/no-explicit-any -- handler events differ per platform; read as { data } / { code } */
export interface SocketLike {
  onopen: ((ev: any) => void) | null;
  onmessage: ((ev: any) => void) | null;
  onclose: ((ev: any) => void) | null;
  send(data: string): void;
  close(): void;
}

export type Connection = "connecting" | "live" | "reconnecting";

export interface LessonFeedState {
  state: LessonViewState | null;
  error: string | null;
  connection: Connection;
}

export interface LessonFeedOptions {
  lessonId: string;
  loadSnapshot: (lessonId: string) => Promise<LessonSnapshot>;
  openSocket: () => SocketLike;
  onChange: (feed: LessonFeedState) => void;
  /** Close code meaning "signed out"; the feed stops and reports `signedOutMessage`. */
  signedOutMessage?: string;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export const SIGNED_OUT_CLOSE = 4401;

/**
 * Snapshot + event stream for one lesson. Loads the snapshot, subscribes from its sequence, applies
 * replayed and live frames in order, reconnects with backoff, and reloads the snapshot if a gap or
 * reset is reported. Returns a function that stops the feed.
 */
export function openLessonFeed(opts: LessonFeedOptions): () => void {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let current: LessonFeedState = { state: null, error: null, connection: "connecting" };
  let stopped = false;
  /** Bumped on each (re)load; callbacks from an older generation are ignored. */
  let generation = 0;
  let ws: SocketLike | null = null;
  let retry: unknown = null;

  const emit = (patch: Partial<LessonFeedState>) => {
    current = { ...current, ...patch };
    opts.onChange(current);
  };

  const connect = (gen: number, attempt: number) => {
    if (stopped || gen !== generation) return;
    const socket = opts.openSocket();
    ws = socket;
    socket.onopen = () => {
      if (stopped || gen !== generation) return;
      attempt = 0;
      socket.send(JSON.stringify({ kind: "subscribe", lessonId: opts.lessonId, afterSequence: current.state?.sequence ?? 0 }));
    };
    socket.onmessage = (msg: { data: unknown }) => {
      if (stopped || gen !== generation) return;
      let frame: ServerFrame;
      try {
        frame = JSON.parse(String(msg.data)) as ServerFrame;
      } catch {
        return;
      }
      if (frame.kind === "subscribed") emit({ connection: "live" });
      const prev = current.state;
      if (!prev) return;
      const next = applyFrame(prev, frame);
      if (next !== prev) emit({ state: next });
      if (next.needsSnapshot) load();
    };
    socket.onclose = (ev: { code: number }) => {
      if (stopped || gen !== generation) return;
      if (ev.code === SIGNED_OUT_CLOSE) {
        emit({ error: opts.signedOutMessage ?? "Session expired — reopen learnt from its launcher." });
        return;
      }
      emit({ connection: "reconnecting" });
      retry = setTimer(() => connect(gen, attempt + 1), Math.min(5000, 250 * 2 ** attempt));
    };
  };

  function load() {
    const gen = ++generation;
    if (retry !== null) clearTimer(retry);
    retry = null;
    ws?.close();
    ws = null;
    opts
      .loadSnapshot(opts.lessonId)
      .then((snap) => {
        if (stopped || gen !== generation) return;
        emit({ state: fromSnapshot(snap), error: null });
        connect(gen, 0);
      })
      .catch((err: Error) => {
        if (!stopped && gen === generation) emit({ error: err.message });
      });
  }

  load();
  return () => {
    stopped = true;
    if (retry !== null) clearTimer(retry);
    ws?.close();
  };
}
