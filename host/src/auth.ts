/** Loopback authentication: bootstrap credential → HTTP-only session cookie, plus Host/Origin checks. */
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { type Database, utcnow } from "./db.ts";

export const SESSION_COOKIE = "learnt_session";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const now = () => Date.now() / 1000;
const token = () => randomBytes(32).toString("base64url");

export class AuthManager {
  /** hash → expiry (seconds); in memory only, single use. */
  private bootstrap = new Map<string, number>();

  constructor(
    private readonly db: Database,
    readonly bootstrapTtl = 120,
    readonly sessionTtl = 30 * 24 * 3600,
  ) {}

  issueBootstrap(): string {
    const t = token();
    const at = now();
    for (const [h, exp] of this.bootstrap) if (exp <= at) this.bootstrap.delete(h);
    this.bootstrap.set(hash(t), at + this.bootstrapTtl);
    return t;
  }

  /** Exchange a bootstrap token for a new session token. Single use; expires quickly. */
  redeemBootstrap(bootstrap: string | null | undefined): string | null {
    if (!bootstrap) return null;
    const h = hash(bootstrap);
    const expiry = this.bootstrap.get(h);
    this.bootstrap.delete(h);
    if (expiry === undefined || expiry < now()) return null;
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
}

export function sessionCookie(req: IncomingMessage): string | null {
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

  check(req: Pick<IncomingMessage, "rawHeaders" | "method">, websocket: boolean): string | null {
    const hosts: string[] = [];
    const origins: string[] = [];
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i]!.toLowerCase();
      if (name === "host") hosts.push(req.rawHeaders[i + 1]!.toLowerCase());
      else if (name === "origin") origins.push(req.rawHeaders[i + 1]!);
    }
    if (hosts.length !== 1 || !this.hosts.has(hosts[0]!)) return "Host not allowed";
    if (origins.length > 1 || (origins.length === 1 && !this.origins.has(origins[0]!.toLowerCase()))) {
      return "Origin not allowed";
    }
    if (!origins.length && (websocket || UNSAFE.has(req.method ?? ""))) return "Origin required";
    return null;
  }
}
