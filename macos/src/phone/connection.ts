/**
 * The phone's connection to the Mac (S25): pair with a single-use code for a per-device credential kept in the
 * Keychain, pin the Mac's fingerprint, then use the shared host API and lesson feed with that bearer.
 */
import {
  API_PREFIX,
  CLIENT_ID_PATTERN,
  createHostApi,
  HttpError,
  RemoteClient,
  normalizePairingCode,
  sameFingerprint,
  type PairedHost,
  type PairResponse,
  type SessionInfo,
} from '@learnt/protocol';
import type { AssetSource } from '../AssetImage';
import type { HostConnection } from '../host';
import { openDeviceSocket, openRemoteSocket } from './eventSocket';
import { relayFetch, remoteCrypto } from './relay';
import { store } from './store';

const PAIRED_KEY = 'paired-host';
const CLIENT_KEY = 'learnt.clientId';

export async function loadPaired(): Promise<PairedHost | null> {
  try {
    const raw = await store.getSecret(PAIRED_KEY);
    return raw ? (JSON.parse(raw) as PairedHost) : null;
  } catch {
    return null;
  }
}

export const savePaired = (host: PairedHost) => store.setSecret(PAIRED_KEY, JSON.stringify(host));
export const clearPaired = () => store.removeSecret(PAIRED_KEY).catch(() => {});

/** This phone's client ID for per-client view state (drafts, reading position). */
export async function phoneClientId(): Promise<string> {
  const existing = await store.getItem(CLIENT_KEY).catch(() => null);
  if (existing && CLIENT_ID_PATTERN.test(existing)) return existing;
  const hex = () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0');
  const id = `ios_${hex()}${hex()}${hex()}${hex()}`;
  await store.setItem(CLIENT_KEY, id).catch(() => {});
  return id;
}

export interface PendingPairing {
  host: PairedHost;
  /** The link's fingerprint matched; a typed code asks the learner to compare instead. */
  verifiedByLink: boolean;
}

/** Trade a pairing code for this device's credential. Nothing is saved until the learner confirms. */
export async function exchangeCode(baseUrl: string, code: string, linkFingerprint: string | null): Promise<PendingPairing> {
  const name = (await store.deviceName().catch(() => 'iPhone')).slice(0, 64) || 'iPhone';
  let res: Response;
  try {
    res = await fetch(`${baseUrl}${API_PREFIX}/auth/pair`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: normalizePairingCode(code), name, remoteVersion: 1 }),
    });
  } catch {
    throw new HttpError(0, 'network', `Can't reach a Mac at ${baseUrl}. Is learnt running there, and is this phone on the same network?`);
  }
  const body = (await res.json().catch(() => null)) as (PairResponse & { error?: { code: string; message: string } }) | null;
  if (!res.ok || !body?.token) {
    const code = body?.error?.code ?? 'http_error';
    const message =
      code === 'pairing_failed'
        ? "That code didn't work. It may have expired or been used already — create a new one on the Mac."
        : code === 'pairing_rate_limited'
          ? 'Too many attempts. Create a new code on the Mac.'
          : body?.error?.message ?? `Pairing failed (${res.status}).`;
    throw new HttpError(res.status, code, message);
  }
  if (linkFingerprint && !sameFingerprint(linkFingerprint, body.fingerprint)) {
    throw new HttpError(409, 'fingerprint_mismatch', "The Mac that answered doesn't match the pairing link's fingerprint. Nothing was saved.");
  }
  return {
    host: {
      baseUrl, token: body.token, deviceId: body.deviceId, fingerprint: body.fingerprint,
      hostName: body.hostName ?? null, remote: body.remote,
    },
    verifiedByLink: linkFingerprint !== null,
  };
}

export type { AssetSource };
export type PhoneConnection = Pick<HostConnection, 'api' | 'openSocket'> & {
  remote?: RemoteClient;
  /** Resolve a canvas asset to an `<Image>` source. In remote mode this fetches over the encrypted channel. */
  loadAsset: (assetHash: string) => Promise<AssetSource>;
};

export function connection(paired: PairedHost): PhoneConnection {
  const authorization = `Bearer ${paired.token}`;
  if (paired.remote) {
    const remote = new RemoteClient(paired, { crypto: remoteCrypto, sign: remoteCrypto.sign, open: openRemoteSocket, relayFetch });
    const cache = new Map<string, Promise<AssetSource>>();
    const loadAsset = (assetHash: string): Promise<AssetSource> => {
      const existing = cache.get(assetHash);
      if (existing) return existing;
      const pending = (async (): Promise<AssetSource> => {
        const res = await remote.request(`${API_PREFIX}/assets/${encodeURIComponent(assetHash)}`, { method: 'GET' });
        if (!res.ok) throw new HttpError(res.status, 'asset_failed', `Could not load asset (${res.status})`);
        const mime = (res.headers.get('content-type') ?? 'image/png').split(';')[0]!.trim() || 'image/png';
        const body = await res.text();
        return { uri: `data:${mime};base64,${body}` };
      })().catch((err) => {
        cache.delete(assetHash);
        throw err;
      });
      cache.set(assetHash, pending);
      return pending;
    };
    return {
      remote,
      api: createHostApi({ fetch: remote.request }),
      openSocket: remote.events,
      loadAsset,
    };
  }
  return {
    api: createHostApi({ baseUrl: paired.baseUrl, credentials: 'omit', headers: () => ({ authorization }) }),
    openSocket: () => openDeviceSocket(`${paired.baseUrl.replace(/^http/, 'ws')}${API_PREFIX}/events`, authorization),
    // Legacy non-remote S25/S26 pairing keeps direct LAN image loads.
    loadAsset: async (assetHash) => ({
      uri: `${paired.baseUrl}${API_PREFIX}/assets/${encodeURIComponent(assetHash)}`,
      headers: { Authorization: authorization },
    }),
  };
}

export type Check =
  | { kind: 'connected'; session: SessionInfo }
  | { kind: 'revoked'; message: string }
  | { kind: 'wrong_host'; message: string }
  | { kind: 'unreachable'; message: string };

/** Check a saved credential: connected, revoked or expired (back to pairing), another Mac, or unreachable (retry). */
export async function check(paired: PairedHost, conn: PhoneConnection): Promise<Check> {
  const where = paired.baseUrl.replace(/^https?:\/\//, '');
  try {
    const session = (await conn.api.session()) as SessionInfo;
    if (!session.fingerprint || !sameFingerprint(session.fingerprint, paired.fingerprint)) {
      return { kind: 'wrong_host', message: `The Mac at ${where} isn't the one this phone paired with (its fingerprint changed). Pair again.` };
    }
    return { kind: 'connected', session };
  } catch (err) {
    if ((err as { status?: number }).status === 401) {
      return { kind: 'revoked', message: "This phone's pairing was revoked or has expired. Pair it again from Devices on the Mac." };
    }
    return { kind: 'unreachable', message: conn.remote?.connectionIssue ?? `Can't reach the Mac at ${where}. Make sure learnt is running and one of its routes is available.` };
  }
}
