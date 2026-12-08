import qrcode from "qrcode-generator";
import { CONNECTION_ROUTES, type ConnectionRoute, type RouteStatus } from "@learnt/protocol";
import { checkDirect, ConnectionRoutes, directKind } from "./connectionRoutes.ts";
import { sendLibraryExport } from "./libraryExport.ts";
import { libraryData, recordLibraryBackup } from "./libraryData.ts";
import { lessonAssets, removeLessonAsset, updateLessonAsset } from "./lessonAssets.ts";
import { AssetStore, readImage } from "./assets.ts";
/** The host: versioned API, event WebSocket, bootstrap exchange and the built web UI, all on one origin. */
import { closeSync, constants, mkdirSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, STATUS_CODES, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname } from "node:os";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { CHESS_CAPABILITY, MAX_RELAY_FRAME, OPEN_TEXT_PRACTICE_V1, PAIRED_DEVICE, RELAY_DEVICE, REMOTE_PATH, SEARCH_FILTERS, isBankCommand, isCoachingCommand, isHistoryCommand, isObjectCommand, isObservationCommand, isQuestionCommand, notebookSourceLink, searchLink, type HostDiagnostics, type PairingOffer, type RemoteOffer, type ServerFrame, type TutorInfo } from "@learnt/protocol";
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
import { ChessAnalysisStore } from "./chessAnalysis.ts";
import { Database, lockLibrary } from "./db.ts";
import { currentRequestId, logFailure, requestIdHeader, statusFailure, withRequestLog, type RequestLog } from "./diagnostics.ts";
import { deviceName, DeviceStore, lanAddresses, PairingManager, type PairingCode } from "./devices.ts";
import {
  InvalidPayload,
  objectIdCheck,
  parse,
  parseClientFrame,
  parseChessAnalysisRequest,
  parseCreateLesson,
  parseExplorationCommand,
  parseLessonCommand,
  parseStudyCommand,
  parseSharedStudy, parseFocusBundleSelection,
  parseSettingsCommand,
  parseStudyTimeUpdate,
  parseAssessmentCommand,
  parseTutorRouting,
  parseUpdateAsset,
  pyStrip,
  SCHEMA_VERSION,
} from "./protocol.ts";
import { NotebookStore, notebookRoute } from "./notebook.ts";
import { QuestionStore, questionRoute } from "./questions.ts";
import { ObservationStore, observationRoute } from "./observations.ts";
import { BankStore, bankRoute } from "./bank.ts";
import { parseInstalledPack, parseInstallPackage, parseLessonPackExport, parsePackActivity, parsePackExport, parsePackageSource, parseUninstallCapability } from "./packageProtocol.ts";
import { PackageStore } from "./packages.ts";
import { CuratedCatalog } from "./packageCatalog.ts";
import { ChessAnalyzer } from "./stockfish.ts";
import { CodeRuns, parseCodeRunCursor, parseStartCodeRun } from "./codeRuns.ts";
import { parseClientId, parseReadingUpdate, ReadingStore } from "./reading.ts";
import { CommandRejected, newId, tutorMessageText, Store } from "./store.ts";
import { ConceptStore, parseConnectConcepts } from "./concepts.ts";
import { LibrarySearch } from "./search.ts";
import { loadAdapter } from "./tutor.ts";
import { ExplorationStore } from "./explorations.ts";
import { OfflinePractice } from "./offlinePractice.ts";
import { AssessmentStore } from "./assessment.ts";
import { StudyStore } from "./study.ts";
import { LibrarySettings } from "./settings.ts";
import { StudyTimeStore } from "./studyTime.ts";
import { TurnService } from "./turns.ts";
import { CoachingService } from "./coaching.ts";
import { HostRemote } from "./remote.ts";
import type { WorkClock } from "./workPause.ts";
import { deleteLibraryLesson, lessonDeletionPreview } from "./lessonDeletion.ts";
import { openPersonalBackup, PersonalBackupError, restoredLibraries, savePersonalBackup } from "./personalBackup.ts";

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
  if (status >= 400) logFailure(statusFailure(status), status);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(data), ...headers });
  res.end(data);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  if (status >= 400) logFailure(statusFailure(status), status);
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
  bank: BankStore;
  packages: PackageStore;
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
  practiceSelectionTimeoutMs?: number;
  workClock?: WorkClock;
  codeTimeoutMs?: number;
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

/** Take the same writer lock as CLI hosts before backing up or migrating a library. */
export async function createHostWithPreparation(settings: Settings, prepare: () => Promise<void>): Promise<Host> {
  const lock = lockLibrary(settings.dataDir);
  try {
    await prepare();
    return createLockedHost(settings, {}, lock);
  } catch (err) {
    lock.close();
    throw err;
  }
}

function createLockedHost(settings: Settings, opts: HostOptions, lock: { close(): void }): Host {
  const routePolicy = new ConnectionRoutes(settings.dataDir);
  const db = new Database(dbPath(settings));
  try {
    db.migrate();
  } catch (err) {
    db.close();
    throw err;
  }
  const store = new Store(db, settings.adapter);
  const catalog = new CuratedCatalog(settings.catalogUrl);
  const assets = new AssetStore(db, settings.dataDir);
  const packages = new PackageStore(db, () => catalog.packages(), undefined, assets);
  const canvas = new CanvasStore(store, packages);
  const chess = new ChessAnalyzer(packages);
  const chessAnalysis = new ChessAnalysisStore(db, canvas, chess);
  const codeRuns = new CodeRuns(store, canvas, opts.codeTimeoutMs);
  const questions = new QuestionStore(store, canvas);
  const observations = new ObservationStore(store, questions);
  const bank = new BankStore(store, canvas);
  const notebook = new NotebookStore(store);
  const reading = new ReadingStore(db);
  const library = new LibrarySearch(db);
  const studyTime = new StudyTimeStore(store);
  // A turn left streaming by a previous process can never finish: mark it interrupted.
  const restarted = store.interruptIncompleteTurns();
  if (restarted.length) console.info(`[learnt] marked ${restarted.length} incomplete turn(s) interrupted after restart`);
  const auth = new AuthManager(db, settings.bootstrapTtl, settings.sessionTtl);
  const devices = new DeviceStore(db);
  auth.devices = devices;
  const pairing = new PairingManager(devices, settings.pairingTtl);
  const bus = new EventBus();
  const adapterEnv = settings.daexRuntime
    ? { ...process.env, LEARNT_DAEX_RUNTIME: settings.daexRuntime }
    : process.env;
  const adapter = opts.adapter ?? loadAdapter(settings.adapter, settings.dataDir, adapterEnv);
  const coaching = new CoachingService(canvas, questions, observations, bus, adapter, opts.workClock);
  const turns = new TurnService(store, bus, adapter, opts.openTimeoutMs, opts.idleTimeoutMs);
  const concepts = new ConceptStore(store, turns);
  turns.concepts = concepts;
  turns.canvas = canvas;
  turns.assets = assets;
  turns.questions = questions;
  turns.coaching = coaching;
  turns.observations = observations;
  turns.bank = bank;
  turns.notebook = notebook;
  const librarySettings = new LibrarySettings(store, turns.router, observations);
  turns.librarySettings = librarySettings;
  const study = new StudyStore(store, questions, librarySettings, concepts);
  turns.study = study;
  const practice = new OfflinePractice(store, canvas, questions, assets, study, devices.fingerprint,
    adapter, turns.router, opts.practiceSelectionTimeoutMs);
  const assessments = new AssessmentStore(db, canvas, study, adapter, turns.router, opts.idleTimeoutMs);
  turns.assessments = assessments;
  const explorations = new ExplorationStore(store, canvas, study);
  turns.explorations = explorations;
  const guard = new HostOriginGuard(loopbackHosts(settings.port, settings.extraHosts));
  const lanGuard = new LanGuard(settings.port);
  let boundPort = settings.port;
  const remote = new HostRemote({ devices, port: () => boundPort, relay: settings.relay });
  /** Open event sockets per paired device, closed with 4401 when it is revoked. */
  const deviceSockets = new Map<string, Set<WebSocket>>();
  const socketRoutes = new WeakMap<WebSocket, ConnectionRoute>();
  const socketLatency = new WeakMap<WebSocket, number>();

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

  function routeStatus(): RouteStatus[] {
    const addresses = settings.lan ? lanAddresses() : [];
    return CONNECTION_ROUTES.map((kind) => {
      const direct = addresses.filter((address) => directKind(address) === kind);
      const configured = kind === "Relay" ? settings.relay !== null : direct.length > 0;
      const enabled = routePolicy.enabled(kind);
      return {
        kind, configured, enabled,
        addresses: kind === "Relay" && settings.relay ? [settings.relay.origin] : direct.map((address) => `http://${address}:${boundPort}`),
        ...(kind === "Relay" && remote.latencyMs !== undefined ? { latencyMs: remote.latencyMs } : {}),
        detail: !configured
          ? kind === "Relay" ? "Set up relay on the Mac host." :
            !settings.lan ? "Start learnt with --lan to listen on network interfaces." :
              kind === "Tailscale" ? "Connect this Mac to Tailscale." : "No local network address is available."
          : kind === "Relay" ? remote.relayStatus() : enabled ? "Listening on this Mac." : "Disabled on this Mac.",
      };
    });
  }

  function urls(): string[] {
    return [
      ...routeStatus().filter((route) => route.enabled && route.kind !== "Relay").flatMap((route) => route.addresses),
      `http://127.0.0.1:${boundPort}`,
    ];
  }

  function issuePairing(): PairingOffer {
    return pairingOffer(pairing.issue());
  }

  function pairingOffer(code: PairingCode): PairingOffer {
    const all = urls();
    const link = `learnt://pair?host=${encodeURIComponent(all[0]!)}&code=${encodeURIComponent(code.code)}&fp=${encodeURIComponent(devices.fingerprint)}`;
    const qr = qrcode(0, "M");
    qr.addData(link);
    qr.make();
    const matrix = Array.from({ length: qr.getModuleCount() }, (_, row) =>
      Array.from({ length: qr.getModuleCount() }, (_, column) => qr.isDark(row, column) ? "1" : "0").join(""));
    return { ...code, fingerprint: devices.fingerprint, hostName: hostname(), urls: all, link, qr: matrix };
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

  /** Upgrade the Mac window’s authenticated loopback navigation to a WebKit cookie session. */
  function embeddedExchange(req: IncomingMessage, res: ServerResponse, url: URL): void {
    const session = req.headers.origin === undefined ? auth.embeddedCookie(bearerToken(req)) : null;
    if (!session) {
      return sendError(res, 401, "unauthorized", "Open the Mac app from the learnt launcher.");
    }
    const lessonId = url.searchParams.get("lesson") ?? "";
    store.lessonRow(lessonId);
    const attemptId = url.searchParams.get("attempt");
    const questionId = url.searchParams.get("question");
    const version = Number(url.searchParams.get("version"));
    const messageId = url.searchParams.get("message");
    const at = url.searchParams.get("at");
    const canvasSequence = Number(at);
    const question = questionId && Number.isSafeInteger(version) && version >= 1;
    const source = !attemptId && !question && messageId && at && /^\d+$/.test(at) && Number.isSafeInteger(canvasSequence);
    const lessonPath = searchLink({ kind: "lesson", lessonId });
    const path = attemptId ? `${lessonPath}?attempt=${encodeURIComponent(attemptId)}` : question
      ? searchLink({ kind: "question", lessonId, questionId, version, messageId: null })
      : source ? notebookSourceLink(lessonId, { messageId, canvasSequence }) : lessonPath;
    res.writeHead(303, {
      location: `/?mac=1${attemptId ? "&attemptPreview=1" : source ? "&notebookSource=1" : ""}#${path}`,
      "set-cookie": `${SESSION_COOKIE}=${session}; HttpOnly; Path=/; SameSite=strict`,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "content-length": 0,
    });
    res.end();
  }

  async function tutorInfo(): Promise<TutorInfo> {
    const config = () => turns.router.config() ?? { routing: null, routingVersion: null };
    try {
      const [readiness, models] = await Promise.all([
        withTimeout(adapter.readiness(), TUTOR_TIMEOUT_MS, "readiness"),
        withTimeout(adapter.catalog(), TUTOR_TIMEOUT_MS, "catalog"),
      ]);
      if (!readiness.ready) logFailure("provider_unavailable");
      return { adapter: settings.adapter, readiness, models, ...config() };
    } catch (err) {
      logFailure("provider_unavailable");
      const detail = err instanceof Error ? err.message : String(err);
      return { adapter: settings.adapter, readiness: { ready: false, adapter: settings.adapter, provider: null, detail },
        models: [], ...config() };
    }
  }

  async function diagnostics(): Promise<HostDiagnostics> {
    let readable = false;
    try {
      db.checkReadability();
      readable = true;
    } catch {
      logFailure("database_unreadable");
    }

    let ready = false;
    try {
      ready = (await withTimeout(adapter.readiness(), TUTOR_TIMEOUT_MS, "readiness")).ready === true;
    } catch {
      // Adapter exceptions may contain local paths or credentials.
    }
    if (!ready) logFailure("provider_unavailable");

    return { host: { reachable: true }, database: { readable }, provider: { ready, demo: settings.adapter === "demo" } };
  }

  // ------------------------------------------------------------ phone pairing

  /** A phone trades the pairing code shown on the Mac for its own persistent, revocable bearer token. */
  async function pair(req: IncomingMessage, res: ServerResponse, method: string): Promise<void> {
    if (method !== "POST") return sendError(res, 405, "bad_request", "Method not allowed");
    if (req.headers.origin !== undefined) return sendError(res, 403, "forbidden", "Not available to web pages");
    const body = await readJson(req);
    const fields = (typeof body === "object" && body !== null ? body : {}) as { code?: unknown; name?: unknown; remoteVersion?: unknown };
    const name = deviceName(fields.name);
    if (name === null) return sendError(res, 400, "bad_request", "name must be 1–64 characters");
    const result = pairing.redeem(fields.code, name, fields.remoteVersion === 1);
    if (!result.ok) {
      return result.reason === "pairing_rate_limited"
        ? sendError(res, 429, "pairing_rate_limited", "Too many wrong codes. Create a new pairing code on the Mac.")
        : sendError(res, 401, "pairing_failed", "That code is wrong, expired or already used. Check the code on the Mac.");
    }
    const response = {
      token: result.token, deviceId: result.deviceId, hostId: devices.hostId, fingerprint: devices.fingerprint, hostName: hostname(),
    };
    if (!result.remoteKey) return sendJson(res, 200, response, { "cache-control": "no-store" });
    const direct: RemoteOffer["direct"] = urls().filter((url) => !url.startsWith("http://127."))
      .map((url) => ({ url, kind: directKind(new URL(url).hostname) }));
    const offer: RemoteOffer = { key: result.remoteKey, direct };
    if (settings.relay && routePolicy.enabled("Relay")) offer.relay = { origin: settings.relay.origin, hostId: settings.relay.id };
    return sendJson(
      res,
      200,
      { ...response, remote: offer },
      { "cache-control": "no-store" },
    );
  }

  function revokeDevice(deviceId: string): string | null {
    const revokedAt = devices.revoke(deviceId);
    if (revokedAt) {
      remote.revoke(deviceId);
      for (const ws of deviceSockets.get(deviceId) ?? []) ws.close(4401, "revoked");
      deviceSockets.delete(deviceId);
    }
    return revokedAt;
  }

  /** Device management: the browser or the Mac app only, never a paired device. */
  async function devicesRoute(req: IncomingMessage, principal: Principal, res: ServerResponse, method: string, route: string): Promise<boolean> {
    if (route !== "/devices" && !route.startsWith("/devices/")) return false;
    if (principal.kind === "device") {
      sendError(res, 403, "forbidden", "Paired devices can't manage devices");
      return true;
    }
    if (route === "/devices" && (method === "GET" || method === "HEAD")) {
      const current = pairing.current();
      sendJson(res, 200, {
        devices: devices.list().map((device) => {
          const sockets = deviceSockets.get(device.id);
          const active = sockets && [...sockets].reverse().find((socket) => socket.readyState === socket.OPEN);
          const encrypted = remote.connection(device.id);
          const latencyMs = active && socketLatency.get(active);
          return {
            ...device,
            ...(encrypted ?? (active ? { route: socketRoutes.get(active) ?? "Local", ...(latencyMs === undefined ? {} : { latencyMs }) } : {})),
          };
        }),
        hostName: hostname(),
        routes: routeStatus(),
        relayAccountUrl: settings.relay?.origin ?? "https://learnt-relay-development.yoinklabs.workers.dev",
        pairing: current && pairingOffer(current),
        fingerprint: devices.fingerprint,
        lan: { enabled: settings.lan, urls: urls() },
      }, { "cache-control": "no-store" });
    } else if (route === "/devices/pairing" && method === "POST") {
      sendJson(res, 200, issuePairing(), { "cache-control": "no-store" });
    } else if (route === "/devices/pairing" && method === "DELETE") {
      pairing.cancel();
      sendJson(res, 200, { pairing: null });
    } else if (route.startsWith("/devices/routes/")) {
      const [, , , name, action] = route.split("/");
      const kind = CONNECTION_ROUTES.find((item) => item === name);
      if (!kind || (route !== `/devices/routes/${kind}` && route !== `/devices/routes/${kind}/check`)) {
        sendError(res, 404, "not_found", "No such connection route");
        return true;
      }
      const status = routeStatus().find((item) => item.kind === kind)!;
      if (method === "POST" && action === "check") {
        const check = status.configured && status.enabled
          ? kind === "Relay" ? await remote.checkRelay() : await checkDirect(new URL(status.addresses[0]!).hostname, boundPort)
          : { ok: false, detail: status.detail };
        sendJson(res, 200, check, { "cache-control": "no-store" });
      } else if (method === "PUT" && !action) {
        const payload = await readJson(req) as { enabled?: unknown } | null;
        if (typeof payload?.enabled !== "boolean") throw new InvalidPayload("Choose whether to enable the route.");
        if (!status.configured) {
          sendError(res, 409, "route_unavailable", status.detail);
          return true;
        }
        routePolicy.set(kind, payload.enabled);
        if (kind === "Relay") remote.setRelayEnabled(payload.enabled);
        else if (!payload.enabled) {
          remote.disableDirect(kind);
          for (const sockets of deviceSockets.values()) {
            for (const ws of sockets) if (socketRoutes.get(ws) === kind) ws.close(1012, `${kind} disabled on the Mac`);
          }
        }
        sendJson(res, 200, { routes: routeStatus() }, { "cache-control": "no-store" });
      } else sendError(res, 405, "bad_request", "Method not allowed");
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

  // ------------------------------------------------------------ Personal backups

  let backupOperation: Promise<unknown> | undefined;

  async function personalBackup(req: IncomingMessage, res: ServerResponse, principal: Principal, method: string, operation: string) {
    if (principal.kind !== "native") return sendError(res, 403, "forbidden", "Open personal backups in Mac Settings.");
    if (operation === "restored" && method === "GET") {
      return sendJson(res, 200, { libraries: await restoredLibraries(settings) }, { "cache-control": "no-store" });
    }
    if (operation === "restored") return sendError(res, 405, "bad_request", "Method not allowed");
    if (method !== "POST") return sendError(res, 405, "bad_request", "Method not allowed");
    const body = await readJson(req) as { path?: unknown; fingerprint?: unknown } | null;
    const path = body?.path;
    if (typeof path !== "string" || !isAbsolute(path) || resolve(path) !== path ||
        extname(path) !== ".learntbackup" || path.includes("\0") || path.length > 4096) {
      return sendError(res, 400, "bad_request", "Choose a .learntbackup package.");
    }
    const confirmed = body?.fingerprint;
    if (operation === "restore" && (typeof confirmed !== "string" || !/^[a-f0-9]{64}$/.test(confirmed))) {
      return sendError(res, 400, "bad_request", "Preview the backup before opening it.");
    }
    if (backupOperation) return sendError(res, 409, "backup_busy", "Wait for the current backup operation to finish.");
    try {
      backupOperation = operation === "save" ? savePersonalBackup(settings, path).then((result) => {
        try {
          recordLibraryBackup(settings.dataDir, result);
        } catch {
          console.warn("[learnt] Saved personal backup but could not update backup status.");
        }
        return result;
      })
        : openPersonalBackup(settings, path, operation === "restore" ? confirmed as string : undefined);
      sendJson(res, 200, await backupOperation, { "cache-control": "no-store" });
    } catch (err) {
      const message = err instanceof PersonalBackupError ? err.message : "Could not read or restore the backup. Check available storage and access.";
      sendError(res, 400, "backup_failed", message);
    } finally {
      backupOperation = undefined;
    }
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
    const expectedLibrary = req.headers["x-learnt-library"];
    if (expectedLibrary && expectedLibrary !== devices.fingerprint) return sendError(res, 409, "conflict", "Library changed");

    const route = path.slice(API.length);
    const get = method === "GET" || method === "HEAD";
    if (route === "/remote/relay" && method === "POST") {
      if (principal.kind !== "device") return sendError(res, 403, "forbidden", "Pair a phone first");
      if (!routePolicy.enabled("Relay")) return sendError(res, 503, "route_disabled", "Relay is disabled on the Mac.");
      const payload = await readJson(req) as { clientId?: unknown } | null;
      const id = payload?.clientId;
      if (typeof id !== "string" || !RELAY_DEVICE.test(id)) return sendError(res, 400, "bad_request", "Invalid relay device");
      try {
        if (await remote.allow(principal.deviceId, id)) return sendJson(res, 200, { allowed: true });
      } catch {
        return sendError(res, 503, "relay_unavailable", "The relay could not authorize this device");
      }
      return sendError(res, 409, "relay_unavailable", "The Mac has no available relay route for this device");
    }
    const backupRoute = /^\/library\/personal-backup\/(save|preview|restore|restored)$/.exec(route);
    if (backupRoute) return personalBackup(req, res, principal, method, backupRoute[1]!);
    if ((route === "/devices" || route.startsWith("/devices/")) &&
        await devicesRoute(req, principal, res, method, route)) return;

    if (route === "/library/data" && get) {
      if (principal.kind === "device") return sendError(res, 403, "forbidden", "Open Library and data on the Mac host.");
      return sendJson(res, 200, libraryData(db, settings.dataDir), { "cache-control": "no-store" });
    }

    if (route === "/library/data/export" && method === "GET") {
      if (principal.kind === "device") return sendError(res, 403, "forbidden", "Export the library on the Mac host.");
      return sendLibraryExport(store, settings.dataDir, res);
    }
    const deletion = /^\/library\/data\/lessons\/([^/]+)$/.exec(route);
    if (deletion && (get || method === "DELETE")) {
      if (principal.kind === "device") return sendError(res, 403, "forbidden", "Manage library deletion on the Mac host.");
      const id = decodeURIComponent(deletion[1]!);
      if (get) return sendJson(res, 200, lessonDeletionPreview(store, id), { "cache-control": "no-store" });
      const confirmation = req.headers["if-match"]?.match(/^"([a-f0-9]{64})"$/)?.[1];
      deleteLibraryLesson(store, id, confirmation);
      return sendJson(res, 200, { deleted: true }, { "cache-control": "no-store" });
    }

    if (route === "/assets" && method === "POST") {
      const bytes = await readImage(req);
      const asset = await assets.import(bytes, req.headers["content-type"]);
      return sendJson(res, 200, asset);
    }
    const assetRoute = /^\/assets\/([a-f0-9]{64})$/.exec(route);
    if (assetRoute && get) {
      const asset = assets.get(assetRoute[1]!);
      const thumbnail = query.get("preview") === "1" ? await assets.preview(asset, 320) : null;
      const image = thumbnail ? Buffer.from(thumbnail.data, "base64") : null;
      const bytes = method === "HEAD" ? undefined : image ?? assets.bytes(asset);
      res.writeHead(200, {
        "content-type": thumbnail?.mimeType ?? asset.mime,
        "content-length": image?.length ?? asset.size,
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
    if (route === "/diagnostics") {
      if (principal.kind === "device") return sendError(res, 403, "forbidden", "Open diagnostics on the Mac host.");
      if (!get) return sendError(res, 405, "bad_request", "Method not allowed");
      return sendJson(res, 200, await diagnostics(), { "cache-control": "no-store" });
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
    if (route === "/session/sign-out" && method === "POST") {
      if (principal.kind === "device") revokeDevice(principal.deviceId);
      else auth.signOut(req);
      return sendJson(res, 200, { ok: true }, {
        "set-cookie": `${SESSION_COOKIE}=; HttpOnly; Max-Age=0; Path=/; SameSite=strict`,
        "cache-control": "no-store",
      });
    }
    if (route === "/settings" && get) {
      const tutor = await tutorInfo();
      const account = { client: principal.kind === "device" ? "phone" as const : bearerToken(req) === undefined ? "web" as const : "mac" as const, ...auth.sessionCounts() };
      return sendJson(res, 200, librarySettings.snapshot(tutor, account), { "cache-control": "no-store" });
    }
    if (route === "/settings/commands" && method === "POST") {
      const command = parseSettingsCommand(await readJson(req));
      if (principal.kind === "device" && (command.kind === "learning.lesson_archive" ||
        command.kind === "learning.focus_archive" || command.kind === "learning.focus_delete")) {
        return sendError(res, 403, "forbidden", "Manage lesson and focus lifecycle on the Mac host.");
      }
      const prior = librarySettings.replay(command);
      if (prior) return sendJson(res, 200, prior);
      const models = command.kind === "routing.set" && (command.routing.tutors.length || command.routing.backgroundModel)
        ? await withTimeout(adapter.catalog(), TUTOR_TIMEOUT_MS, "catalog") : [];
      const coachingChanged = command.kind === "learning.preference" &&
        (command.key === "watchAlong" || command.key === "hardPauses");
      const events: ReturnType<CoachingService["releaseDisabledNotesIn"]> = [];
      const receipt = librarySettings.apply(command, models, () => {
        if (coachingChanged) events.push(...coaching.releaseDisabledNotesIn(command.commandId));
      });
      bus.publish(events);
      if (command.kind === "learning.preference" && command.key === "tracking") studyTime.trackingChanged();
      return sendJson(res, 200, receipt);
    }
    if (route === "/settings/events" && get) {
      const after = Number(query.get("after") ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) throw new InvalidPayload("after: expected a non-negative event sequence");
      return sendJson(res, 200, { events: librarySettings.events(after), latestSequence: librarySettings.sequence }, { "cache-control": "no-store" });
    }
    if (route === "/settings/instructions" && get) {
      return sendJson(res, 200, librarySettings.effective(query.get("lesson"), query.get("focus") ?? undefined), { "cache-control": "no-store" });
    }
    if (route === "/catalog" && get) {
      await catalog.refresh();
      return sendJson(res, 200, catalog.summaries(), { "cache-control": "no-store" });
    }
    const packDownload = /^\/catalog\/packs\/([^/]+)\/([^/]+)\/download$/.exec(route);
    if (packDownload && get) {
      await catalog.refresh();
      const pack = packages.downloadPack(packDownload[1]!, packDownload[2]!);
      return sendJson(res, 200, pack, {
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="${pack.id}-${pack.version}.json"`,
        "x-content-type-options": "nosniff",
      });
    }
    if (route === "/catalog/preview" && method === "POST") {
      const source = parsePackageSource(await readJson(req));
      if (source.type === "catalog" && source.kind === "prompt-collection") {
        return sendJson(res, 200, await catalog.previewCollection(source.id, source.version));
      }
      await catalog.refresh();
      return sendJson(res, 200, packages.preview(source, await packages.inspectAssets(source)));
    }
    if (route === "/catalog/install" && method === "POST") {
      const command = parseInstallPackage(await readJson(req));
      await catalog.refresh();
      return sendJson(res, 200, packages.install(command, await packages.inspectAssets(command.source)));
    }
    if (route === "/library/packages" && get) return sendJson(res, 200, packages.library());
    if (route === "/library/packages/dependency-issues" && method === "POST") {
      const selection = parseInstalledPack(await readJson(req));
      return sendJson(res, 200, { issues: packages.installedDependencyIssues(selection) }, { "cache-control": "no-store" });
    }
    if (route === "/library/packages/export-preview" && method === "POST") {
      return sendJson(res, 200, packages.previewExport(parsePackExport(await readJson(req))), { "cache-control": "no-store" });
    }
    if (route === "/library/packages/export" && method === "POST") {
      return sendJson(res, 200, packages.exportPack(parsePackExport(await readJson(req))), { "cache-control": "no-store" });
    }
    if (route === "/library/packages/open-activity" && method === "POST") {
      const { lessonId, events } = packages.openActivity(store, parsePackActivity(await readJson(req)));
      bus.publish(events);
      return sendJson(res, 200, { lessonId }, { "cache-control": "no-store" });
    }
    if (route === "/library/package-events" && get) {
      const raw = query.get("after") ?? "0";
      const after = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(after)) throw new InvalidPayload("after: expected a non-negative sequence");
      return sendJson(res, 200, packages.events(after));
    }
    if (route === "/library/packages/uninstall" && method === "POST") {
      return sendJson(res, 200, packages.uninstall(parseUninstallCapability(await readJson(req))), { "cache-control": "no-store" });
    }
    if (route === "/tutor/routing" && method === "PUT") {
      const edit = parseTutorRouting(await readJson(req));
      const expectedSequence = librarySettings.sequence;
      const current = turns.router.config()?.routing;
      // The existing classroom picker edits S15 fields. Preserve settings it does not send.
      const routing = edit.tutors.length && current ? {
        ...current, ...edit,
        ...(current.additionalConsultants && edit.additionalConsultants === undefined
          ? { additionalConsultants: current.additionalConsultants.filter((choice) => choice.modelId !== edit.consultant?.modelId) } : {}),
      } : edit;
      const models = routing.tutors.length || routing.backgroundModel ? await withTimeout(adapter.catalog(), TUTOR_TIMEOUT_MS, "catalog") : [];
      librarySettings.apply({ commandId: newId("cmd"), expectedSequence, kind: "routing.set", routing }, models);
      return sendJson(res, 200, turns.router.config() ?? { routing: null, routingVersion: null });
    }
    if (route === "/concepts" && get) return sendJson(res, 200, concepts.graph(query.get("lesson")));
    if (route === "/concepts/connect" && method === "POST") {
      return sendJson(res, 200, await concepts.connect(parseConnectConcepts(await readJson(req))));
    }
    if (route === "/search" && get) {
      const filter = query.get("filter") ?? "all";
      if (!(SEARCH_FILTERS as readonly string[]).includes(filter)) {
        return sendError(res, 400, "bad_request", `filter: expected one of ${SEARCH_FILTERS.join(", ")}`);
      }
      return sendJson(res, 200, library.search(query.get("q") ?? "", filter as (typeof SEARCH_FILTERS)[number]), { "cache-control": "no-store" });
    }
    if (route === "/tutor" && get) return sendJson(res, 200, await tutorInfo());
    if (route === "/equations" && get) {
      return sendJson(res, 200, { matches: store.findEquations(query.get("q") ?? "") });
    }
    if (route === "/continue" && get) {
      return sendJson(res, 200, reading.continuePreview(parseClientId(query.get("client"))));
    }
    if (route === "/practice" && get) {
      const client = new AbortController();
      const disconnect = () => client.abort();
      res.once("close", disconnect);
      try {
        const choices = await practice.choices(query.get("goal"), query.get("goalId"), client.signal,
          query.get("capability") === OPEN_TEXT_PRACTICE_V1, query.get("singleChoice") === "1", query.get("multipleChoice") === "1");
        if (!client.signal.aborted) return sendJson(res, 200, choices, { "cache-control": "private, no-store" });
        return;
      } finally {
        res.off("close", disconnect);
      }
    }
    if (route === "/practice/downloads" && method === "POST") {
      return sendJson(res, 200, await practice.download(await readJson(req)), { "cache-control": "private, no-store" });
    }
    if (route === "/practice/attempts" && method === "POST") {
      const outcome = practice.upload(await readJson(req));
      bus.publish(outcome.events);
      return sendJson(res, 200, outcome.receipt, { "cache-control": "private, no-store" });
    }
    const practiceFeedback = /^\/practice\/attempts\/([^/]+)\/feedback$/.exec(route);
    if (practiceFeedback && method === "POST") {
      const outcome = await practice.feedback(practiceFeedback[1]!, await readJson(req));
      bus.publish(outcome.events);
      return sendJson(res, 200, outcome.receipt, { "cache-control": "private, no-store" });
    }
    if (route === "/assessments" && get) {
      return sendJson(res, 200, assessments.library(), { "cache-control": "private, no-store" });
    }
    if (route === "/assessments/commands" && method === "POST") {
      return sendJson(res, 200, await assessments.apply(parseAssessmentCommand(await readJson(req))), { "cache-control": "private, no-store" });
    }
    const assessmentRun = /^\/assessments\/runs\/([^/]+)$/.exec(route);
    if (assessmentRun && get) {
      return sendJson(res, 200, assessments.run(decodeURIComponent(assessmentRun[1]!)), { "cache-control": "private, no-store" });
    }
    if (route === "/study" && get) return sendJson(res, 200, study.library(), { "cache-control": "private, no-store" });
    if (route === "/study/commands" && method === "POST") {
      const outcome = study.apply(parseStudyCommand(await readJson(req)));
      bus.publish(outcome.events);
      if (outcome.pending) {
        const { lessonId, turnId, text } = outcome.pending;
        turns.startTurn(lessonId, turnId, text);
      }
      return sendJson(res, 200, outcome.receipt);
    }
    if (route === "/study/preview" && method === "POST") {
      return sendJson(res, 200, parseSharedStudy(await readJson(req)), { "cache-control": "no-store" });
    }
    const exportOptions = /^\/study\/([^/]+)\/export\/options$/.exec(route);
    if (exportOptions && get) {
      return sendJson(res, 200, study.focusBundleOptions(decodeURIComponent(exportOptions[1]!)), { "cache-control": "no-store" });
    }
    const exportRoute = /^\/study\/([^/]+)\/export$/.exec(route);
    if (exportRoute && method === "POST") {
      const selection = parseFocusBundleSelection(await readJson(req));
      return sendJson(res, 200, study.exportFocusBundle(decodeURIComponent(exportRoute[1]!), selection), { "cache-control": "no-store" });
    }
    if (exportRoute && get) {
      const schedule = query.get("schedule") ?? "flexible";
      if (schedule !== "fixed" && schedule !== "flexible") throw new InvalidPayload("Choose a flexible or fixed schedule.");
      const share = study.export(decodeURIComponent(exportRoute[1]!), schedule, query.get("prompt") === "true", query.get("guidance") === "true");
      return sendJson(res, 200, share, { "cache-control": "no-store" });
    }
    const goalRoute = /^\/study\/([^/]+)$/.exec(route);
    if (goalRoute && get) {
      return sendJson(res, 200, study.plan(decodeURIComponent(goalRoute[1]!)), { "cache-control": "private, no-store" });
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
    const bankResult = bankRoute(bank, method, route);
    if (bankResult) return sendJson(res, bankResult.status, bankResult.body);
    const notebookResult = await notebookRoute(notebook, method, route, query, () => readJson(req));
    if (notebookResult) return sendJson(res, notebookResult.status, notebookResult.body);
    const lessonExportRoute = /^\/lessons\/([^/]+)\/pack-export-preview$/.exec(route);
    if (lessonExportRoute && method === "POST") {
      const lessonId = decodeURIComponent(lessonExportRoute[1]!);
      const preview = packages.previewLessonExport(lessonId, parseLessonPackExport(await readJson(req)));
      return sendJson(res, 200, preview, { "cache-control": "no-store" });
    }
    const lessonAssetRoute = /^\/lessons\/([^/]+)\/assets(?:\/([a-f0-9]{64}))?$/.exec(route);
    if (lessonAssetRoute) {
      const lessonId = decodeURIComponent(lessonAssetRoute[1]!);
      const hash = lessonAssetRoute[2];
      const page = Number(query.get("page") ?? 0);
      if (!Number.isSafeInteger(page) || page < 0) throw new InvalidPayload("Invalid asset page.");
      if (get && !hash) return sendJson(res, 200, { assets: lessonAssets(store, lessonId) }, { "cache-control": "no-store" });
      if (method === "PATCH" && hash) {
        const { name, caption } = parseUpdateAsset(await readJson(req));
        const edited = {
          ...(name === undefined ? {} : { name: pyStrip(name) }),
          ...(caption === undefined ? {} : { caption: pyStrip(caption) }),
        };
        updateLessonAsset(store, lessonId, hash, page, edited);
        return sendJson(res, 200, { ...(name === undefined ? {} : { renamed: true }), caption: edited.caption });
      }
      if (method === "DELETE" && hash) {
        removeLessonAsset(store, lessonId, hash, page, query.get("confirmation"));
        return sendJson(res, 200, { deleted: true });
      }
    }
    const codeRoute = /^\/lessons\/([^/]+)\/code-runs(?:\/([^/]+)\/cancel)?$/.exec(route);
    if (codeRoute) {
      const lessonId = decodeURIComponent(codeRoute[1]!);
      const runId = codeRoute[2];
      const headers = { "cache-control": "private, no-store" };
      if (get && !runId) return sendJson(res, 200, codeRuns.history(lessonId, parseCodeRunCursor(query.get("before"))), headers);
      if (method === "POST") {
        if (runId) return sendJson(res, 200, await codeRuns.cancel(lessonId, decodeURIComponent(runId)), headers);
        return sendJson(res, 200, codeRuns.start(lessonId, parseStartCodeRun(await readJson(req))), headers);
      }
      return sendError(res, 405, "bad_request", "Method not allowed");
    }
    const lessonRoute = /^\/lessons\/([^/]+)\/(snapshot|commands|reading|equations|explorations|chess-analysis|study-time)$/.exec(route);
    if (lessonRoute) {
      const lessonId = decodeURIComponent(lessonRoute[1]!);
      if (lessonRoute[2] === "explorations") {
        if (get) return sendJson(res, 200, explorations.list(lessonId));
        if (method === "POST") {
          const outcome = explorations.apply(lessonId, parseExplorationCommand(await readJson(req)));
          bus.publish(outcome.events);
          return sendJson(res, 200, outcome.receipt);
        }
      }
      if (lessonRoute[2] === "chess-analysis") {
        const headers = { "cache-control": "private, no-store" };
        if (get) {
          const objectId = parse<string>(objectIdCheck, query.get("objectId"), "objectId");
          return sendJson(res, 200, {
            analyses: chessAnalysis.list(lessonId, objectId), capabilityAvailable: packages.capabilityAvailable(CHESS_CAPABILITY),
          }, headers);
        }
        if (method === "POST") {
          const { objectId, revision } = parseChessAnalysisRequest(await readJson(req));
          return sendJson(res, 200, await chessAnalysis.analyze(lessonId, objectId, revision), headers);
        }
        return sendError(res, 405, "bad_request", "Method not allowed");
      }
      if (lessonRoute[2] === "study-time") {
        const headers = { "cache-control": "private, no-store" };
        if (get) return sendJson(res, 200, studyTime.get(lessonId, parseClientId(query.get("client"))), headers);
        if (method === "PUT") return sendJson(res, 200, studyTime.update(lessonId, parseStudyTimeUpdate(await readJson(req))), headers);
        return sendError(res, 405, "bad_request", "Method not allowed");
      }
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
        if (cmd.kind === "study.change_decide") {
          const outcome = study.decideChange(lessonId, cmd);
          bus.publish(outcome.events);
          return sendJson(res, 200, outcome.receipt);
        }
        if (isCoachingCommand(cmd)) {
          const outcome = coaching.apply(lessonId, cmd);
          bus.publish(outcome.events);
          return sendJson(res, 200, outcome.receipt);
        }
        if (isObjectCommand(cmd) || isHistoryCommand(cmd) || cmd.kind === "canvas.keep_reply" || cmd.kind === "asset.place") {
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
        if (isBankCommand(cmd)) {
          // An HTTP session is the learner: Save keeps an exchange; Practice asks the tutor for a fresh question.
          const outcome = bank.apply(lessonId, cmd, LEARNER);
          bus.publish(outcome.events); // after commit
          if (outcome.fresh && outcome.text !== undefined) turns.startTurn(lessonId, String(outcome.receipt.result.turnId), outcome.text);
          return sendJson(res, 200, outcome.receipt);
        }
        if (cmd.kind === "notebook.compose" || cmd.kind === "notebook.reorder" || cmd.kind === "notebook.undo") {
          const outcome = notebook.apply(lessonId, cmd);
          bus.publish(outcome.events);
          return sendJson(res, 200, outcome.receipt);
        }
        if (cmd.kind === "message.send") {
          const noteId = cmd.coachingNoteId;
          const photoAnswer = cmd.photoAnswer;
          const outcome = db.write(() => {
            const sent = store.sendMessageIn(lessonId, cmd, noteId
              ? () => coaching.prepareReply(lessonId, noteId, cmd.commandId)
              : undefined, photoAnswer ? (message) => questions.submitPhotoIn(message, photoAnswer, cmd.commandId) : undefined);
            if (sent.fresh && !noteId && !cmd.purpose && !cmd.selection && !photoAnswer && !cmd.freeformQuestion) {
              librarySettings.changeGuidanceIn(lessonId, String(sent.receipt.result.messageId), cmd.text);
            }
            return sent;
          });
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
      const kind = directKind(req.socket.localAddress ?? "");
      if (!routePolicy.enabled(kind)) return sendError(res, 503, "route_disabled", `${kind} disabled on the Mac`);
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
      if (path === "/auth/embedded" && method === "GET") return embeddedExchange(req, res, url);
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
      if (!res.headersSent) sendError(res, 500, "internal", "Internal error");
      else {
        logFailure("internal");
        res.destroy();
      }
    }
  }

  // ------------------------------------------------------------ events

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const remoteWss = new WebSocketServer({ noServer: true, maxPayload: MAX_RELAY_FRAME });
  wss.on("headers", (headers) => {
    const requestId = currentRequestId();
    if (requestId) headers.push(`${requestIdHeader}: ${requestId}`);
  });

  wss.on("wsClientError", (error, socket, req) => {
    // ws supplies the rejection body. Preserve its method and version negotiation responses.
    const status = req.method === "GET" ? 400 : 405;
    const version = error.message === "Missing or invalid Sec-WebSocket-Version header"
      ? "Sec-WebSocket-Version: 13, 8\r\n" : "";
    logFailure("invalid_request", status);
    socket.once("finish", () => socket.destroy());
    socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\n` +
      `Content-Type: text/html\r\nContent-Length: ${Buffer.byteLength(error.message)}\r\n` +
      `${version}${requestIdHeader}: ${currentRequestId()}\r\n\r\n${error.message}`);
  });

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, request: RequestLog): void {
    const reject = (status: number, text: string) => {
      request.failure(statusFailure(status), status);
      socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n${requestIdHeader}: ${request.requestId}\r\n\r\n`);
    };
    let path: string;
    try {
      path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      return reject(400, "Bad Request");
    }
    const connection = connectionRoute(req);
    const networkKind = connection === "lan" ? directKind(req.socket.localAddress ?? "") : null;
    if (path === REMOTE_PATH) {
      if (req.headers.origin !== undefined || req.headers.cookie !== undefined ||
          (connection === "lan" ? lanGuard.check(req, true) : guard.check(req, true, true))) return reject(403, "Forbidden");
      const selector = req.headers["sec-websocket-protocol"]?.match(/^device\.(dev_[a-f0-9]{32})$/)?.[1];
      if (!selector || !PAIRED_DEVICE.test(selector)) return reject(400, "Bad Request");
      if (networkKind && !routePolicy.enabled(networkKind)) return reject(503, `${networkKind} disabled on the Mac`);
      return remoteWss.handleUpgrade(req, socket, head, (ws) => remote.accept(ws, selector, networkKind ?? "Local"));
    }
    if (path !== `${API}/events`) return reject(404, "Not Found");
    if (connection === "lan") {
      const refused = lanGuard.check(req, true);
      if (refused) return reject(refused.status, refused.status === 401 ? "Unauthorized" : refused.status === 404 ? "Not Found" : "Forbidden");
    } else if (guard.check(req, true)) return reject(403, "Forbidden");
    if (networkKind && !routePolicy.enabled(networkKind)) return reject(503, `${networkKind} disabled on the Mac`);
    wss.handleUpgrade(req, socket, head, (ws) => events(ws, req, connection, request, networkKind));
  }

  function events(ws: WebSocket, req: IncomingMessage, connection: Route, request: RequestLog, networkKind: ConnectionRoute | null): void {
    const unauthorized = () => {
      request.failure("authentication");
      ws.close(4401, "unauthorized");
    };
    ws.on("error", () => {
      request.failure("event_transport");
      ws.terminate();
    });
    try {
      // Accept, then close with 4401 so the client can tell "signed out" from "host down".
      const principal = auth.identify(req, connection);
      if (!principal) return unauthorized();
      if (principal.kind === "device") {
        const { deviceId } = principal;
        if (networkKind) socketRoutes.set(ws, networkKind);
        const sent = performance.now();
        ws.once("pong", () => socketLatency.set(ws, Math.round(performance.now() - sent)));
        ws.ping();
        const open = deviceSockets.get(deviceId) ?? new Set<WebSocket>();
        deviceSockets.set(deviceId, open);
        open.add(ws);
        ws.on("close", () => {
          open.delete(ws);
          if (!open.size && deviceSockets.get(deviceId) === open) deviceSockets.delete(deviceId);
        });
      }
    } catch {
      request.failure("internal");
      ws.close(1011, "Internal error");
      return;
    }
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
      try {
        if (!auth.identify(req, connection)) return unauthorized();
        if (frame.kind === "event") {
          if (frame.event.sequence <= last) return; // already delivered during replay
          sent.set(lessonId, frame.event.sequence);
        }
        send(frame);
      } catch {
        request.failure("internal");
        ws.close(1011, "Internal error");
      }
    };

    function subscribe(lessonId: string, afterSequence: number): void {
      const latest = store.latestSequence(lessonId);
      if (latest === null) {
        request.failure("not_found");
        return send({ kind: "error", code: "not_found", message: `Unknown lesson ${lessonId}` });
      }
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
      try {
        if (!auth.identify(req, connection)) return unauthorized();
        let frame;
        try {
          if (isBinary) throw new Error("binary");
          frame = parseClientFrame(JSON.parse(String(data)));
        } catch {
          request.failure("invalid_frame");
          return send({ kind: "error", code: "bad_frame", message: "Unrecognized frame" });
        }
        if (frame.kind === "subscribe") subscribe(frame.lessonId, frame.afterSequence);
        else {
          bus.unsubscribe(frame.lessonId, deliver);
          sent.delete(frame.lessonId);
        }
      } catch {
        request.failure("internal");
        send({ kind: "error", code: "internal", message: "Internal error" });
      }
    });
    ws.on("close", () => {
      for (const lessonId of sent.keys()) bus.unsubscribe(lessonId, deliver);
      sent.clear();
    });
  }

  const server = createServer((req, res) => {
    withRequestLog("http", (request) => {
      res.setHeader(requestIdHeader, request.requestId);
      handle(req, res).catch(() => {
        request.failure("internal");
        res.destroy();
      });
    });
  });
  server.on("upgrade", (req, socket, head) => {
    withRequestLog("events", (request) => {
      try {
        upgrade(req, socket, head, request);
      } catch {
        request.failure("internal");
        socket.destroy();
      }
    });
  });

  return {
    settings,
    db,
    store,
    canvas,
    questions,
    observations,
    bank,
    packages,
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
          remote.setRelayEnabled(routePolicy.enabled("Relay"));
          resolveListen(port);
        });
      });
    },
    async close() {
      practice.close();
      remote.close();
      for (const client of remoteWss.clients) client.terminate();
      remoteWss.close();
      assessments.close();
      for (const client of wss.clients) client.terminate();
      wss.close();
      await new Promise<void>((done) => {
        if (!server.listening) return done();
        server.close(() => done());
        server.closeAllConnections();
      });
      coaching.close();
      chess.close();
      await codeRuns.close();
      await backupOperation?.catch(() => {});
      await turns.close();
      // Stop the embedded tutor runtime (e.g. the DAEX SDK client) before the library closes.
      try {
        await withTimeout(Promise.resolve(adapter.dispose?.()), 3000, "shutdown");
      } catch {
        logFailure("tutor_cleanup");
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
