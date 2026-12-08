import type { SocketLike } from "./client.ts";

export const REMOTE_PATH = "/api/v1/remote";
export const RELAY_PROTOCOL = "learnt-relay-v1";
export const RELAY_DEVICE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const PAIRED_DEVICE = /^dev_[a-f0-9]{32}$/;
export const REMOTE_KEY = /^[A-Za-z0-9_-]{43}$/;
export const MAX_RELAY_FRAME = 256 * 1024;

export type RouteKind = "LAN" | "Tailscale" | "Relay";
export type RemoteCredentials = { origin: string; hostId: string; clientId: string; privateKey: string };
export type RemoteOffer = {
  key: string;
  direct: { kind: "LAN" | "Tailscale"; url: string }[];
  relay?: { origin: string; hostId: string };
};

export interface PacketCrypto {
  seal(key: string, context: string, plain: string): Promise<string>;
  open(key: string, context: string, encrypted: string): Promise<string>;
  nonce(): Promise<string>;
}

// The socket carries base64-encoded ciphertext. Its adapter translates to binary WebSocket frames.
export interface PacketSocket extends SocketLike {
  onmessage: ((event: { data: string }) => void) | null;
}

const chunkSize = 24_000;
const maxMessageSize = 12_000_000;

/** An ordered encrypted record stream. Separate contexts bind protocol version and sender direction. */
export class EncryptedRecords {
  private outgoing = Promise.resolve();
  private incoming = Promise.resolve();
  private partial = "";
  private record: string | null = null;
  private index = 0;
  private closed = false;
  private waitingToSend = 0;
  private waitingToRead = 0;

  constructor(
    private readonly crypto: PacketCrypto,
    private readonly key: string,
    private readonly role: "host" | "client",
    private readonly write: (packet: string) => void,
    private readonly receive: (value: unknown) => void,
    private readonly fail: () => void,
  ) {}

  send(value: unknown) {
    const message = JSON.stringify(value);
    if (this.closed) return;
    if (message.length > maxMessageSize || this.waitingToSend + message.length > maxMessageSize * 2) return this.stop();
    this.waitingToSend += message.length;
    this.outgoing = this.outgoing.then(async () => {
      const record = await this.crypto.nonce();
      for (let start = 0; start < message.length; start += chunkSize) {
        if (this.closed) return;
        const end = start + chunkSize;
        const plain = JSON.stringify({ record, index: start / chunkSize, chunk: message.slice(start, end), final: end >= message.length });
        const encrypted = await this.crypto.seal(this.key, `learnt-remote-v1:${this.role}`, plain);
        if (!this.closed) this.write(encrypted);
      }
    }).catch(() => this.stop()).finally(() => { this.waitingToSend -= message.length; });
  }

  read(packet: string) {
    if (this.closed) return;
    if (this.waitingToRead + packet.length > maxMessageSize * 3) return this.stop();
    this.waitingToRead += packet.length;
    this.incoming = this.incoming.then(async () => {
      if (this.closed) return;
      const sender = this.role === "host" ? "client" : "host";
      const text = await this.crypto.open(this.key, `learnt-remote-v1:${sender}`, packet);
      if (this.closed) return;
      const { record, index, chunk, final } = JSON.parse(text);
      if (typeof chunk !== "string" || chunk.length > chunkSize || typeof final !== "boolean") throw new Error("Invalid remote record");
      if (!REMOTE_KEY.test(record) || index !== this.index || (this.record !== null && record !== this.record)) {
        throw new Error("Out-of-order remote record");
      }
      this.record = record;
      this.index++;
      this.partial += chunk;
      if (this.partial.length > maxMessageSize) throw new Error("Remote message is too large");
      if (final) {
        const value: unknown = JSON.parse(this.partial);
        this.partial = "";
        this.record = null;
        this.index = 0;
        this.receive(value);
      }
    }).catch(() => this.stop()).finally(() => { this.waitingToRead -= packet.length; });
  }

  flush() { return this.outgoing; }

  finishReading() { return this.incoming; }

  close() { this.closed = true; }

  private stop() {
    this.close();
    this.fail();
  }
}

export type Hello = { type: "hello"; nonce: string; token: string };
export type Welcome = { type: "welcome"; nonce: string; session: string; fingerprint: string; revoked?: true };
export type RequestMessage =
  | { type: "pong"; id: number }
  | { type: "request"; id: number; method: string; path: string; body?: string }
  | { type: "events"; id: number; action: "open" | "close" | "send"; data?: string };
export type ResponseMessage =
  | { type: "route_disabled" }
  | { type: "ping"; id: number }
  | { type: "response"; id: number; status: number; body: string; contentType?: string; encoding?: "base64" }
  | { type: "events"; id: number; action: "open" | "close" | "message"; code?: number; data?: string };
export type Envelope<T> = { session: string; sequence: number; message: T };

export function relayOrigin(value: string): string {
  const url = /^(https:\/\/)(\[[a-f0-9:]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?\/?$/i.exec(value.trim());
  const hostname = url?.[2];
  const port = Number(url?.[3] ?? 443);
  if (!hostname || !port || port > 65535) throw new Error("Use an HTTPS relay origin");
  return `https://${hostname.toLowerCase()}${port === 443 ? "" : `:${port}`}`;
}

export interface RelayDevice {
  origin: string;
  id: string;
  privateKey: string;
}

export type RelaySigner = (privateKey: string, message: string) => Promise<string>;

export async function relayJson<T>(origin: string, path: string, body: unknown, doFetch = fetch): Promise<T> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 6_000);
  try {
    const options: RequestInit & { redirect: "error" } = {
      method: "POST", credentials: "omit", redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body), signal: abort.signal,
    };
    const response = await doFetch(`${relayOrigin(origin)}${path}`, options);
    if (!response.ok) throw new Error(`Relay request failed (${response.status})`);
    return await response.json() as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function relayProof<T>(
  device: RelayDevice, sign: RelaySigner, operation: { action: "connect" | "allow"; hostId: string; clientId?: string },
  doFetch?: typeof fetch,
): Promise<T> {
  if (!RELAY_DEVICE.test(device.id)) throw new Error("Invalid relay device");
  const path = `/api/native/devices/${device.id}`;
  const { challenge } = await relayJson<{ challenge: string }>(device.origin, `${path}/challenge`, operation, doFetch);
  if (!REMOTE_KEY.test(challenge)) throw new Error("Invalid relay challenge");
  const signature = await sign(device.privateKey, `learnt-native-device-v1:${challenge}`);
  return relayJson<T>(device.origin, `${path}/proof`, { challenge, signature }, doFetch);
}
