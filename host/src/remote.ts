import { Buffer } from "node:buffer";
import { WebSocket } from "ws";
import {
  API_PREFIX, EncryptedRecords, MAX_RELAY_FRAME, RELAY_DEVICE, RELAY_PROTOCOL, REMOTE_KEY, relayProof,
  type ConnectionRoute, type RouteCheck, type Envelope, type Hello, type RelayDevice, type RequestMessage, type ResponseMessage, type Welcome,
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
  private relayEnabled = false;
  private relayGeneration = 0;
  private relayLatency: number | undefined;
  private relayRegistrationRevoked = false;
  private reconnectDelay = 3_000;

  constructor(private readonly options: HostRemoteOptions) {}

  accept(socket: WebSocket, deviceId: string, kind: ConnectionRoute | "Local") {
    let pendingForDevice = 0;
    for (const pending of this.pendingDirect) if (pending.id === deviceId) pendingForDevice++;
    if (this.pendingDirect.size >= MAX_PENDING_DIRECT || pendingForDevice >= MAX_PENDING_PER_DEVICE) {
      return socket.close(1013, "Too many pending connections");
    }
    const peer = this.peer(deviceId, false, (data) => sendBinary(socket, data), () => {
      this.pendingDirect.delete(peer!);
      const sent = performance.now();
      socket.ping();
      socket.once("pong", () => { peer!.latencyMs = Math.round(performance.now() - sent); });
    });
    if (peer) {
      peer.kind = kind;
      peer.disable = () => {
        void peer.notifyRouteDisabled().finally(() => socket.close(1012, `${kind} disabled on the Mac`));
      };
    }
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
    if (!host || !this.relayEnabled) return false;
    const generation = this.relayGeneration;
    await relayProof(host, relaySign, { action: "allow", hostId: host.id, clientId });
    return generation === this.relayGeneration && this.options.devices.linkRelay(deviceId, clientId);
  }

  revoke(deviceId: string) {
    for (const peer of [...this.direct, ...this.peers.values()]) {
      if (peer.id === deviceId) peer.revoke();
    }
  }

  connection(deviceId: string) {
    const active = [...this.direct, ...this.peers.values()]
      .filter((peer) => peer.id === deviceId && peer.authenticated)
      .sort((a, b) => b.lastActivity - a.lastActivity)[0];
    return active && { route: active.kind, ...(active.latencyMs === undefined ? {} : { latencyMs: active.latencyMs }) };
  }

  disableDirect(kind: ConnectionRoute) {
    for (const peer of this.direct) if (peer.kind === kind) peer.disable();
  }

  setRelayEnabled(enabled: boolean) {
    if (!this.options.relay || this.relayEnabled === enabled) return;
    this.relayEnabled = enabled;
    const generation = ++this.relayGeneration;
    clearTimeout(this.retry);
    this.retry = undefined;
    if (enabled) {
      this.relayRegistrationRevoked = false;
      this.reconnectDelay = 3_000;
      void this.connect(generation);
    } else {
      const socket = this.socket;
      this.socket = null;
      this.relayLatency = undefined;
      const peers = [...this.peers.values()];
      this.peers.clear();
      // Each authenticated phone gets the reason before the relay socket is closed.
      void Promise.all(peers.map(async (peer) => {
        await peer.notifyRouteDisabled();
        peer.close();
      })).finally(() => socket?.close(4004, "Relay disabled on the Mac"));
    }
  }

  relayStatus() {
    if (!this.relayEnabled) return "Disabled on this Mac.";
    if (this.relayRegistrationRevoked) return "Relay registration was revoked. Register this Mac again.";
    if (this.socket?.readyState === WebSocket.OPEN) return "Connected to the encrypted relay.";
    if (this.retry) return "The Mac could not reach the relay. It will retry.";
    return "Connecting to the encrypted relay.";
  }

  get latencyMs() { return this.relayLatency; }

  async checkRelay(): Promise<RouteCheck> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return { ok: false, detail: this.relayStatus() };
    const marker = Buffer.from(crypto.randomUUID());
    const started = performance.now();
    return new Promise((resolve) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        socket.off("pong", received);
        socket.off("close", closed);
        const latencyMs = Math.round(performance.now() - started);
        if (ok && this.socket === socket) this.relayLatency = latencyMs;
        resolve(ok ? { ok, detail: "The Mac reached the relay.", latencyMs }
          : { ok, detail: "The Mac received no response from the relay." });
      };
      const received = (data: Buffer) => { if (data.equals(marker)) finish(true); };
      const closed = () => finish(false);
      const timer = setTimeout(closed, 2500);
      socket.on("pong", received);
      socket.once("close", closed);
      socket.ping(marker, undefined, (error) => { if (error) finish(false); });
    });
  }

  private async connect(generation: number) {
    const device = this.options.relay!;
    this.retry = undefined;
    try {
      const { ticket } = await relayProof<{ ticket: string }>(device, relaySign, { action: "connect", hostId: device.id });
      if (generation !== this.relayGeneration) return;
      if (!REMOTE_KEY.test(ticket)) throw new Error("Invalid relay ticket");
      const socket = new WebSocket(device.origin.replace(/^https:/, "wss:") + "/api/relay", [RELAY_PROTOCOL, `ticket.${ticket}`], {
        handshakeTimeout: 6_000, maxPayload: MAX_RELAY_FRAME + 36, followRedirects: false,
      });
      this.socket = socket;
      socket.on("open", () => { this.reconnectDelay = 3_000; void this.checkRelay(); });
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
        if (generation !== this.relayGeneration) return;
        if (!binary || !Buffer.isBuffer(data) || data.length <= 36) return;
        const selector = data.subarray(0, 36).toString("ascii");
        if (!RELAY_DEVICE.test(selector)) return;
        let peer = this.peers.get(selector);
        if (!peer) {
          const created = this.peer(selector, true, (packet) => sendBinary(socket, Buffer.concat([Buffer.from(selector), packet])));
          if (!created) return;
          peer = created;
          peer.kind = "Relay";
          this.peers.set(selector, peer);
          peer.onFailure = () => {
            peer?.close();
            if (this.peers.get(selector) === peer) this.peers.delete(selector);
          };
        }
        peer.read(data.subarray(36));
      });
      socket.on("error", () => socket.terminate());
      socket.on("close", (code) => {
        clearInterval(heartbeat);
        if (generation !== this.relayGeneration) return;
        this.socket = null;
        this.relayLatency = undefined;
        this.clearPeers();
        if (code === 4003) this.relayRegistrationRevoked = true;
        else this.scheduleRetry(generation);
      });
    } catch {
      this.scheduleRetry(generation);
    }
  }

  private scheduleRetry(generation: number) {
    if (generation !== this.relayGeneration) return;
    this.retry = setTimeout(() => void this.connect(generation), this.reconnectDelay);
    this.retry.unref();
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 60_000);
  }

  private clearPeers() {
    for (const peer of this.peers.values()) peer.close();
    this.peers.clear();
  }

  close() {
    this.relayEnabled = false;
    this.relayGeneration++;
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
  disable = () => {};
  kind: ConnectionRoute | "Local" = "Local";
  latencyMs: number | undefined;
  lastActivity = 0;
  private probe: { id: number; started: number } | undefined;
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
    this.lastActivity = performance.now();
    clearTimeout(this.expires);
    this.expires = setTimeout(() => this.onFailure(), ms);
    this.expires.unref();
  }

  get authenticated() { return this.session !== null; }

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
      else if (this.kind === "Relay") {
        const id = crypto.getRandomValues(new Uint32Array(1))[0]!;
        this.probe = { id, started: performance.now() };
        this.reply({ type: "ping", id });
      }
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
    if (message.type === "pong") {
      if (message.id === this.probe?.id) {
        this.latencyMs = Math.round(performance.now() - this.probe.started);
        this.probe = undefined;
      }
      return;
    }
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
    this.probe = undefined;
    this.latencyMs = undefined;
    this.session = null;
    const sockets = [...this.events.values()];
    this.events.clear();
    for (const socket of sockets) socket.terminate();
    for (const request of this.requests) request.abort();
    this.requests.clear();
  }

  notifyRouteDisabled() {
    this.reply({ type: "route_disabled" });
    return this.records.flush();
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
