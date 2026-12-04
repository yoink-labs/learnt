import { Buffer } from "node:buffer";
import { WebSocket } from "ws";
import {
  API_PREFIX, EncryptedRecords, MAX_RELAY_FRAME, RELAY_DEVICE, RELAY_PROTOCOL, REMOTE_KEY, relayProof,
  type Envelope, type Hello, type RelayDevice, type RequestMessage, type ResponseMessage, type Welcome,
} from "@learnt/protocol";
import type { DeviceStore } from "./devices.ts";
import { packetCrypto, relaySign } from "./remoteCrypto.ts";

const MAX_SOCKET_BUFFER = 20 * 1024 * 1024;
const MAX_IN_FLIGHT = 16;
const MAX_ASSET_BYTES = 8 * 1024 * 1024;
const MAX_PENDING_DIRECT = 32;
const MAX_PENDING_PER_DEVICE = 4;
const HELLO_TIMEOUT_MS = 5_000;
const IDLE_TIMEOUT_MS = 60_000;

interface HostRemoteOptions {
  devices: DeviceStore;
  port: () => number;
  relay: RelayDevice | null;
}

function sendBinary(socket: WebSocket, data: Buffer) {
  if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount > MAX_SOCKET_BUFFER) throw new Error("Remote socket unavailable");
  socket.send(data);
}

export class HostRemote {
  private direct = new Set<Peer>();
  private pendingDirect = new Set<Peer>();
  private peers = new Map<string, Peer>();
  private socket: WebSocket | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private reconnectDelay = 3_000;

  constructor(private readonly options: HostRemoteOptions) {}

  accept(socket: WebSocket, deviceId: string) {
    let pendingForDevice = 0;
    for (const pending of this.pendingDirect) if (pending.id === deviceId) pendingForDevice++;
    if (this.pendingDirect.size >= MAX_PENDING_DIRECT || pendingForDevice >= MAX_PENDING_PER_DEVICE) {
      return socket.close(1013, "Too many pending connections");
    }
    const peer = this.peer(deviceId, false, (data) => sendBinary(socket, data), () => this.pendingDirect.delete(peer!));
    if (!peer) return socket.close(4401, "Pairing unavailable");
    this.direct.add(peer);
    this.pendingDirect.add(peer);
    socket.on("message", (data, binary) => {
      if (binary && Buffer.isBuffer(data)) peer.read(data);
      else socket.close(1003, "Binary frames required");
    });
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      this.direct.delete(peer);
      this.pendingDirect.delete(peer);
      peer.close();
    });
    peer.onFailure = () => {
      this.direct.delete(peer);
      this.pendingDirect.delete(peer);
      peer.close();
      socket.close(1008, "Remote session refused");
    };
  }

  private peer(selector: string, relay: boolean, send: (data: Buffer) => void, onAuthenticated?: () => void) {
    const device = this.options.devices.remote(selector, relay);
    return device && new Peer(device, this.options, send, onAuthenticated);
  }

  async allow(deviceId: string, clientId: string) {
    const host = this.options.relay;
    if (!host) return false;
    await relayProof(host, relaySign, { action: "allow", hostId: host.id, clientId });
    return this.options.devices.linkRelay(deviceId, clientId);
  }

  revoke(deviceId: string) {
    for (const peer of [...this.direct, ...this.peers.values()]) {
      if (peer.id === deviceId) peer.revoke();
    }
  }

  start() {
    if (this.options.relay) void this.connect();
  }

  private async connect() {
    const device = this.options.relay!;
    try {
      const { ticket } = await relayProof<{ ticket: string }>(device, relaySign, { action: "connect", hostId: device.id });
      if (this.stopped) return;
      if (!REMOTE_KEY.test(ticket)) throw new Error("Invalid relay ticket");
      const socket = new WebSocket(device.origin.replace(/^https:/, "wss:") + "/api/relay", [RELAY_PROTOCOL, `ticket.${ticket}`], {
        handshakeTimeout: 6_000, maxPayload: MAX_RELAY_FRAME + 36, followRedirects: false,
      });
      this.socket = socket;
      socket.on("open", () => { this.reconnectDelay = 3_000; });
      let alive = true;
      const heartbeat = setInterval(() => {
        if (!alive) return socket.terminate();
        if (socket.readyState === WebSocket.OPEN) {
          alive = false;
          socket.ping();
        }
      }, 20_000);
      heartbeat.unref();
      socket.on("pong", () => { alive = true; });
      socket.on("message", (data, binary) => {
        if (!binary || !Buffer.isBuffer(data) || data.length <= 36) return;
        const selector = data.subarray(0, 36).toString("ascii");
        if (!RELAY_DEVICE.test(selector)) return;
        let peer = this.peers.get(selector);
        if (!peer) {
          const created = this.peer(selector, true, (packet) => sendBinary(socket, Buffer.concat([Buffer.from(selector), packet])));
          if (!created) return;
          peer = created;
          this.peers.set(selector, peer);
          peer.onFailure = () => {
            peer?.close();
            this.peers.delete(selector);
          };
        }
        peer.read(data.subarray(36));
      });
      socket.on("error", () => socket.terminate());
      socket.on("close", (code) => {
        clearInterval(heartbeat);
        this.clearPeers();
        if (code !== 4003) this.scheduleRetry();
      });
    } catch {
      this.scheduleRetry();
    }
  }

  private scheduleRetry() {
    if (this.stopped) return;
    this.retry = setTimeout(() => void this.connect(), this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 60_000);
  }

  private clearPeers() {
    for (const peer of this.peers.values()) peer.close();
    this.peers.clear();
  }

  close() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.socket?.terminate();
    this.clearPeers();
    this.pendingDirect.clear();
    for (const peer of this.direct) peer.close();
    this.direct.clear();
  }
}

class Peer {
  readonly id: string;
  onFailure = () => {};
  private records: EncryptedRecords;
  private session: { id: string; token: string; incoming: number; outgoing: number } | null = null;
  private readonly events = new Map<number, WebSocket>();
  private readonly requests = new Set<AbortController>();
  private expires: ReturnType<typeof setTimeout> | undefined;

  constructor(
    device: { id: string; key: string },
    private readonly host: HostRemoteOptions,
    send: (packet: Buffer) => void,
    private readonly onAuthenticated?: () => void,
  ) {
    this.id = device.id;
    this.records = new EncryptedRecords(packetCrypto, device.key, "host", (packet) => send(Buffer.from(packet, "base64")),
      (value) => this.receive(value), () => this.onFailure());
    this.touch(HELLO_TIMEOUT_MS);
  }

  private touch(ms = IDLE_TIMEOUT_MS) {
    clearTimeout(this.expires);
    this.expires = setTimeout(() => this.onFailure(), ms);
    this.expires.unref();
  }

  read(packet: Buffer) {
    this.records.read(packet.toString("base64"));
  }

  private receive(value: unknown) {
    if (typeof value !== "object" || value === null) throw new Error("Invalid remote message");
    const hello = value as Hello;
    if (hello.type === "hello") {
      if (typeof hello.token !== "string" || !REMOTE_KEY.test(hello.token) || !REMOTE_KEY.test(hello.nonce) ||
          !this.host.devices.matches(this.id, hello.token)) throw new Error("Pairing unavailable");
      this.reset();
      const id = crypto.randomUUID();
      this.session = { id, token: hello.token, incoming: 0, outgoing: 0 };
      const active = this.host.devices.authenticate(hello.token);
      const welcome: Welcome = {
        type: "welcome", nonce: hello.nonce, session: id, fingerprint: this.host.devices.fingerprint,
        ...(active ? {} : { revoked: true }),
      };
      this.records.send(welcome);
      this.onAuthenticated?.();
      this.touch();
      if (!active) this.reset();
      return;
    }
    const session = this.session;
    const frame = value as Envelope<RequestMessage>;
    if (!session || frame.session !== session.id || frame.sequence !== session.incoming + 1 || !frame.message) {
      throw new Error("Invalid remote sequence");
    }
    session.incoming++;
    this.touch();
    if (!this.host.devices.authenticate(session.token)) return this.revoke();
    const message = frame.message;
    if (!Number.isSafeInteger(message.id) || message.id < 0) throw new Error("Invalid request");
    if (message.type === "request") {
      if (this.requests.size >= MAX_IN_FLIGHT) return this.reply({ type: "response", id: message.id, status: 429, body: "{}" });
      void this.request(session.token, message);
    } else if (message.type === "events") {
      this.eventSocket(session.token, message);
    } else {
      throw new Error("Unknown remote request");
    }
  }

  private reply(message: ResponseMessage | { type: "revoked" }) {
    if (this.session) this.records.send({ session: this.session.id, sequence: ++this.session.outgoing, message });
  }

  private async request(token: string, message: Extract<RequestMessage, { type: "request" }>) {
    const session = this.session;
    const { id, method, path, body } = message;
    const origin = `http://127.0.0.1:${this.host.port()}`;
    let url: URL | null = null;
    if (typeof path === "string" && path.startsWith(`${API_PREFIX}/`) && !path.includes("\\")) url = new URL(path, origin);
    if (!url || url.origin !== origin || !url.pathname.startsWith(`${API_PREFIX}/`) || url.pathname.startsWith(`${API_PREFIX}/auth/`) ||
        !["GET", "POST", "DELETE", "PUT", "PATCH"].includes(method) || (body !== undefined && typeof body !== "string")) {
      return this.reply({ type: "response", id, status: 400, body: "{}" });
    }
    const request = new AbortController();
    this.requests.add(request);
    try {
      const response = await fetch(url, {
        method, body, redirect: "error", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]),
      });
      const contentType = response.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const result = await response.text();
        if (this.session === session) this.reply({ type: "response", id, status: response.status, body: result });
        return;
      }
      if (method === "GET" && url.pathname.startsWith(`${API_PREFIX}/assets/`) && contentType.startsWith("image/")) {
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > MAX_ASSET_BYTES) {
          if (this.session === session) this.reply({ type: "response", id, status: 413, body: "{}" });
          return;
        }
        if (this.session === session) {
          this.reply({
            type: "response", id, status: response.status,
            body: bytes.toString("base64"), contentType, encoding: "base64",
          });
        }
        return;
      }
      await response.body?.cancel();
      if (this.session === session) this.reply({ type: "response", id, status: 415, body: "{}" });
    } catch {
      if (this.session === session) this.reply({ type: "response", id, status: 502, body: "{}" });
    } finally {
      this.requests.delete(request);
    }
  }

  private eventSocket(token: string, message: Extract<RequestMessage, { type: "events" }>) {
    const existing = this.events.get(message.id);
    if (message.action === "close") {
      this.events.delete(message.id);
      existing?.terminate();
      return;
    }
    if (message.action === "send") {
      if (existing?.readyState === WebSocket.OPEN && typeof message.data === "string") existing.send(message.data);
      return;
    }
    if (message.action !== "open" || existing || this.events.size >= 4) {
      return this.reply({ type: "events", id: message.id, action: "close", code: 1008 });
    }
    const ws = new WebSocket(`ws://127.0.0.1:${this.host.port()}${API_PREFIX}/events`, {
      headers: { authorization: `Bearer ${token}` },
    });
    this.events.set(message.id, ws);
    ws.on("open", () => this.reply({ type: "events", id: message.id, action: "open" }));
    ws.on("message", (data) => this.reply({ type: "events", id: message.id, action: "message", data: data.toString() }));
    ws.on("error", () => ws.terminate());
    ws.on("close", (code) => {
      if (this.events.get(message.id) !== ws) return;
      this.events.delete(message.id);
      this.reply({ type: "events", id: message.id, action: "close", code });
    });
  }

  private reset() {
    this.session = null;
    const sockets = [...this.events.values()];
    this.events.clear();
    for (const socket of sockets) socket.terminate();
    for (const request of this.requests) request.abort();
    this.requests.clear();
  }

  revoke() {
    this.reply({ type: "revoked" });
    this.reset();
  }

  close() {
    clearTimeout(this.expires);
    this.records.close();
    this.reset();
  }
}
