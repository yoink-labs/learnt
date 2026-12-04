import { lessonAssets, removeLessonAsset, renameLessonAsset } from "./lessonAssets.ts";
import { AssetStore, readImage } from "./assets.ts";
/** The host: versioned API, event WebSocket, bootstrap exchange and the built web UI, all on one origin. */
import { closeSync, constants, mkdirSync, openSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { SEARCH_FILTERS, isBankCommand, isCoachingCommand, isHistoryCommand, isObjectCommand, isObservationCommand, isQuestionCommand, type ServerFrame, type TutorInfo } from "@learnt/protocol";
import type { TutorAdapter } from "@learnt/bridge";
import { WebSocketServer, type WebSocket } from "ws";
import { AuthManager, bearerToken, HostOriginGuard, loopbackHosts, SESSION_COOKIE } from "./auth.ts";
import { EventBus, type Subscriber } from "./bus.ts";
import { CanvasStore, canvasRoute, LEARNER } from "./canvas.ts";
import { dbPath, type Settings } from "./config.ts";
import { Database, lockLibrary } from "./db.ts";
import {
  InvalidPayload,
  parseClientFrame,
  parseCreateLesson,
  parseExplorationCommand,
  parseLessonCommand,
  parseStudyCommand,
  parseSharedStudy,
  parseSettingsCommand,
  parseTutorRouting,
  parseRenameAsset,
  pyStrip,
  SCHEMA_VERSION,
} from "./protocol.ts";
import { NotebookStore, notebookRoute } from "./notebook.ts";
import { QuestionStore, questionRoute } from "./questions.ts";
import { ObservationStore, observationRoute } from "./observations.ts";
import { BankStore, bankRoute } from "./bank.ts";
import { parseClientId, parseReadingUpdate, ReadingStore } from "./reading.ts";
import { CommandRejected, newId, tutorMessageText, Store } from "./store.ts";
import { LibrarySearch } from "./search.ts";
import { loadAdapter } from "./tutor.ts";
import { ExplorationStore } from "./explorations.ts";
import { StudyStore } from "./study.ts";
import { LibrarySettings } from "./settings.ts";
import { TurnService } from "./turns.ts";
import { CoachingService } from "./coaching.ts";
import type { WorkClock } from "./workPause.ts";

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
  bank: BankStore;
  reading: ReadingStore;
  auth: AuthManager;
  bus: EventBus;
  turns: TurnService;
  adapter: TutorAdapter;
  server: Server;
  /** Bind 127.0.0.1 and resolve with the bound port (settings.port 0 picks a free one). */
  listen(): Promise<number>;
  close(): Promise<void>;
}

interface HostOptions {
  adapter?: TutorAdapter;
  openTimeoutMs?: number;
  idleTimeoutMs?: number;
  workClock?: WorkClock;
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
  const bank = new BankStore(store, canvas);
  const notebook = new NotebookStore(store);
  const reading = new ReadingStore(db);
  const library = new LibrarySearch(db);
  // A turn left streaming by a previous process can never finish: mark it interrupted.
  const restarted = store.interruptIncompleteTurns();
  if (restarted.length) console.info(`[learnt] marked ${restarted.length} incomplete turn(s) interrupted after restart`);
  const auth = new AuthManager(db, settings.bootstrapTtl, settings.sessionTtl);
  const bus = new EventBus();
  const adapter = opts.adapter ?? loadAdapter(settings.adapter, settings.dataDir);
  const coaching = new CoachingService(canvas, questions, observations, bus, adapter, opts.workClock);
  const turns = new TurnService(store, bus, adapter, opts.openTimeoutMs, opts.idleTimeoutMs);
  turns.canvas = canvas;
  turns.assets = assets;
  turns.questions = questions;
  turns.coaching = coaching;
  turns.observations = observations;
  turns.bank = bank;
  turns.notebook = notebook;
  const librarySettings = new LibrarySettings(store, turns.router, observations);
  turns.librarySettings = librarySettings;
  const study = new StudyStore(store, questions, librarySettings);
  turns.study = study;
  const explorations = new ExplorationStore(store, canvas, study);
  const guard = new HostOriginGuard(loopbackHosts(settings.port, settings.extraHosts));

  const requireSession = (req: IncomingMessage) => {
    if (!auth.authenticate(req)) {
      throw new CommandRejected("unauthorized", "Open learnt from its launcher to sign in.", 401);
    }
  };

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
    res.writeHead(303, {
      location: "/?mac=1#/lessons/" + encodeURIComponent(lessonId),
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
      return { adapter: settings.adapter, readiness, models, ...config() };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { adapter: settings.adapter, readiness: { ready: false, adapter: settings.adapter, provider: null, detail },
        models: [], ...config() };
    }
  }

  // ------------------------------------------------------------ API

  async function api(req: IncomingMessage, res: ServerResponse, method: string, path: string, query: URLSearchParams): Promise<void> {
    requireSession(req);
    const route = path.slice(API.length);
    const get = method === "GET" || method === "HEAD";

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
    if (route === "/session" && get) {
      return sendJson(res, 200, {
        authenticated: true,
        schemaVersion: SCHEMA_VERSION,
        adapter: settings.adapter,
        demo: settings.adapter === "demo",
      });
    }
    if (route === "/session/sign-out" && method === "POST") {
      auth.signOut(req);
      return sendJson(res, 200, { ok: true }, {
        "set-cookie": `${SESSION_COOKIE}=; HttpOnly; Max-Age=0; Path=/; SameSite=strict`,
        "cache-control": "no-store",
      });
    }
    if (route === "/settings" && get) {
      const tutor = await tutorInfo();
      const account = { client: bearerToken(req) === undefined ? "web" as const : "mac" as const, ...auth.sessionCounts() };
      return sendJson(res, 200, librarySettings.snapshot(tutor, account), { "cache-control": "no-store" });
    }
    if (route === "/settings/commands" && method === "POST") {
      const command = parseSettingsCommand(await readJson(req));
      const prior = librarySettings.replay(command);
      if (prior) return sendJson(res, 200, prior);
      const models = command.kind === "routing.set" && (command.routing.tutors.length || command.routing.backgroundModel)
        ? await withTimeout(adapter.catalog(), TUTOR_TIMEOUT_MS, "catalog") : [];
      return sendJson(res, 200, librarySettings.apply(command, models));
    }
    if (route === "/settings/events" && get) {
      const after = Number(query.get("after") ?? 0);
      if (!Number.isSafeInteger(after) || after < 0) throw new InvalidPayload("after: expected a non-negative event sequence");
      return sendJson(res, 200, { events: librarySettings.events(after), latestSequence: librarySettings.sequence }, { "cache-control": "no-store" });
    }
    if (route === "/settings/instructions" && get) {
      return sendJson(res, 200, librarySettings.effective(query.get("lesson"), query.get("focus") ?? undefined), { "cache-control": "no-store" });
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
    if (route === "/search" && get) {
      const filter = query.get("filter") ?? "all";
      if (!(SEARCH_FILTERS as readonly string[]).includes(filter)) {
        return sendError(res, 400, "bad_request", `filter: expected one of ${SEARCH_FILTERS.join(", ")}`);
      }
      return sendJson(res, 200, library.search(query.get("q") ?? "", filter as (typeof SEARCH_FILTERS)[number]));
    }
    if (route === "/tutor" && get) return sendJson(res, 200, await tutorInfo());
    if (route === "/equations" && get) {
      return sendJson(res, 200, { matches: store.findEquations(query.get("q") ?? "") });
    }
    if (route === "/continue" && get) {
      return sendJson(res, 200, reading.continuePreview(parseClientId(query.get("client"))));
    }
    if (route === "/study" && get) return sendJson(res, 200, study.library());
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
    const exportRoute = /^\/study\/([^/]+)\/export$/.exec(route);
    if (exportRoute && get) {
      const schedule = query.get("schedule") ?? "flexible";
      if (schedule !== "fixed" && schedule !== "flexible") throw new InvalidPayload("Choose a flexible or fixed schedule.");
      const share = study.export(decodeURIComponent(exportRoute[1]!), schedule, query.get("prompt") === "true", query.get("guidance") === "true");
      return sendJson(res, 200, share, { "cache-control": "no-store" });
    }
    const goalRoute = /^\/study\/([^/]+)$/.exec(route);
    if (goalRoute && get) return sendJson(res, 200, study.plan(decodeURIComponent(goalRoute[1]!)));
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
    const lessonAssetRoute = /^\/lessons\/([^/]+)\/assets(?:\/([a-f0-9]{64}))?$/.exec(route);
    if (lessonAssetRoute) {
      const lessonId = decodeURIComponent(lessonAssetRoute[1]!);
      const hash = lessonAssetRoute[2];
      const page = Number(query.get("page") ?? 0);
      if (!Number.isSafeInteger(page) || page < 0) throw new InvalidPayload("Invalid asset page.");
      if (get && !hash) return sendJson(res, 200, { assets: lessonAssets(store, lessonId) });
      if (method === "PATCH" && hash) {
        renameLessonAsset(store, lessonId, hash, page, pyStrip(parseRenameAsset(await readJson(req)).name));
        return sendJson(res, 200, { renamed: true });
      }
      if (method === "DELETE" && hash) {
        removeLessonAsset(store, lessonId, hash, page, query.get("confirmation"));
        return sendJson(res, 200, { deleted: true });
      }
    }
    const lessonRoute = /^\/lessons\/([^/]+)\/(snapshot|commands|reading|equations|explorations)$/.exec(route);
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
          const outcome = db.write(() => {
            const sent = store.sendMessageIn(lessonId, cmd, noteId
              ? () => coaching.prepareReply(lessonId, noteId, cmd.commandId)
              : undefined);
            if (sent.fresh && !noteId && !cmd.purpose && !cmd.selection) {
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
    const reason = guard.check(req, false);
    if (reason) return sendError(res, 403, "forbidden", reason);
    const method = req.method ?? "GET";
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      return sendError(res, 400, "bad_request", "Malformed request target");
    }
    const path = url.pathname;
    try {
      if (path === "/auth/bootstrap" && method === "GET") return bootstrap(res, url);
      if (path === "/auth/embedded" && method === "GET") return embeddedExchange(req, res, url);
      if (path === `${API}/auth/native`) return nativeExchange(req, res, method);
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
    if (guard.check(req, true)) return reject(403, "Forbidden");
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("error", () => ws.terminate());
      // Accept, then close with 4401 so the client can tell "signed out" from "host down".
      if (!auth.authenticate(req)) return ws.close(4401, "unauthorized");
      events(ws, req);
    });
  }

  function events(ws: WebSocket, req: IncomingMessage): void {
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
      if (!auth.authenticate(req)) return ws.close(4401, "unauthorized");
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
      if (!auth.authenticate(req)) return ws.close(4401, "unauthorized");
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
    bank,
    reading,
    auth,
    bus,
    turns,
    adapter,
    server,
    listen() {
      return new Promise((resolveListen, rejectListen) => {
        server.once("error", rejectListen);
        // Loopback only. Never bind a public interface.
        server.listen(settings.port, "127.0.0.1", () => {
          server.off("error", rejectListen);
          const port = (server.address() as AddressInfo).port;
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
      coaching.close();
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
