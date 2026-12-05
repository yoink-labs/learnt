/** A real host on an ephemeral loopback port, driven over HTTP and WebSocket like a browser would. */
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest, type OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { LessonSnapshot, ServerFrame } from "@learnt/protocol";
import type { TutorAdapter } from "@learnt/bridge";
import { WebSocket } from "ws";
import { afterEach, expect } from "vitest";
import type { WorkClock } from "../src/workPause.ts";
import { createHost, type Host } from "../src/app.ts";
import { makeSettings, type Settings } from "../src/config.ts";
import type { Check } from "../src/protocol.ts";
import { FakeAdapter } from "./fakes.ts";

export const cid = () => `cmd_${randomUUID().replaceAll("-", "")}`;

export function expectValid(check: Check, value: unknown): void {
  expect(check(value, "value")).toBeNull();
}

// ---------------------------------------------------------------- temp dirs

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "learnt-test-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---------------------------------------------------------------- HTTP

export interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json(): any;
}

export function rawRequest(
  port: number,
  method: string,
  path: string,
  headers: OutgoingHttpHeaders | string[],
  body?: string,
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers, setHost: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: () => JSON.parse(text) });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

// ---------------------------------------------------------------- WebSocket

export class WsRejected extends Error {
  constructor(readonly status: number) {
    super(`WebSocket handshake rejected with ${status}`);
  }
}

export class WsClient {
  private frames: ServerFrame[] = [];
  private waiters: Array<(f: ServerFrame) => void> = [];
  readonly closed: Promise<number>;

  constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => {
      const frame = JSON.parse(String(data)) as ServerFrame;
      const waiter = this.waiters.shift();
      if (waiter) waiter(frame);
      else this.frames.push(frame);
    });
    this.closed = new Promise((resolve) => ws.on("close", (code) => resolve(code)));
  }

  send(frame: unknown): void {
    this.ws.send(JSON.stringify(frame));
  }

  next(timeoutMs = 3000): Promise<ServerFrame> {
    const queued = this.frames.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no frame")), timeoutMs);
      this.waiters.push((f) => {
        clearTimeout(timer);
        resolve(f);
      });
    });
  }

  /** Send subscribe and collect frames up to subscribed/reset/error. */
  async subscribe(lessonId: string, afterSequence: number): Promise<ServerFrame[]> {
    this.send({ kind: "subscribe", lessonId, afterSequence });
    const frames: ServerFrame[] = [];
    for (;;) {
      const frame = await this.next();
      frames.push(frame);
      if (frame.kind === "subscribed" || frame.kind === "reset" || frame.kind === "error") return frames;
    }
  }

  async close(): Promise<void> {
    this.ws.close();
    await this.closed;
  }
}

// ---------------------------------------------------------------- running host

export class Running {
  readonly origin: string;

  constructor(
    readonly host: Host,
    readonly port: number,
    readonly adapter: TutorAdapter,
    public cookie: string | null,
  ) {
    this.origin = `http://127.0.0.1:${port}`;
  }

  get fake(): FakeAdapter {
    return this.adapter as FakeAdapter;
  }

  request(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Res> {
    const headers: Record<string, string> = { host: `127.0.0.1:${this.port}` };
    if (this.cookie) headers.cookie = `learnt_session=${this.cookie}`;
    let body: string | undefined;
    if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      headers["content-type"] = "application/json";
    }
    return rawRequest(this.port, method, path, { ...headers, ...opts.headers }, body);
  }

  get(path: string, headers?: Record<string, string>): Promise<Res> {
    return this.request("GET", path, { headers });
  }

  /** POST with the loopback Origin, as the browser sends it. */
  post(path: string, body: unknown): Promise<Res> {
    return this.request("POST", path, { body, headers: { origin: this.origin } });
  }

  async signIn(): Promise<Res> {
    const token = this.host.auth.issueBootstrap();
    const r = await this.get(`/auth/bootstrap?token=${token}`);
    expect(r.status).toBe(303);
    this.cookie = /learnt_session=([^;]+)/.exec(String(r.headers["set-cookie"]))![1]!;
    return r;
  }

  async createLesson(title = "Spinning wheels", commandId = cid()): Promise<string> {
    const r = await this.post("/api/v1/lessons", { commandId, title });
    expect([200, 201]).toContain(r.status);
    return r.json().lessonId;
  }

  send(lessonId: string, text: string, commandId = cid()): Promise<Res> {
    return this.post(`/api/v1/lessons/${lessonId}/commands`, { commandId, kind: "message.send", text });
  }

  async snapshot(lessonId: string): Promise<LessonSnapshot> {
    const r = await this.get(`/api/v1/lessons/${lessonId}/snapshot`);
    expect(r.status, r.text).toBe(200);
    return r.json();
  }

  async waitSettled(lessonId: string, timeoutMs = 3000): Promise<LessonSnapshot> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const snap = await this.snapshot(lessonId);
      if (snap.turns.every((t) => t.status !== "streaming")) return snap;
      if (Date.now() > deadline) throw new Error(`turn still streaming: ${JSON.stringify(snap.turns)}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  /** Open the event socket. Rejects with WsRejected when the handshake is refused. */
  connect(headers: Record<string, string | undefined> = { origin: this.origin }, address = "127.0.0.1"): Promise<WsClient> {
    const all: Record<string, string> = {};
    if (this.cookie) all.cookie = `learnt_session=${this.cookie}`;
    for (const [k, v] of Object.entries(headers)) if (v !== undefined) all[k] = v;
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://${address}:${this.port}/api/v1/events`, { headers: all });
      const client = new WsClient(ws);
      ws.once("unexpected-response", (_req, res) => {
        reject(new WsRejected(res.statusCode ?? 0));
        ws.terminate();
      });
      ws.once("error", reject);
      ws.once("open", () => resolve(client));
    });
  }

  stop(): Promise<void> {
    return this.host.close();
  }
}

export interface StartOptions extends Partial<Settings> {
  adapter?: string;
  tutor?: TutorAdapter | null;
  openTimeoutMs?: number;
  idleTimeoutMs?: number;
  practiceSelectionTimeoutMs?: number;
  workClock?: WorkClock;
  codeTimeoutMs?: number;
  signedIn?: boolean;
  cookie?: string | null;
}

/** Start a host on the given library folder. Stopped automatically after each test; call stop() to restart early. */
export async function startHost(dataDir: string, opts: StartOptions = {}): Promise<Running> {
  const { tutor, signedIn = true, cookie = null, openTimeoutMs, idleTimeoutMs,
    practiceSelectionTimeoutMs, workClock, codeTimeoutMs, ...overrides } = opts;
  const adapter = tutor === null ? undefined : (tutor ?? new FakeAdapter());
  const host = createHost(makeSettings({ dataDir, port: 0, webDist: null, ...overrides }), {
    adapter, openTimeoutMs, idleTimeoutMs, practiceSelectionTimeoutMs, workClock, codeTimeoutMs,
  });
  const port = await host.listen();
  let stopped = false;
  const running = new Running(host, port, host.adapter, cookie);
  const stop = running.stop.bind(running);
  running.stop = async () => {
    if (stopped) return;
    stopped = true;
    await stop();
  };
  cleanups.push(() => running.stop());
  if (cookie === null && signedIn) await running.signIn();
  return running;
}
