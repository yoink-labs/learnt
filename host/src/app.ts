import { AssetStore, readImage } from "./assets.ts";
/** The host: versioned API, event WebSocket, bootstrap exchange and the built web UI, all on one origin. */
import { closeSync, constants, mkdirSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { isHistoryCommand, isObjectCommand, isObservationCommand, isQuestionCommand, type PairingOffer, type ServerFrame } from "@learnt/protocol";
import type { TutorAdapter } from "@learnt/bridge";
import { WebSocketServer, type WebSocket } from "ws";
import {
  AuthManager,
  bearerToken,
  connectionRoute,
  HostOriginGuard,
  LanGuard,
  loopbackHosts,
  type Principal,
  type Route,
  SESSION_COOKIE,
} from "./auth.ts";
import { EventBus, type Subscriber } from "./bus.ts";
import { CanvasStore, canvasRoute, LEARNER } from "./canvas.ts";
import { dbPath, type Settings } from "./config.ts";
import { Database, lockLibrary } from "./db.ts";
import { deviceName, DeviceStore, lanAddresses, PairingManager } from "./devices.ts";
import {
  InvalidPayload,
  parseClientFrame,
  parseCreateLesson,
  parseLessonCommand,
  pyStrip,
  SCHEMA_VERSION,
} from "./protocol.ts";
import { QuestionStore, questionRoute } from "./questions.ts";
import { ObservationStore, observationRoute } from "./observations.ts";
import { parseClientId, parseReadingUpdate, ReadingStore } from "./reading.ts";
import { CommandRejected, tutorMessageText, Store } from "./store.ts";
import { loadAdapter } from "./tutor.ts";
import { TurnService } from "./turns.ts";

export const API = "/api/v1";
const MAX_BODY = 1024 * 1024;
const TUTOR_TIMEOUT_MS = 5000;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(data), ...headers });
  res.end(data);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", "content-length": Buffer.byteLength(html) });
  res.end(html);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new CommandRejected("bad_request", "Request body too large", 400);
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new CommandRejected("bad_request", "Body must be JSON", 400);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The tutor did not answer ${what}`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export interface Host {
  settings: Settings;
  db: Database;
  store: Store;
  canvas: CanvasStore;
  questions: QuestionStore;
  observations: ObservationStore;
  reading: ReadingStore;
  auth: AuthManager;
  devices: DeviceStore;
  pairing: PairingManager;
  bus: EventBus;
  turns: TurnService;
  adapter: TutorAdapter;
  server: Server;
  /** Base URLs a phone can use: the LAN ones first (with --lan), then http://127.0.0.1:<port>. */
  urls(): string[];
  /** Issue a new pairing code (replacing any previous one). */
  issuePairing(): PairingOffer;
  /** Bind 127.0.0.1 (0.0.0.0 with settings.lan) and resolve with the bound port (settings.port 0 picks a free one). */
  listen(): Promise<number>;
  close(): Promise<void>;
}

interface HostOptions {
  adapter?: TutorAdapter;
  openTimeoutMs?: number;
  idleTimeoutMs?: number;
}

export function createHost(settings: Settings, opts: HostOptions = {}): Host {
  mkdirSync(settings.dataDir, { recursive: true });
  const lock = lockLibrary(settings.dataDir);
  try {
    return createLockedHost(settings, opts, lock);
  } catch (err) {
    lock.close();
    throw err;
  }
}

function createLockedHost(settings: Settings, opts: HostOptions, lock: { close(): void }): Host {
  const db = new Database(dbPath(settings));
  db.migrate();
  const store = new Store(db, settings.adapter);
  const canvas = new CanvasStore(store);
  const assets = new AssetStore(db, settings.dataDir);
  const questions = new QuestionStore(store, canvas);
  const observations = new ObservationStore(store, questions);
  const reading = new ReadingStore(db);
  // A turn left streaming by a previous process can never finish: mark it interrupted.
  const restarted = store.interruptIncompleteTurns();
  if (restarted.length) console.info(`[learnt] marked ${restarted.length} incomplete turn(s) interrupted after restart`);
  const auth = new AuthManager(db, settings.bootstrapTtl, settings.sessionTtl);
  const devices = new DeviceStore(db);
  auth.devices = devices;
  const pairing = new PairingManager(devices, settings.pairingTtl);
  const bus = new EventBus();
  const adapter = opts.adapter ?? loadAdapter(settings.adapter, settings.dataDir);
  const turns = new TurnService(store, bus, adapter, opts.openTimeoutMs, opts.idleTimeoutMs);
  turns.canvas = canvas;
  turns.assets = assets;
  turns.questions = questions;
  turns.observations = observations;
  const guard = new HostOriginGuard(loopbackHosts(settings.port, settings.extraHosts));
  const lanGuard = new LanGuard(settings.port);
  let boundPort = settings.port;
  /** Open event sockets per paired device, closed with 4401 when it is revoked. */
  const deviceSockets = new Map<string, Set<WebSocket>>();

  const requireSession = (req: IncomingMessage, route: Route): Principal => {
    const principal = auth.identify(req, route);
    if (!principal) {
      throw new CommandRejected(
        "unauthorized",
        route === "lan" ? "This device is not paired with this Mac. Pair it again." : "Open learnt from its launcher to sign in.",
        401,
      );
    }
    return principal;
  };

  function urls(): string[] {
    const lan = settings.lan ? lanAddresses().map((ip) => `http://${ip}:${boundPort}`) : [];
    return [...lan, `http://127.0.0.1:${boundPort}`];
  }

  function issuePairing(): PairingOffer {
    const code = pairing.issue();
    const all = urls();
    const link = `learnt://pair?host=${encodeURIComponent(all[0]!)}&code=${encodeURIComponent(code.code)}&fp=${encodeURIComponent(devices.fingerprint)}`;
    return { ...code, fingerprint: devices.fingerprint, hostName: hostname(), urls: all, link };
  }

  // ------------------------------------------------------------ bootstrap

  function bootstrap(res: ServerResponse, url: URL): void {
    const session = auth.redeemBootstrap(url.searchParams.get("token"));
    if (!session) {
      sendHtml(
        res,
        401,
        "<!doctype html><title>learnt</title><p>This sign-in link has expired or was already used. Restart learnt to get a new one.</p>",
      );
      return;
    }
    res.writeHead(303, {
      location: "/",
      "set-cookie": `${SESSION_COOKIE}=${session}; HttpOnly; Max-Age=${Math.trunc(settings.sessionTtl)}; Path=/; SameSite=strict`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-length": 0,
    });
    res.end();
  }

  // ------------------------------------------------------------ native client sign-in

  /** The native Mac client trades its single-use launch token for an in-memory bearer session. */
  function nativeExchange(req: IncomingMessage, res: ServerResponse, method: string): void {
    if (method !== "POST") return sendError(res, 405, "bad_request", "Method not allowed");
    if (req.headers.origin !== undefined) return sendError(res, 403, "forbidden", "Not available to web pages");
    const session = auth.redeemNativeLaunch(bearerToken(req));
    if (!session) return sendError(res, 401, "unauthorized", "This launch token has expired or was already used.");
    return sendJson(res, 200, session, { "cache-control": "no-store" });
  }

  // ------------------------------------------------------------ phone pairing

  /** A phone trades the pairing code shown on the Mac for its own persistent, revocable bearer token. */
  async function pair(req: IncomingMessage, res: ServerResponse, method: string): Promise<void> {
    if (method !== "POST") return sendError(res, 405, "bad_request", "Method not allowed");
    if (req.headers.origin !== undefined) return sendError(res, 403, "forbidden", "Not available to web pages");
    const body = await readJson(req);
    const fields = (typeof body === "object" && body !== null ? body : {}) as { code?: unknown; name?: unknown };
    const name = deviceName(fields.name);
    if (name === null) return sendError(res, 400, "bad_request", "name must be 1–64 characters");
    const result = pairing.redeem(fields.code, name);
    if (!result.ok) {
      return result.reason === "pairing_rate_limited"
        ? sendError(res, 429, "pairing_rate_limited", "Too many wrong codes. Create a new pairing code on the Mac.")
        : sendError(res, 401, "pairing_failed", "That code is wrong, expired or already used. Check the code on the Mac.");
    }
    return sendJson(
      res,
      200,
      { token: result.token, deviceId: result.deviceId, hostId: devices.hostId, fingerprint: devices.fingerprint, hostName: hostname() },
      { "cache-control": "no-store" },
    );
  }

  function revokeDevice(deviceId: string): string | null {
    const revokedAt = devices.revoke(deviceId);
    if (revokedAt) {
      for (const ws of deviceSockets.get(deviceId) ?? []) ws.close(4401, "revoked");
      deviceSockets.delete(deviceId);
    }
    return revokedAt;
  }

  /** Device management: the browser or the Mac app only, never a paired device. */
  function devicesRoute(principal: Principal, res: ServerResponse, method: string, route: string): boolean {
    if (route !== "/devices" && !route.startsWith("/devices/")) return false;
    if (principal.kind === "device") {
      sendError(res, 403, "forbidden", "Paired devices can't manage devices");
      return true;
    }
    if (route === "/devices" && (method === "GET" || method === "HEAD")) {
      sendJson(res, 200, {
        devices: devices.list(),
        pairing: pairing.current(),
        fingerprint: devices.fingerprint,
        lan: { enabled: settings.lan, urls: urls() },
      });
    } else if (route === "/devices/pairing" && method === "POST") {
      sendJson(res, 200, issuePairing(), { "cache-control": "no-store" });
    } else if (route === "/devices/pairing" && method === "DELETE") {
      pairing.cancel();
      sendJson(res, 200, { pairing: null });
    } else if (/^\/devices\/[^/]+$/.test(route) && route !== "/devices/pairing" && method === "DELETE") {
      const id = decodeURIComponent(route.slice("/devices/".length));
      const revokedAt = revokeDevice(id);
      if (!revokedAt) sendError(res, 404, "not_found", "No such paired device");
      else sendJson(res, 200, { id, revokedAt });
    } else {
      sendError(res, 405, "bad_request", "Method not allowed");
    }
    return true;
  }

  // ------------------------------------------------------------ API

  async function api(
    req: IncomingMessage,
    res: ServerResponse,
    method: string,
    path: string,
    query: URLSearchParams,
    connection: Route = "loopback",
  ): Promise<void> {
    const principal = requireSession(req, connection);
    const route = path.slice(API.length);
    const get = method === "GET" || method === "HEAD";
    if (devicesRoute(principal, res, method, route)) return;

    if (route === "/assets" && method === "POST") {
      const bytes = await readImage(req);
      const asset = await assets.import(bytes, req.headers["content-type"]);
      return sendJson(res, 200, asset);
    }
    const assetRoute = /^\/assets\/([a-f0-9]{64})$/.exec(route);
    if (assetRoute && get) {
      const asset = assets.get(assetRoute[1]!);
      const bytes = method === "HEAD" ? undefined : assets.bytes(asset);
      res.writeHead(200, {
        "content-type": asset.mime,
        "content-length": asset.size,
        "x-content-type-options": "nosniff",
        "cache-control": "private, no-store",
        "content-security-policy": "default-src 'none'; sandbox",
        "cross-origin-resource-policy": "same-origin",
      });
      res.end(bytes);
      return;
    }

    if (route === "/health") {
      if (!get) return sendError(res, 405, "bad_request", "Method not allowed");
      return sendJson(res, 200, { ok: true, schemaVersion: SCHEMA_VERSION });
    }
    if (route === "/session" && get) {
      return sendJson(res, 200, {
        authenticated: true,
        schemaVersion: SCHEMA_VERSION,
        adapter: settings.adapter,
        demo: settings.adapter === "demo",
        fingerprint: devices.fingerprint,
        client: principal.kind,
      });
    }
    if (route === "/tutor" && get) {
      try {
        const readiness = await withTimeout(adapter.readiness(), TUTOR_TIMEOUT_MS, "readiness");
        const models = await withTimeout(adapter.catalog(), TUTOR_TIMEOUT_MS, "catalog");
        return sendJson(res, 200, { adapter: settings.adapter, readiness, models });
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return sendJson(res, 200, {
          adapter: settings.adapter,
          readiness: { ready: false, adapter: settings.adapter, provider: null, detail },
          models: [],
        });
      }
    }
    if (route === "/equations" && get) {
      return sendJson(res, 200, { matches: store.findEquations(query.get("q") ?? "") });
    }
    if (route === "/continue" && get) {
      return sendJson(res, 200, reading.continuePreview(parseClientId(query.get("client"))));
    }
    if (route === "/lessons") {
      if (get) {
        return sendJson(res, 200, { lessons: store.listLessons() });
      }
      if (method === "POST") {
        const body = parseCreateLesson(await readJson(req));
        const outcome = store.createLesson(body.commandId, pyStrip(body.title));
        bus.publish(outcome.events);
        return sendJson(res, outcome.fresh ? 201 : 200, outcome.receipt);
      }
    }
    const canvasResult = await canvasRoute(canvas, method, route, query, () => readJson(req));
    if (canvasResult) return sendJson(res, canvasResult.status, canvasResult.body);
    const questionResult = await questionRoute(questions, method, route, () => readJson(req));
    if (questionResult) return sendJson(res, questionResult.status, questionResult.body);
    const observationResult = observationRoute(observations, method, route);
    if (observationResult) return sendJson(res, observationResult.status, observationResult.body);
    const lessonRoute = /^\/lessons\/([^/]+)\/(snapshot|commands|reading|equations)$/.exec(route);
    if (lessonRoute) {
      const lessonId = decodeURIComponent(lessonRoute[1]!);
      if (lessonRoute[2] === "reading") {
        if (get) return sendJson(res, 200, reading.get(lessonId, parseClientId(query.get("client"))));
        if (method === "PUT") return sendJson(res, 200, reading.update(lessonId, parseReadingUpdate(await readJson(req))));
        return sendError(res, 405, "bad_request", "Method not allowed");
      }
      if (lessonRoute[2] === "equations" && get) {
        return sendJson(res, 200, { matches: store.searchEquations(lessonId, query.get("q") ?? "") });
      }
      if (lessonRoute[2] === "snapshot" && get) {
        return sendJson(res, 200, store.snapshot(lessonId));
      }
      if (lessonRoute[2] === "commands" && method === "POST") {
        const cmd = parseLessonCommand(await readJson(req));
        if (isObjectCommand(cmd) || isHistoryCommand(cmd) || cmd.kind === "canvas.keep_reply") {
          // The author is the caller: an HTTP session is the learner.
          const outcome = isHistoryCommand(cmd) ? canvas.applyHistory(lessonId, cmd, LEARNER) : canvas.apply(lessonId, cmd, LEARNER);
          bus.publish(outcome.events); // after commit
          return sendJson(res, 200, outcome.receipt);
        }
        if (isQuestionCommand(cmd)) {
          // An HTTP session is the learner: it can submit and record evidence; question.open is refused (tutor only).
          const outcome = questions.apply(lessonId, cmd, LEARNER);
          bus.publish(outcome.events); // after commit
          return sendJson(res, 200, outcome.receipt);
        }
        if (isObservationCommand(cmd)) {
          // An HTTP session is the learner: it can correct an interpretation; observation.record is refused (tutor only).
          const outcome = observations.apply(lessonId, cmd, LEARNER);
          bus.publish(outcome.events); // after commit
          return sendJson(res, 200, outcome.receipt);
        }
        if (cmd.kind === "message.send") {
          const outcome = store.sendMessage(lessonId, cmd);
          bus.publish(outcome.events); // after commit
          if (outcome.fresh) turns.startTurn(lessonId, String(outcome.receipt.result.turnId), tutorMessageText(cmd.text, cmd.purpose));
          return sendJson(res, 200, outcome.receipt);
        }
        if (cmd.kind === "turn.retry") {
          const outcome = store.retryTurn(lessonId, cmd);
          bus.publish(outcome.events);
          if (outcome.fresh) turns.startTurn(lessonId, String(outcome.receipt.result.turnId), outcome.text);
          return sendJson(res, 200, outcome.receipt);
        }
        const outcome = store.cancelTurn(lessonId, cmd);
        bus.publish(outcome.events);
        if (outcome.fresh && outcome.events.length) turns.cancelTurn(cmd.turnId);
        return sendJson(res, 200, outcome.receipt);
      }
      return sendError(res, 405, "bad_request", "Method not allowed");
    }
    return sendError(res, 404, "not_found", "No such endpoint");
  }

  // ------------------------------------------------------------ web UI (same origin)

  const dist = builtWebRoot(settings.webDist);

  function web(res: ServerResponse, path: string): void {
    if (!dist) {
      if (path === "/") {
        return sendHtml(
          res,
          200,
          "<!doctype html><title>learnt</title><p>The web UI is not built. Run <code>make build</code>, or use <code>make dev</code> for the Vite dev server.</p>",
        );
      }
      return sendError(res, 404, "not_found", "Not found");
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      decoded = "";
    }
    const candidate = resolve(dist, `.${sep}${decoded}`);
    const rel = relative(dist, candidate);
    const inside = rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) && !decoded.includes("\0");
    if (inside && statSafe(candidate)?.isFile()) {
      let real: string;
      try {
        real = realpathSync(candidate);
      } catch {
        real = "";
      }
      if (real.startsWith(dist + sep)) return sendFile(res, real, {});
    }
    return sendFile(res, join(dist, "index.html"), { "cache-control": "no-cache" });
  }

  function sendFile(res: ServerResponse, file: string, headers: Record<string, string>): void {
    // The build can be replaced while the host is running, including its index.
    const real = realpathSync(file);
    if (!dist || !real.startsWith(dist + sep)) return sendError(res, 404, "not_found", "Not found");
    const fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW);
    let data: Buffer;
    try {
      data = readFileSync(fd);
    } finally {
      closeSync(fd);
    }
    res.writeHead(200, {
      "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
      "content-length": data.length,
      ...headers,
    });
    res.end(data);
  }

  // ------------------------------------------------------------ HTTP

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const connection = connectionRoute(req);
    if (connection === "lan") {
      // Only reachable with --lan: paired devices only (see LanGuard).
      const refused = lanGuard.check(req, false);
      if (refused) return sendError(res, refused.status, refused.status === 401 ? "unauthorized" : refused.status === 404 ? "not_found" : "forbidden", refused.reason);
    } else {
      // POST /auth/pair needs no Origin (a phone sends none; it refuses any Origin itself).
      let pairRoute = false;
      try {
        pairRoute = new URL(req.url ?? "/", "http://127.0.0.1").pathname === `${API}/auth/pair`;
      } catch {
        pairRoute = false;
      }
      const reason = guard.check(req, false, pairRoute);
      if (reason) return sendError(res, 403, "forbidden", reason);
    }
    const method = req.method ?? "GET";
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      return sendError(res, 400, "bad_request", "Malformed request target");
    }
    const path = url.pathname;
    try {
      if (connection === "lan") {
        if (path === `${API}/auth/pair`) return await pair(req, res, method);
        return await api(req, res, method, path, url.searchParams, "lan");
      }
      if (path === "/auth/bootstrap" && method === "GET") return bootstrap(res, url);
      if (path === `${API}/auth/native`) return nativeExchange(req, res, method);
      if (path === `${API}/auth/pair`) return await pair(req, res, method);
      if (path === API || path.startsWith(`${API}/`)) return await api(req, res, method, path, url.searchParams);
      if (path.startsWith("/api/")) return sendError(res, 404, "not_found", "No such endpoint");
      if (method === "GET" || method === "HEAD") return web(res, path);
      return sendError(res, 404, "not_found", "Not found");
    } catch (err) {
      if (err instanceof CommandRejected) {
        return sendJson(res, err.status, { error: { code: err.code, message: err.message, ...err.details } });
      }
      if (err instanceof InvalidPayload) return sendError(res, 400, "bad_request", err.message);
      if (err instanceof URIError) return sendError(res, 400, "bad_request", "Malformed path");
      console.error(`[learnt] ${method} ${path} failed`, err);
      if (!res.headersSent) sendError(res, 500, "internal", "Internal error");
      else res.destroy();
    }
  }

  // ------------------------------------------------------------ events

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const reject = (status: number, text: string) => {
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    let path: string;
    try {
      path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      return reject(400, "Bad Request");
    }
    if (path !== `${API}/events`) return reject(404, "Not Found");
    const connection = connectionRoute(req);
    if (connection === "lan") {
      const refused = lanGuard.check(req, true);
      if (refused) return reject(refused.status, refused.status === 401 ? "Unauthorized" : refused.status === 404 ? "Not Found" : "Forbidden");
    } else if (guard.check(req, true)) return reject(403, "Forbidden");
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("error", () => ws.terminate());
      // Accept, then close with 4401 so the client can tell "signed out" from "host down".
      const principal = auth.identify(req, connection);
      if (!principal) return ws.close(4401, "unauthorized");
      if (principal.kind === "device") {
        const { deviceId } = principal;
        const open = deviceSockets.get(deviceId) ?? new Set<WebSocket>();
        deviceSockets.set(deviceId, open);
        open.add(ws);
        ws.on("close", () => {
          open.delete(ws);
          if (!open.size && deviceSockets.get(deviceId) === open) deviceSockets.delete(deviceId);
        });
      }
      events(ws);
    });
  }

  function events(ws: WebSocket): void {
    /** lesson → last sequence delivered on this connection. */
    const sent = new Map<string, number>();
    const send = (frame: ServerFrame) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
    };

    const deliver: Subscriber = (frame) => {
      const lessonId = frame.kind === "event" ? frame.event.lessonId : "lessonId" in frame ? frame.lessonId : null;
      if (lessonId === null) return;
      const last = sent.get(lessonId);
      if (last === undefined) return;
      if (frame.kind === "event") {
        if (frame.event.sequence <= last) return; // already delivered during replay
        sent.set(lessonId, frame.event.sequence);
      }
      send(frame);
    };

    function subscribe(lessonId: string, afterSequence: number): void {
      const latest = store.latestSequence(lessonId);
      if (latest === null) return send({ kind: "error", code: "not_found", message: `Unknown lesson ${lessonId}` });
      if (afterSequence > latest) return send({ kind: "reset", lessonId, reason: "ahead_of_host" });
      // Synchronous from here to the last replayed event, so nothing committed meanwhile can be missed or duplicated.
      let last = afterSequence;
      for (const event of store.eventsAfter(lessonId, afterSequence)) {
        send({ kind: "event", event });
        last = event.sequence;
      }
      sent.set(lessonId, last);
      bus.subscribe(lessonId, deliver);
      send({ kind: "subscribed", lessonId, latestSequence: last });
      for (const delta of turns.provisionalFrames(lessonId)) send(delta);
    }

    ws.on("message", (data, isBinary) => {
      let frame;
      try {
        if (isBinary) throw new Error("binary");
        frame = parseClientFrame(JSON.parse(String(data)));
      } catch {
        return send({ kind: "error", code: "bad_frame", message: "Unrecognized frame" });
      }
      try {
        if (frame.kind === "subscribe") subscribe(frame.lessonId, frame.afterSequence);
        else {
          bus.unsubscribe(frame.lessonId, deliver);
          sent.delete(frame.lessonId);
        }
      } catch (err) {
        console.error("[learnt] event frame failed", err);
        send({ kind: "error", code: "internal", message: "Internal error" });
      }
    });
    ws.on("close", () => {
      for (const lessonId of sent.keys()) bus.unsubscribe(lessonId, deliver);
      sent.clear();
    });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      console.error("[learnt] request failed", err);
      res.destroy();
    });
  });
  server.on("upgrade", upgrade);

  return {
    settings,
    db,
    store,
    canvas,
    questions,
    observations,
    reading,
    auth,
    devices,
    pairing,
    bus,
    turns,
    adapter,
    server,
    urls,
    issuePairing,
    listen() {
      return new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        // Loopback only, unless --lan: then every interface, where LanGuard admits paired devices only.
        server.listen(settings.port, settings.lan ? "0.0.0.0" : "127.0.0.1", () => {
          server.off("error", rejectListen);
          const port = (server.address() as AddressInfo).port;
          boundPort = port;
          lanGuard.port = port;
          guard.allow(loopbackHosts(port, settings.extraHosts));
          resolveListen(port);
        });
      });
    },
    async close() {
      for (const client of wss.clients) client.terminate();
      wss.close();
      await new Promise<void>((done) => {
        if (!server.listening) return done();
        server.close(() => done());
        server.closeAllConnections();
      });
      await turns.close();
      // Stop the embedded tutor runtime (e.g. the DAEX SDK client) before the library closes.
      try {
        await withTimeout(Promise.resolve(adapter.dispose?.()), 3000, "shutdown");
      } catch (err) {
        console.warn("[learnt] adapter dispose failed", err);
      } finally {
        db.close();
        lock.close();
      }
    },
  };
}

/** The real path of a built UI folder whose index.html is a file inside it, else null. */
function builtWebRoot(dir: string | null): string | null {
  if (!dir || !statSafe(join(dir, "index.html"))?.isFile()) return null;
  const root = realpathSync(dir);
  return realpathSync(join(root, "index.html")) === join(root, "index.html") ? root : null;
}

function statSafe(path: string) {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}
