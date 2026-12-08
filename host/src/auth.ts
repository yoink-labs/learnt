/**
 * Loopback authentication, plus Host/Origin checks.
 *
 * - Browser: a single-use bootstrap link → HTTP-only session cookie (stored, survives host restart).
 * - Native Mac client: the launcher hands the app a single-use launch token in its environment; the app
 *   exchanges it once for a bearer session token that both sides keep in memory only. A request that
 *   carries `Authorization` is authenticated by that header alone, never by a cookie, so a page can't
 *   ride a cookie by adding the header (and a cross-origin page can't add it without a CORS preflight,
 *   which the host never grants).
 * - Paired phone (S25-lite): a pairing code is exchanged for a per-device bearer token, stored hashed
 *   and persistent (host/src/devices.ts). A bearer that is not a native session is checked against it.
 * - LAN (only with --lan): a connection that did not arrive on loopback may only reach /api/v1, with no
 *   Origin and no cookie, and authenticates by a device bearer alone (LanGuard below).
 */
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { type Database, utcnow } from "./db.ts";
import type { DeviceStore } from "./devices.ts";

export const SESSION_COOKIE = "learnt_session";
const API_PREFIX = "/api/v1";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const now = () => Date.now() / 1000;
const token = () => randomBytes(32).toString("base64url");

export type BootstrapKind = "browser" | "native";

/** Who a request is: the browser (cookie), the native Mac client (in-memory bearer) or a paired device. */
export type Principal = { kind: "browser" } | { kind: "native" } | { kind: "device"; deviceId: string };

/** Where a connection arrived: on loopback, or (with --lan) on another interface. */
export type Route = "loopback" | "lan";

export interface NativeSession {
  token: string;
  /** Idle lifetime in seconds; every authenticated request extends it. */
  expiresIn: number;
}

export class AuthManager {
  /** hash → expiry (seconds) and who may redeem it; in memory only, single use. */
  private bootstrap = new Map<string, { expiry: number; kind: BootstrapKind }>();
  /** Native bearer sessions: hash → idle expiry (seconds). In memory only: a host restart signs the app out. */
  private native = new Map<string, { expiry: number; cookie: string }>();
  private embedded = new Map<string, string>(); // cookie hash → parent native session hash

  private dropNative(key: string) {
    const session = this.native.get(key);
    if (session) this.embedded.delete(hash(session.cookie));
    this.native.delete(key);
  }

  constructor(
    private readonly db: Database,
    readonly bootstrapTtl = 120,
    readonly sessionTtl = 30 * 24 * 3600,
    readonly nativeIdleTtl = 12 * 3600,
  ) {}

  /** Paired devices; when unset, device bearers never authenticate. */
  devices: DeviceStore | null = null;

  /** A single-use credential: a browser sign-in link token, or a native app launch token. */
  issueBootstrap(kind: BootstrapKind = "browser"): string {
    const t = token();
    const at = now();
    for (const [h, b] of this.bootstrap) if (b.expiry <= at) this.bootstrap.delete(h);
    this.bootstrap.set(hash(t), { expiry: at + this.bootstrapTtl, kind });
    return t;
  }

  /** Consume a bootstrap token of the given kind. Any presentation burns it, even with the wrong kind. */
  private consume(bootstrap: string | null | undefined, kind: BootstrapKind): boolean {
    if (!bootstrap) return false;
    const h = hash(bootstrap);
    const entry = this.bootstrap.get(h);
    this.bootstrap.delete(h);
    return entry !== undefined && entry.kind === kind && entry.expiry >= now();
  }

  /** Exchange a browser bootstrap token for a new cookie session token. Single use; expires quickly. */
  redeemBootstrap(bootstrap: string | null | undefined): string | null {
    if (!this.consume(bootstrap, "browser")) return null;
    return this.issueBrowserSession();
  }

  private issueBrowserSession(): string {
    const session = token();
    this.db.write(() => {
      this.db.run("DELETE FROM sessions WHERE expires_at < ?", now());
      this.db.run(
        "INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)",
        hash(session),
        utcnow(),
        now() + this.sessionTtl,
      );
    });
    return session;
  }

  validSession(session: string | null | undefined): boolean {
    if (!session) return false;
    const row = this.db.read(() => this.db.get("SELECT expires_at FROM sessions WHERE token_hash = ?", hash(session)));
    return row !== undefined && Number(row.expires_at) > now();
  }

  /** Exchange a native launch token for a bearer session token. Single use; the token never touches disk. */
  redeemNativeLaunch(launch: string | null | undefined): NativeSession | null {
    if (!this.consume(launch, "native")) return null;
    const at = now();
    for (const [h, session] of this.native) if (session.expiry <= at) this.dropNative(h);
    const session = token();
    const cookie = token();
    this.native.set(hash(session), { expiry: at + this.nativeIdleTtl, cookie });
    this.embedded.set(hash(cookie), hash(session));
    return { token: session, expiresIn: this.nativeIdleTtl };
  }

  validNativeSession(session: string | null | undefined): boolean {
    if (!session) return false;
    return this.touchNative(hash(session));
  }

  embeddedCookie(session: string | null | undefined): string | null {
    if (!session || !this.validNativeSession(session)) return null;
    const parent = hash(session);
    const { cookie } = this.native.get(parent)!;
    this.embedded.set(hash(cookie), parent);
    return cookie;
  }

  private touchNative(h: string): boolean {
    const entry = this.native.get(h);
    const at = now();
    if (!entry || entry.expiry <= at) {
      this.dropNative(h);
      return false;
    }
    entry.expiry = at + this.nativeIdleTtl; // sliding: an open window stays signed in
    return true;
  }

  sessionCounts(): { webSessions: number; macSessions: number } {
    const at = now();
    return {
      webSessions: Number(this.db.get("SELECT count(*) AS count FROM sessions WHERE expires_at > ?", at)?.count ?? 0),
      macSessions: [...this.native.values()].filter((session) => session.expiry > at).length,
    };
  }

  signOut(req: Pick<IncomingMessage, "headers" | "rawHeaders">): void {
    const bearer = bearerToken(req);
    if (bearer) this.dropNative(hash(bearer));
    else {
      const cookie = sessionCookie(req);
      if (cookie) {
        const cookieHash = hash(cookie);
        const parent = this.embedded.get(cookieHash);
        this.embedded.delete(cookieHash);
        const native = parent && this.native.get(parent);
        if (native) native.cookie = token();
        this.db.write(() => this.db.run("DELETE FROM sessions WHERE token_hash = ?", hash(cookie)));
      }
    }
  }

  /** A request is authenticated by its bearer token if it sends `Authorization`, else by its session cookie. */
  authenticate(req: Pick<IncomingMessage, "rawHeaders" | "headers">): boolean {
    return this.identify(req) !== null;
  }

  /**
   * Who the request is, or null when unauthenticated. A bearer is a native session or else a paired
   * device's token. On the LAN only a device bearer counts: never a cookie or a native session.
   */
  identify(req: Pick<IncomingMessage, "rawHeaders" | "headers">, route: Route = "loopback"): Principal | null {
    const bearer = bearerToken(req);
    if (bearer === undefined) {
      if (route !== "loopback") return null;
      const cookie = sessionCookie(req);
      const parent = cookie && this.embedded.get(hash(cookie));
      const valid = parent ? this.touchNative(parent) : this.validSession(cookie);
      return valid ? { kind: "browser" } : null;
    }
    if (!bearer) return null;
    if (route === "loopback" && this.validNativeSession(bearer)) return { kind: "native" };
    const deviceId = this.devices?.authenticate(bearer) ?? null;
    return deviceId ? { kind: "device", deviceId } : null;
  }
}

/**
 * The bearer token from the request's Authorization header(s): undefined when there is none,
 * null when it is present but malformed or duplicated (which never authenticates).
 */
export function bearerToken(req: Pick<IncomingMessage, "rawHeaders">): string | null | undefined {
  const values: string[] = [];
  for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i]!.toLowerCase() === "authorization") values.push(req.rawHeaders[i + 1]!);
  }
  if (!values.length) return undefined;
  if (values.length > 1) return null;
  const m = /^Bearer ([A-Za-z0-9_-]{16,256})$/.exec(values[0]!.trim());
  return m ? m[1]! : null;
}

export function sessionCookie(req: Pick<IncomingMessage, "headers">): string | null {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === SESSION_COOKIE) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null; // a malformed cookie is simply not a session
      }
    }
  }
  return null;
}

export function loopbackHosts(port: number, extra: Iterable<string> = []): Set<string> {
  return new Set([`127.0.0.1:${port}`, `localhost:${port}`, ...extra]);
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Reject requests whose Host or Origin is not the loopback origin (DNS rebinding / CSRF / CSWSH).
 * Reads raw headers so a duplicated Host or Origin can't slip past. Returns the reason, or null.
 *
 * Host must always match. An Origin, when sent, must always match. A missing Origin is refused for
 * writes and WebSockets unless the request carries `Authorization`: a native client authenticates by
 * bearer token rather than an ambient cookie, so there is nothing for a cross-site request to forge.
 */
export class HostOriginGuard {
  private hosts = new Set<string>();
  private origins = new Set<string>();

  constructor(allowedHosts: Iterable<string> = []) {
    this.allow(allowedHosts);
  }

  allow(allowedHosts: Iterable<string>): void {
    this.hosts = new Set([...allowedHosts].map((h) => h.toLowerCase()));
    this.origins = new Set([...this.hosts].map((h) => `http://${h}`));
  }

  /** `originOptional`: a missing Origin is fine on this route (POST /auth/pair, which refuses any Origin itself). */
  check(req: Pick<IncomingMessage, "rawHeaders" | "method">, websocket: boolean, originOptional = false): string | null {
    const hosts: string[] = [];
    const origins: string[] = [];
    let authorization = false;
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i]!.toLowerCase();
      if (name === "host") hosts.push(req.rawHeaders[i + 1]!.toLowerCase());
      else if (name === "origin") origins.push(req.rawHeaders[i + 1]!);
      else if (name === "authorization") authorization = true;
    }
    if (hosts.length !== 1 || !this.hosts.has(hosts[0]!)) return "Host not allowed";
    if (origins.length > 1 || (origins.length === 1 && !this.origins.has(origins[0]!.toLowerCase()))) {
      return "Origin not allowed";
    }
    if (!origins.length && !authorization && !originOptional && (websocket || UNSAFE.has(req.method ?? ""))) return "Origin required";
    return null;
  }
}

const LOOPBACK = new Set(["127.0.0.1", "::ffff:127.0.0.1", "::1"]);

/** A connection's route by the local address it arrived on. */
export function connectionRoute(req: { socket: { localAddress?: string | undefined } }): Route {
  return LOOPBACK.has(req.socket.localAddress ?? "") ? "loopback" : "lan";
}

/**
 * Rules for a connection that arrived on a LAN interface (the host only listens there with --lan):
 * only /api/v1 (and its event socket), no Origin (no web page, ever), no cookie, an Authorization
 * header except on POST /auth/pair, and a Host equal to the address and port the connection reached.
 * Authentication itself (a device bearer only) is `AuthManager.identify(req, "lan")`.
 */
export class LanGuard {
  constructor(public port = 0) {}

  check(
    req: Pick<IncomingMessage, "rawHeaders" | "url"> & { socket: { localAddress?: string | undefined } },
    websocket: boolean,
  ): { status: number; reason: string } | null {
    let path: string;
    try {
      path = new URL(req.url ?? "/", "http://lan.invalid").pathname;
    } catch {
      return { status: 400, reason: "Malformed request target" };
    }
    if (path !== API_PREFIX && !path.startsWith(`${API_PREFIX}/`)) return { status: 404, reason: "Not available on the LAN" };
    if (path === `${API_PREFIX}/auth/native`) return { status: 403, reason: "Not available on the LAN" };
    if (websocket && path !== `${API_PREFIX}/events` && path !== `${API_PREFIX}/remote`) return { status: 404, reason: "Not found" };
    const hosts: string[] = [];
    let origin = false;
    let cookie = false;
    let authorization = false;
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i]!.toLowerCase();
      if (name === "host") hosts.push(req.rawHeaders[i + 1]!.toLowerCase());
      else if (name === "origin") origin = true;
      else if (name === "cookie") cookie = true;
      else if (name === "authorization") authorization = true;
    }
    const local = (req.socket.localAddress ?? "").replace(/^::ffff:/, "");
    if (hosts.length !== 1 || !local || hosts[0] !== `${local}:${this.port}`) return { status: 403, reason: "Host not allowed" };
    if (origin) return { status: 403, reason: "Web pages can't use learnt over the LAN" };
    if (cookie) return { status: 403, reason: "Cookies are not accepted over the LAN" };
    if (!authorization && path !== `${API_PREFIX}/auth/pair` && !(websocket && path === `${API_PREFIX}/remote`)) return { status: 401, reason: "Pair this device first" };
    return null;
  }
}
