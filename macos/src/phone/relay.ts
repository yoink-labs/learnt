import { NativeModules } from 'react-native';
import {
  API_PREFIX, RELAY_DEVICE, REMOTE_KEY, relayJson, type PacketCrypto, type PairedHost, type RemoteCredentials, type RelaySigner,
} from '@learnt/protocol';
import type { PhoneConnection } from './connection';
import { store } from './store';

export const remoteCrypto: PacketCrypto & {
  sign: RelaySigner;
  key(): Promise<{ publicKey: string; privateKey: string }>;
  post(url: string, body: string): Promise<{ status: number; body: string }>;
} = NativeModules.LearntRemoteCrypto;

export const relayFetch: typeof fetch = async (url, init) => {
  if (typeof url !== 'string' || typeof init?.body !== 'string') throw new Error('Invalid relay request');
  const response = await remoteCrypto.post(url, init.body);
  return new Response(response.body, { status: response.status });
};

const enrollmentKey = (deviceId: string) => `relay-enrollment:${deviceId}`;
export const clearEnrollment = (deviceId: string) => store.removeSecret(enrollmentKey(deviceId)).catch(() => {});

export async function enrollRelay(paired: PairedHost, conn: PhoneConnection, code: string): Promise<PairedHost> {
  const offer = paired.remote?.relay;
  const remote = conn.remote;
  if (!offer || !remote) throw new Error('This Mac has not enabled the relay.');
  if (!REMOTE_KEY.test(code.trim())) throw new Error('Enter the iPhone setup code from the relay account page.');
  const key = enrollmentKey(paired.deviceId);
  const saved = await store.getSecret(key);
  let credential: RemoteCredentials | null = saved ? JSON.parse(saved) as RemoteCredentials : null;
  if (!credential || credential.hostId !== offer.hostId || credential.origin !== offer.origin) {
    const { publicKey, privateKey } = await remoteCrypto.key();
    const name = (await store.deviceName().catch(() => 'iPhone')).slice(0, 60) || 'iPhone';
    const { id: clientId } = await relayJson<{ id: string }>(offer.origin, '/api/native/enroll', {
      code: code.trim(), role: 'client', name, publicKey,
    }, relayFetch);
    if (!RELAY_DEVICE.test(clientId)) throw new Error('Invalid iPhone relay registration.');
    credential = { ...offer, clientId, privateKey };
    await store.setSecret(key, JSON.stringify(credential));
  }
  const response = await remote.request(`${API_PREFIX}/remote/relay`, {
    method: 'POST', body: JSON.stringify({ clientId: credential.clientId }),
  });
  if (!response.ok) throw new Error('The Mac could not authorize this relay route. Check that the Mac and iPhone are registered to the same relay account.');
  return { ...paired, relay: credential };
}
