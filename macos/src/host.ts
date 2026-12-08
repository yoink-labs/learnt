/**
 * The native client's connection to the learnt host: trade the launcher's single-use launch token
 * for a bearer session (held in memory only), then use the shared host API and lesson feed.
 */
import { NativeModules } from 'react-native';
import { PACKAGED_LIBRARY, recentLessons } from './recentLessonStorage';
import { API_PREFIX, createHostApi, HttpError, type HostApi, type SocketLike } from '@learnt/protocol';

export interface HostConnection {
  recentLibrary?: { slot: string; fingerprint: string; asset: (hash: string, signal: AbortSignal) => Promise<Response> };
  hostUrl: string;
  api: HostApi;
  imageSource: (hash: string) => { uri: string; headers: { authorization: string } };
  openSocket: () => SocketLike;
}

export interface MacHostConnection extends HostConnection {
  activateClassroom: () => Promise<void>;
}

export interface RestoredLibraryLaunch {
  hostUrl: string;
  token: string;
}

export type SettingsConnection = Pick<HostConnection, "hostUrl" | "api" | "recentLibrary">;

/** Only a loopback host is accepted: the token must never leave this Mac. */
export function loopbackUrl(raw: string | undefined): string | null {
  const m = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})\/?$/.exec(raw ?? '');
  if (!m) return null;
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `http://${m[1]}:${port}`;
}

let exchanged: Promise<MacHostConnection> | null = null;

/**
 * Exchange the launch token once per process. React may mount twice and Fast Refresh may re-run
 * modules, so the promise is memoised: a single-use token is only ever presented once.
 */
export function connect(hostUrl: string | undefined, defaultPackagedLibrary = false): Promise<MacHostConnection> {
  if (!exchanged) {
    exchanged = (async () => {
      const launchToken: string | null = await NativeModules.LearntLaunch.takeToken();
      const conn = await exchange(hostUrl, launchToken, defaultPackagedLibrary).catch(async (error) => {
        if (defaultPackagedLibrary && (error.status === 401 || error.status === 403)) {
          await recentLessons.bind(PACKAGED_LIBRARY, undefined);
        }
        throw error;
      });
      await conn.activateClassroom();
      return conn;
    })();
  }
  return exchanged;
}

export function connectRestoredLibrary(launch: RestoredLibraryLaunch): Promise<MacHostConnection> {
  return exchange(launch.hostUrl, launch.token);
}

async function exchange(rawUrl: string | undefined, launchToken: string | null, defaultPackagedLibrary = false): Promise<MacHostConnection> {
  const hostUrl = loopbackUrl(rawUrl);
  if (!hostUrl || !launchToken) {
    throw new HttpError(401, 'not_launched', 'Open the Mac app from the learnt launcher: make run-mac');
  }
  let res: Response;
  try {
    res = await fetch(`${hostUrl}${API_PREFIX}/auth/native`, {
      method: 'POST',
      credentials: 'omit',
      headers: { authorization: `Bearer ${launchToken}` },
    });
  } catch {
    throw new HttpError(0, 'network', `Can't reach the learnt host at ${hostUrl}.`);
  }
  if (!res.ok) {
    throw new HttpError(res.status, 'unauthorized', 'This launch has expired. Quit and open the Mac app from the launcher again.');
  }
  const { token } = (await res.json()) as { token: string };
  const authorization = `Bearer ${token}`;
  const api = createHostApi({ baseUrl: hostUrl, credentials: 'omit', headers: () => ({ authorization }) });
  const { fingerprint } = await api.session();
  const slot = defaultPackagedLibrary ? PACKAGED_LIBRARY : `library:${fingerprint}`;
  if (fingerprint || defaultPackagedLibrary) await recentLessons.bind(slot, fingerprint).catch(() => {});
  return {
    hostUrl,
    recentLibrary: fingerprint ? {
      slot, fingerprint,
      asset: (hash, signal) => fetch(`${hostUrl}${API_PREFIX}/assets/${encodeURIComponent(hash)}`, {
        credentials: 'omit', headers: { authorization }, signal,
      }),
    } : undefined,
    activateClassroom: () => NativeModules.LearntLaunch.setBrowserSession(token, hostUrl),
    imageSource: (hash) => ({ uri: `${hostUrl}${API_PREFIX}/assets/${encodeURIComponent(hash)}?preview=1`, headers: { authorization } }),
    api,
    // React Native's WebSocket accepts headers as a third argument (not in the DOM typings).
    openSocket: () => {
      const RNWebSocket = WebSocket as unknown as new (url: string, protocols: string[] | null, options: { headers: Record<string, string> }) => SocketLike;
      return new RNWebSocket(`${hostUrl.replace(/^http/, 'ws')}${API_PREFIX}/events`, null, { headers: { authorization } });
    },
  };
}
