/**
 * The native client's connection to the learnt host: trade the launcher's single-use launch token
 * for a bearer session (held in memory only), then use the shared host API and lesson feed.
 */
import { NativeModules } from 'react-native';
import { API_PREFIX, createHostApi, HttpError, type HostApi, type SocketLike } from '@learnt/protocol';

export interface HostConnection {
  hostUrl: string;
  api: HostApi;
  imageSource: (hash: string) => { uri: string; headers: { authorization: string } };
  openSocket: () => SocketLike;
}

/** Only a loopback host is accepted: the token must never leave this Mac. */
export function loopbackUrl(raw: string | undefined): string | null {
  const m = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})\/?$/.exec(raw ?? '');
  if (!m) return null;
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `http://${m[1]}:${port}`;
}

let exchanged: Promise<HostConnection> | null = null;

/**
 * Exchange the launch token once per process. React may mount twice and Fast Refresh may re-run
 * modules, so the promise is memoised: a single-use token is only ever presented once.
 */
export function connect(hostUrl: string | undefined): Promise<HostConnection> {
  if (!exchanged) exchanged = exchange(hostUrl);
  return exchanged;
}

async function exchange(rawUrl: string | undefined): Promise<HostConnection> {
  const hostUrl = loopbackUrl(rawUrl);
  const launchToken: string | null = await NativeModules.LearntLaunch.takeToken();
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
  await NativeModules.LearntLaunch.setBrowserSession(token);
  const authorization = `Bearer ${token}`;
  return {
    hostUrl,
    imageSource: (hash) => ({ uri: `${hostUrl}${API_PREFIX}/assets/${encodeURIComponent(hash)}?preview=1`, headers: { authorization } }),
    api: createHostApi({ baseUrl: hostUrl, credentials: 'omit', headers: () => ({ authorization }) }),
    // React Native's WebSocket accepts headers as a third argument (not in the DOM typings).
    openSocket: () => {
      const RNWebSocket = WebSocket as unknown as new (url: string, protocols: string[] | null, options: { headers: Record<string, string> }) => SocketLike;
      return new RNWebSocket(`${hostUrl.replace(/^http/, 'ws')}${API_PREFIX}/events`, null, { headers: { authorization } });
    },
  };
}
