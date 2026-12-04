/**
 * Phone pairing (S25-lite): the host's persistent identity, paired devices and their bearer tokens,
 * and the single active pairing code.
 *
 * - The host ID is created by migration 0024_devices on first run; its fingerprint is what a phone pins.
 * - A pairing code is 8 characters from Crockford base32 without I, L, O and U, shown as XXXX-XXXX.
 *   One code at a time, single use, short-lived, in memory only; 5 wrong attempts burn it.
 * - Redeeming it creates a device with its own random bearer token, stored only as its SHA-256 so it
 *   survives a host restart (unlike the Mac app's in-memory session) and can be revoked on its own.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { networkInterfaces } from "node:os";
import { type Database, utcnow } from "./db.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest();
const tokenHash = (token: string) => sha256(token).toString("hex");

/** Crockford base32 without I, L, O and U: no 0/O or 1/I/L confusion when read aloud or typed. */
export const PAIRING_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const MAX_CODE_FAILURES = 5;
/** Failed redeem attempts allowed across all codes per minute before every attempt is refused. */
export const MAX_FAILURES_PER_MINUTE = 20;
const LAST_SEEN_INTERVAL_MS = 60_000;

/** First 10 bytes of SHA-256(hostId), uppercase hex in groups of 4: "3FA2-91C0-…" (5 groups). */
export function hostFingerprint(hostId: string): string {
  return sha256(hostId).subarray(0, 10).toString("hex").toUpperCase().match(/.{4}/g)!.join("-");
}

/** Uppercase and drop spaces and dashes; null unless exactly 8 alphabet characters remain. */
export function normalizePairingCode(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 64) return null;
  const code = input.replace(/[\s-]/g, "").toUpperCase();
  return code.length === 8 && [...code].every((c) => PAIRING_ALPHABET.includes(c)) ? code : null;
}

/** A device name: trimmed, 1–64 characters, no control characters. Null when invalid. */
export function deviceName(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const name = input.trim();
  // eslint-disable-next-line no-control-regex
  if (!name || [...name].length > 64 || /[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

/** Non-internal IPv4 addresses of this Mac, i.e. where a phone on the LAN (or Tailscale) can reach it. */
export function lanAddresses(): string[] {
  const found: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal && !found.includes(a.address)) found.push(a.address);
  }
  return found;
}

export interface DeviceInfo {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string | null;
}

export class DeviceStore {
  readonly hostId: string;
  readonly fingerprint: string;
  /** deviceId → when last_seen_at was last written (ms), to write it at most once a minute. */
  private touched = new Map<string, number>();

  constructor(private readonly db: Database) {
    const row = db.read(() => db.get("SELECT host_id FROM host_identity WHERE id = 1"));
    if (!row) throw new Error("This library has no host identity (migration 0024_devices missing)");
    this.hostId = String(row.host_id);
    this.fingerprint = hostFingerprint(this.hostId);
  }

  /** Create a device and return its bearer token (shown once, never stored in plain text). */
  create(name: string, remote = false): { deviceId: string; token: string; remoteKey?: string } {
    const deviceId = `dev_${randomBytes(16).toString("hex")}`;
    const token = randomBytes(32).toString("base64url");
    const remoteKey = remote ? randomBytes(32).toString("base64url") : undefined;
    const at = utcnow();
    this.db.write(() => {
      this.db.run(
        "INSERT INTO devices (id, name, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
        deviceId, name, tokenHash(token), at, at,
      );
      if (remoteKey) this.db.run("INSERT INTO remote_devices (device_id, remote_key) VALUES (?, ?)", deviceId, remoteKey);
    });
    this.touched.set(deviceId, Date.now());
    return remoteKey ? { deviceId, token, remoteKey } : { deviceId, token };
  }

  /** The device a bearer token belongs to, unless revoked. Updates last_seen_at at most once a minute. */
  authenticate(token: string): string | null {
    const row = this.db.read(() => this.db.get("SELECT id FROM devices WHERE token_hash = ? AND revoked_at IS NULL", tokenHash(token)));
    if (!row) return null;
    const id = String(row.id);
    const at = Date.now();
    if (at - (this.touched.get(id) ?? 0) >= LAST_SEEN_INTERVAL_MS) {
      this.touched.set(id, at);
      this.db.write(() => this.db.run("UPDATE devices SET last_seen_at = ? WHERE id = ?", utcnow(), id));
    }
    return id;
  }

  remote(selector: string, relay: boolean): { id: string; key: string } | null {
    const column = relay ? "relay_id" : "device_id";
    const row = this.db.read(() => this.db.get(
      `SELECT device_id, remote_key FROM remote_devices WHERE ${column} = ?`, selector,
    ));
    return typeof row?.remote_key === "string" ? { id: String(row.device_id), key: row.remote_key } : null;
  }

  matches(deviceId: string, token: string): boolean {
    const row = this.db.read(() => this.db.get("SELECT token_hash FROM devices WHERE id = ?", deviceId));
    return typeof row?.token_hash === "string" &&
      timingSafeEqual(Buffer.from(row.token_hash, "hex"), sha256(token));
  }

  linkRelay(deviceId: string, relayId: string): boolean {
    return this.db.write(() => Boolean(this.db.get(
      `UPDATE remote_devices SET relay_id = ? WHERE device_id = ?
       AND EXISTS (SELECT 1 FROM devices WHERE id = ? AND revoked_at IS NULL)
       AND (relay_id IS NULL OR relay_id = ?)
       AND NOT EXISTS (SELECT 1 FROM remote_devices WHERE relay_id = ? AND device_id <> ?)
       RETURNING device_id`, relayId, deviceId, deviceId, relayId, relayId, deviceId,
    )));
  }

  /** Paired (not revoked) devices, oldest first. */
  list(): DeviceInfo[] {
    return this.db
      .read(() => this.db.all("SELECT id, name, created_at, last_seen_at FROM devices WHERE revoked_at IS NULL ORDER BY created_at, id"))
      .map((r) => ({
        id: String(r.id),
        name: String(r.name),
        createdAt: String(r.created_at),
        lastSeenAt: r.last_seen_at === null ? null : String(r.last_seen_at),
      }));
  }

  /** Revoke a paired device. Returns the revocation time, or null when there is no such paired device. */
  revoke(deviceId: string): string | null {
    const at = utcnow();
    return this.db.write(() => {
      const row = this.db.get("SELECT id FROM devices WHERE id = ? AND revoked_at IS NULL", deviceId);
      if (!row) return null;
      this.db.run("UPDATE devices SET revoked_at = ? WHERE id = ?", at, deviceId);
      this.touched.delete(deviceId);
      return at;
    });
  }
}

export interface PairingCode {
  /** Display form, "XXXX-XXXX". */
  code: string;
  expiresAt: string;
}

export type RedeemResult =
  | { ok: true; deviceId: string; token: string; remoteKey?: string }
  | { ok: false; reason: "pairing_failed" | "pairing_rate_limited" };

/** The one active pairing code. In memory only: a host restart cancels it. */
export class PairingManager {
  private active: { hash: Buffer; code: string; expiresAt: number; failures: number } | null = null;
  /** The last code was burned by too many wrong attempts; refuse until a new one is issued. */
  private burned = false;
  /** Times (ms) of recent failed attempts, for the global per-minute cap. */
  private failures: number[] = [];

  constructor(
    private readonly devices: DeviceStore,
    /** Seconds. */
    readonly ttl = 300,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Issue a new code, replacing any previous one. */
  issue(): PairingCode {
    const bytes = randomBytes(8);
    const code = [...bytes].map((b) => PAIRING_ALPHABET[b % 32]).join(""); // 256 % 32 = 0: unbiased
    this.active = { hash: sha256(code), code, expiresAt: this.clock() + this.ttl * 1000, failures: 0 };
    this.burned = false;
    return this.current()!;
  }

  cancel(): void {
    this.active = null;
    this.burned = false;
  }

  current(): PairingCode | null {
    if (this.active && this.active.expiresAt <= this.clock()) this.active = null;
    if (!this.active) return null;
    return { code: `${this.active.code.slice(0, 4)}-${this.active.code.slice(4)}`, expiresAt: new Date(this.active.expiresAt).toISOString() };
  }

  /** Redeem the active code for a new device named `name` (already validated). */
  redeem(input: unknown, name: string, remote = false): RedeemResult {
    const at = this.clock();
    this.failures = this.failures.filter((t) => t > at - 60_000);
    if (this.burned || this.failures.length >= MAX_FAILURES_PER_MINUTE) return { ok: false, reason: "pairing_rate_limited" };
    const active = this.current() ? this.active : null;
    const code = normalizePairingCode(input);
    // Compare hashes in constant time.
    if (active && code !== null && timingSafeEqual(sha256(code), active.hash)) {
      this.active = null;
      return { ok: true, ...this.devices.create(name, remote) };
    }
    this.failures.push(at);
    if (active && ++active.failures >= MAX_CODE_FAILURES) {
      this.active = null;
      this.burned = true;
      return { ok: false, reason: "pairing_rate_limited" };
    }
    return { ok: false, reason: "pairing_failed" };
  }
}
