import { HttpError, SIGNED_OUT_CLOSE, type SocketLike } from "./client.ts";
import { sameFingerprint, type PairedHost } from "./pairing.ts";
import {
  EncryptedRecords, RELAY_DEVICE, RELAY_PROTOCOL, REMOTE_KEY, REMOTE_PATH, relayProof,
  type Envelope, type PacketCrypto, type PacketSocket, type RelaySigner, type RequestMessage,
  type ResponseMessage, type RouteKind, type Welcome,
} from "./remote.ts";

interface Platform {
  crypto: PacketCrypto;
  sign: RelaySigner;
  open: (url: string, protocols: string[]) => PacketSocket;
  relayFetch?: typeof fetch;
}

interface Candidate {
  kind: RouteKind;
  address(): Promise<{ url: string; protocols: string[] }>;
}

const unreachable = () => new HttpError(0, "network", "Can't reach the Mac over the configured routes.");
const revoked = () => new HttpError(401, "unauthorized", "This phone's pairing was revoked on the Mac.");
const requestTimeout = 10_000;
const routeDisabledClose = 4403;
const routeUnavailable = (kind: RouteKind) => kind === "Relay"
  ? "Relay could not reach the Mac. Check whether Relay is enabled in Mac Settings."
  : `${kind} could not reach the Mac. Check the network and whether this route is enabled.`;

function timeout<T>(work: Promise<T>, ms: number, close: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      close();
      reject(unreachable());
    }, ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** One authenticated channel carries JSON API requests and event sockets. Routes share the same identity. */
export class RemoteClient {
  private readonly candidates: Candidate[];
  private readonly listeners = new Set<() => void>();
  private channel: Channel | null = null;
  private connecting: Promise<Channel> | null = null;
  private generation = 0;
  private preferred: RouteKind | null = null;
  private failed: Candidate | null = null;
  private stopped = false;
  private readonly failures = new Map<RouteKind, string>();
  isRevoked = false;

  constructor(private readonly paired: PairedHost, private readonly platform: Platform) {
    const direct = [
      ...(paired.remote?.direct ?? []),
      { url: paired.baseUrl, kind: "LAN" as const },
    ];
    const seen = new Set<string>();
    this.candidates = direct.flatMap(({ url, kind }) => {
      if (seen.has(url) || !/^https?:\/\/[^/?#@\s]+$/.test(url)) return [];
      seen.add(url);
      return [{ kind, address: async () => ({
        url: url.replace(/^http/, "ws") + REMOTE_PATH, protocols: [`device.${paired.deviceId}`],
      }) }];
    });
    const relay = paired.relay;
    if (relay) {
      this.candidates.push({
        kind: "Relay",
        address: async () => {
          const { ticket } = await relayProof<{ ticket: string }>(
            { origin: relay.origin, id: relay.clientId, privateKey: relay.privateKey },
            platform.sign, { action: "connect", hostId: relay.hostId }, platform.relayFetch,
          );
          if (!REMOTE_KEY.test(ticket)) throw unreachable();
          return {
            url: relay.origin.replace(/^https:/, "wss:") + "/api/relay",
            protocols: [RELAY_PROTOCOL, `ticket.${ticket}`],
          };
        },
      });
    }
  }

  get route() { return this.channel?.candidate.kind ?? null; }
  get preference() { return this.preferred; }
  get routes() { return [...new Set(this.candidates.map(({ kind }) => kind))]; }
  get connectionIssue() {
    if (this.channel || !this.failures.size) return null;
    return this.routes.flatMap((route) => this.failures.get(route) ?? []).join(" ");
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private emit() { for (const listener of this.listeners) listener(); }

  select(preferred: RouteKind | null) {
    if (this.channel && preferred === this.preferred && (preferred === null || this.route === preferred)) return;
    this.preferred = preferred;
    this.failed = null;
    this.failures.clear();
    this.generation++;
    this.connecting = null;
    const old = this.channel;
    this.channel = null;
    old?.close();
    this.emit();
    void this.connect().catch(() => {});
  }

  private connect(): Promise<Channel> {
    if (this.stopped) return Promise.reject(this.isRevoked ? revoked() : unreachable());
    if (this.channel) return Promise.resolve(this.channel);
    if (this.connecting) return this.connecting;
    const generation = this.generation;
    const candidates = this.candidates.slice().sort((a, b) => {
      const order = (c: Candidate) => c === this.failed ? 2 : c.kind === this.preferred ? 0 : 1;
      return order(a) - order(b);
    });
    const opening = (async () => {
      for (const candidate of candidates) {
        if (generation !== this.generation) throw unreachable();
        try {
          const { url, protocols } = await candidate.address();
          if (generation !== this.generation) throw unreachable();
          const wire = this.platform.open(url, protocols);
          const channel = new Channel(candidate, wire, this.paired, this.platform.crypto, (code) => {
            if (this.channel !== channel) return;
            this.channel = null;
            this.failed = candidate;
            if (code === routeDisabledClose) this.failures.set(candidate.kind, `${candidate.kind} was disabled on the Mac.`);
            if (code === SIGNED_OUT_CLOSE) {
              this.isRevoked = true;
              this.stopped = true;
            } else if (code !== routeDisabledClose) {
              this.failures.set(candidate.kind, routeUnavailable(candidate.kind));
            }
            this.emit();
          });
          await channel.ready;
          if (generation !== this.generation || channel.closed) {
            channel.close();
            if (channel.closeCode === SIGNED_OUT_CLOSE) throw revoked();
            throw unreachable();
          }
          this.failures.clear();
          this.channel = channel;
          this.emit();
          return channel;
        } catch (error) {
          if (error instanceof HttpError && error.status === 401) {
            this.stopped = true;
            this.isRevoked = true;
            this.emit();
            throw error;
          }
          if (generation === this.generation) this.failures.set(candidate.kind, routeUnavailable(candidate.kind));
        }
      }
      if (generation === this.generation) this.emit();
      throw unreachable();
    })();
    this.connecting = opening;
    void opening.finally(() => { if (this.connecting === opening) this.connecting = null; }).catch(() => {});
    return opening;
  }

  request = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (typeof input !== "string" || (init?.body != null && typeof init.body !== "string")) throw unreachable();
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    let repeatable = method === "GET";
    if (body !== undefined) {
      try {
        const command = JSON.parse(body);
        repeatable = typeof command?.commandId === "string";
      } catch { /* A raw write can be sent once. */ }
    }
    const send = async () => (await this.connect()).request(method, input, body);
    try {
      return await send();
    } catch (error) {
      if (error instanceof HttpError && error.status === 401) {
        return new Response(JSON.stringify({ error: { code: "unauthorized", message: error.message } }), { status: 401 });
      }
      if (!repeatable) throw error;
      try {
        return await send();
      } catch (retryError) {
        if (retryError instanceof HttpError && retryError.status === 401) {
          return new Response(JSON.stringify({ error: { code: "unauthorized", message: retryError.message } }), { status: 401 });
        }
        throw retryError;
      }
    }
  };

  events = (): SocketLike => {
    let opened: SocketLike | null = null;
    let closed = false;
    const socket: SocketLike = {
      onopen: null, onmessage: null, onclose: null,
      send: (data) => opened?.send(data),
      close: () => {
        closed = true;
        opened?.close();
      },
    };
    void this.connect().then((channel) => {
      if (closed) return;
      opened = channel.events();
      opened.onopen = (event) => socket.onopen?.(event);
      opened.onmessage = (event) => socket.onmessage?.(event);
      opened.onclose = (event) => socket.onclose?.(event);
    }, (error: HttpError) => {
      if (!closed) socket.onclose?.({ code: error.status === 401 ? SIGNED_OUT_CLOSE : 1006 });
    });
    return socket;
  };

  close() {
    this.stopped = true;
    this.generation++;
    this.channel?.close();
  }
}

class Channel {
  readonly ready: Promise<void>;
  closed = false;
  closeCode = 1006;
  private readonly records: EncryptedRecords;
  private nonce = "";
  private session = "";
  private incoming = 0;
  private outgoing = 0;
  private nextId = 0;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private readonly requests = new Map<number, { resolve: (res: Response) => void; reject: (err: Error) => void }>();
  private readonly subscriptions = new Map<number, SocketLike>();

  constructor(
    readonly candidate: Candidate,
    private readonly wire: PacketSocket,
    private readonly paired: PairedHost,
    crypto: PacketCrypto,
    private readonly onClose: (code: number) => void,
  ) {
    let authenticated!: () => void;
    let refused!: (error: Error) => void;
    this.ready = timeout(new Promise<void>((resolve, reject) => {
      authenticated = resolve;
      refused = reject;
    }), candidate.kind === "Relay" ? 6_000 : 2_000, () => this.close());
    this.records = new EncryptedRecords(crypto, paired.remote!.key, "client", (packet) => wire.send(packet), (value) => {
      if (!this.session) {
        const welcome = value as Welcome;
        if (welcome?.type !== "welcome" || !this.nonce || welcome.nonce !== this.nonce ||
            !RELAY_DEVICE.test(welcome.session) || !sameFingerprint(welcome.fingerprint, paired.fingerprint)) {
          throw new Error("Mac identity changed");
        }
        if (welcome.revoked) return this.close(SIGNED_OUT_CLOSE);
        this.session = welcome.session;
        this.heartbeat = setInterval(() => { void this.request("GET", "/api/v1/session").catch(() => {}); }, 20_000);
        authenticated();
      } else this.receive(value);
    }, () => this.close());
    wire.onopen = () => {
      void crypto.nonce().then((nonce) => {
        this.nonce = nonce;
        this.records.send({ type: "hello", nonce, token: paired.token });
      }, () => this.close());
    };
    wire.onmessage = ({ data }) => this.records.read(data);
    // An outer transport close is not proof of local pairing revocation.
    wire.onclose = () => { void this.records.finishReading().then(() => this.close()); };
    void this.ready.catch(() => {});
    this.refuse = refused;
  }

  private refuse: (error: Error) => void;

  private send(message: RequestMessage) {
    this.records.send({ session: this.session, sequence: ++this.outgoing, message });
  }

  private receive(value: unknown) {
    const { session, sequence, message } = value as Envelope<ResponseMessage | { type: "revoked" }>;
    if (session !== this.session || sequence !== this.incoming + 1 || !message) throw new Error("Invalid remote sequence");
    this.incoming++;
    if (message.type === "revoked") return this.close(SIGNED_OUT_CLOSE);
    if (message.type === "route_disabled") return this.close(routeDisabledClose);
    if (message.type === "ping") return this.send({ type: "pong", id: message.id });
    if (message.type === "response") {
      const request = this.requests.get(message.id);
      if (!request) return;
      this.requests.delete(message.id);
      if (message.status === 502) {
        request.reject(unreachable());
        this.close();
      } else {
        const headers: Record<string, string> = { "content-type": message.contentType ?? "application/json" };
        if (message.encoding === "base64") headers["x-learnt-body-encoding"] = "base64";
        request.resolve(new Response(message.body, { status: message.status, headers }));
      }
    } else if (message.type === "events") {
      const subscription = this.subscriptions.get(message.id);
      if (!subscription) return;
      if (message.action === "open") subscription.onopen?.({});
      else if (message.action === "message") subscription.onmessage?.({ data: message.data });
      else {
        this.subscriptions.delete(message.id);
        subscription.onclose?.({ code: message.code });
      }
    }
  }

  request(method: string, path: string, body?: string): Promise<Response> {
    if (this.closed) return Promise.reject(this.closeCode === SIGNED_OUT_CLOSE ? revoked() : unreachable());
    const id = ++this.nextId;
    const work = new Promise<Response>((resolve, reject) => this.requests.set(id, { resolve, reject }));
    this.send({ type: "request", id, method, path, body });
    return timeout(work, requestTimeout, () => this.close());
  }

  events(): SocketLike {
    const id = ++this.nextId;
    const socket: SocketLike = {
      onopen: null, onmessage: null, onclose: null,
      send: (data) => this.send({ type: "events", id, action: "send", data }),
      close: () => {
        if (this.subscriptions.delete(id)) this.send({ type: "events", id, action: "close" });
      },
    };
    if (this.closed) void Promise.resolve().then(() => socket.onclose?.({ code: this.closeCode }));
    else {
      this.subscriptions.set(id, socket);
      this.send({ type: "events", id, action: "open" });
    }
    return socket;
  }

  close(code: number = 1006) {
    if (this.closed) return;
    this.closed = true;
    this.closeCode = code;
    if (this.heartbeat !== undefined) clearInterval(this.heartbeat);
    this.wire.close();
    this.records.close();
    this.onClose(code);
    const error = code === SIGNED_OUT_CLOSE ? revoked() : unreachable();
    this.refuse(error);
    for (const request of this.requests.values()) request.reject(error);
    this.requests.clear();
    for (const socket of this.subscriptions.values()) socket.onclose?.({ code });
    this.subscriptions.clear();
  }
}
