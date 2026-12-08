/**
 * Pairing a device with the Mac (S25), client side: what a phone keeps, and the pure rules for reading what
 * the learner types or a learnt:// link carries. Framework-free so the rules are unit-tested.
 */
import type { RemoteCredentials, RemoteOffer } from "./remote.ts";
import type { ReadingState } from "./reading.ts";

/** What a paired device keeps (in secure storage): the host, its per-device bearer and the pinned fingerprint. */
export interface PairedHost {
  baseUrl: string;
  token: string;
  deviceId: string;
  fingerprint: string;
  hostName: string | null;
  remote?: RemoteOffer;
  relay?: RemoteCredentials;
}

/** POST /api/v1/auth/pair response. */
export interface PairResponse {
  token: string;
  deviceId: string;
  hostId?: string;
  fingerprint: string;
  hostName?: string;
  remote?: RemoteOffer;
}

/** "192.168.1.5:8765", " http://mac.local:8765/ " → "http://…:port" without a trailing slash; null when unusable. */
export function normalizeHostUrl(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (!s.includes("://")) s = `http://${s}`;
  s = s.replace(/\/+$/, "");
  const m = /^(https?):\/\/([^/?#\s]+)$/i.exec(s);
  if (!m) return null;
  const hostPort = m[2]!;
  if (!/^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?$/i.test(hostPort)) return null;
  return `${m[1]!.toLowerCase()}://${hostPort}`;
}

/** Codes look like "K7QM-2D9X"; any case, spaces or dashes are accepted (the host reads them the same way). */
export function normalizePairingCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Fingerprints compare without separators or case; an empty one never matches. */
export function sameFingerprint(a: string, b: string): boolean {
  const n = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return n(a) !== "" && n(a) === n(b);
}

export interface PairingLink {
  host: string | null;
  code: string;
  fingerprint: string | null;
}

/** learnt://pair?host=<url>&code=<code>&fp=<fingerprint> → its parts, or null for anything else. */
export function parsePairingLink(url: string): PairingLink | null {
  const m = /^learnt:\/\/pair\/?\?(.*)$/i.exec(url.trim());
  if (!m) return null;
  const params = new Map<string, string>();
  for (const part of m[1]!.split("&")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    try {
      params.set(part.slice(0, eq), decodeURIComponent(part.slice(eq + 1).replace(/\+/g, " ")));
    } catch {
      return null;
    }
  }
  const code = params.get("code");
  if (!code) return null;
  const host = params.get("host");
  return { code, host: host ? normalizeHostUrl(host) : null, fingerprint: params.get("fp") || null };
}

/** A client ID the host accepts (letters, digits, _ -; up to 128). */
export const CLIENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** A draft kept on the device: its text and the device's clock when it was written. */
export interface LocalDraft {
  text: string;
  at: number;
}

/**
 * Which draft to show when a lesson opens: the newer of the host's and the device's (by the writing client's
 * clock). `resend` is set when the device's copy is newer and differs, typed while the Mac was unreachable.
 */
export function newerDraft(local: LocalDraft | null, host: Pick<ReadingState, "draft" | "draftAt"> | null): { text: string; at: number; resend: boolean } {
  const hostAt = host?.draftAt ?? 0;
  if (local && local.at > hostAt) return { text: local.text, at: local.at, resend: local.text !== (host?.draft ?? "") };
  return { text: host?.draft ?? "", at: hostAt, resend: false };
}
