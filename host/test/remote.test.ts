import { WebSocket } from "ws";
import { expect, it, vi } from "vitest";
import { createHostApi, openLessonFeed, RemoteClient, type PacketSocket, type PairResponse, type RequestMessage } from "@learnt/protocol";
import { packetCrypto, relaySign } from "../src/remoteCrypto.ts";
import { cid, startHost, tempDir } from "./harness.ts";
import { lanAddresses } from "../src/devices.ts";

it("retries the same committed answer on another route and resumes the lesson by cursor", async () => {
  const host = await startHost(tempDir(), { lan: true, tutor: null });
  const lessonId = await host.createLesson("Adding fractions");
  await host.send(lessonId, "How do I add fractions with different denominators?");
  await host.waitSettled(lessonId);
  const offer = host.host.issuePairing();
  const pair = await fetch(`${host.origin}/api/v1/auth/pair`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: offer.code, name: "Test phone", remoteVersion: 1 }),
  });
  expect(pair.status).toBe(200);
  const paired = (await pair.json()) as PairResponse;
  const remote = paired.remote!;
  const fallback = `http://${lanAddresses()[0] ?? "localhost"}:${host.port}`;
  remote.direct = [{ url: host.origin, kind: "LAN" }, { url: fallback, kind: "LAN" }];
  const channels: string[] = [];
  const sends: { url: string; message: RequestMessage; packet: string }[] = [];
  const wires = new Map<string, WebSocket>();
  let lostReceipt = false;
  let drop = false;
  const client = new RemoteClient({
    baseUrl: host.origin, fingerprint: paired.fingerprint, token: paired.token,
    deviceId: paired.deviceId, hostName: "Test Mac", remote,
  }, {
    crypto: packetCrypto, sign: relaySign,
    open(url, protocols) {
      channels.push(url);
      const ws = new WebSocket(url, protocols);
      wires.set(url, ws);
      const socket: PacketSocket = {
        onopen: null, onclose: null, onmessage: null,
        send(data) {
          ws.send(Buffer.from(data, "base64"));
          void packetCrypto.open(remote.key, "learnt-remote-v1:client", data).then((plain) => {
            const record = JSON.parse(plain);
            if (record.index !== 0 || !record.final) return;
            const { message } = JSON.parse(record.chunk) as { message?: RequestMessage };
            if (message) sends.push({ url, message, packet: data });
          });
        },
        close: () => ws.terminate(),
      };
      ws.on("error", () => ws.terminate());
      ws.on("open", () => socket.onopen?.({}));
      ws.on("close", (code) => socket.onclose?.({ code }));
      ws.on("message", (data) => {
        const attempts = host.host.db.get("SELECT COUNT(*) AS total FROM attempts WHERE lesson_id = ?", lessonId);
        if (drop && url.startsWith(host.origin.replace("http:", "ws:")) && Number(attempts?.total) === 1) {
          drop = false;
          lostReceipt = true;
          ws.terminate();
        } else socket.onmessage?.({ data: (data as Buffer).toString("base64") });
      });
      return socket;
    },
  });
  const api = createHostApi({ fetch: client.request });
  expect((await api.session()).fingerprint).toBe(paired.fingerprint);
  const before = (await api.snapshot(lessonId)).latestSequence;
  const first = (await api.questions(lessonId)).questions[0]!.question;
  let sequence: number | undefined;
  let signedOut = false;
  let live = false;
  const stopFeed = openLessonFeed({
    lessonId, loadSnapshot: api.snapshot, openSocket: client.events, signedOutMessage: "revoked",
    onChange: (feed) => {
      sequence = feed.state?.sequence;
      signedOut = feed.error === "revoked";
      live = feed.connection === "live";
    },
  });
  try {
    await vi.waitFor(() => expect(live).toBe(true));
    drop = true;
    const commandId = cid();
    await api.command(lessonId, {
      commandId, kind: "question.submit", questionId: first.id, questionVersion: first.version, answer: "12",
    });
    expect(lostReceipt).toBe(true);
    const expected = await host.snapshot(lessonId);
    const result = (await api.questions(lessonId)).questions[0]!;
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]).toMatchObject({ answer: "12", result: { correct: true } });
    await vi.waitFor(() => expect(sequence).toBe(expected.latestSequence));
    expect(channels[0]).toContain(host.origin.replace("http:", "ws:"));
    expect(channels[1]).toContain(fallback.replace("http:", "ws:"));
    const attempts = sends.filter(({ message }) => message.type === "request" && message.body?.includes(commandId));
    expect(attempts.map(({ url }) => url)).toEqual(channels.slice(0, 2));
    const replay = sends.find(({ url, message }) =>
      url === channels[1] && message.type === "events" && message.action === "send");
    expect(replay?.message.type).toBe("events");
    if (replay?.message.type !== "events" || !replay.message.data) throw new Error("Missing subscription replay");
    expect(JSON.parse(replay.message.data)).toMatchObject({ kind: "subscribe", lessonId, afterSequence: before });

    // A valid encrypted command from the old session cannot be injected into the new one.
    wires.get(channels[1]!)!.send(Buffer.from(attempts[0]!.packet, "base64"));
    await vi.waitFor(() => expect(channels.length).toBeGreaterThan(2));
    expect((await api.questions(lessonId)).questions[0]!.attempts).toHaveLength(1);

    expect((await host.request("DELETE", `/api/v1/devices/${paired.deviceId}`, { headers: { origin: host.origin } })).status).toBe(200);
    await vi.waitFor(() => expect(signedOut).toBe(true));
  } finally {
    stopFeed();
    client.close();
  }
}, 15_000);

it("loads canvas image assets over the encrypted channel across route switches without direct HTTP", async () => {
  const host = await startHost(tempDir(), { lan: true, tutor: null });
  const lessonId = await host.createLesson("Geometry");
  // Minimal valid 1x1 PNG
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const offer = host.host.issuePairing();
  const pair = await fetch(`${host.origin}/api/v1/auth/pair`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: offer.code, name: "Asset phone", remoteVersion: 1 }),
  });
  const paired = (await pair.json()) as PairResponse;
  const upload = await fetch(`${host.origin}/api/v1/assets`, {
    method: "POST",
    headers: { authorization: `Bearer ${paired.token}`, "content-type": "image/png" },
    body: png,
  });
  expect(upload.status).toBe(200);
  const { hash } = (await upload.json()) as { hash: string };
  const remote = paired.remote!;
  const fallback = `http://${lanAddresses()[0] ?? "localhost"}:${host.port}`;
  remote.direct = [{ url: host.origin, kind: "LAN" }, { url: fallback, kind: "Tailscale" }];

  const opened: string[] = [];
  const client = new RemoteClient({
    baseUrl: host.origin, fingerprint: paired.fingerprint, token: paired.token,
    deviceId: paired.deviceId, hostName: "Test Mac", remote,
  }, {
    crypto: packetCrypto, sign: relaySign,
    open(url, protocols) {
      opened.push(url);
      const ws = new WebSocket(url, protocols);
      const socket: PacketSocket = {
        onopen: null, onclose: null, onmessage: null,
        send: (data) => ws.send(Buffer.from(data, "base64")),
        close: () => ws.terminate(),
      };
      ws.on("error", () => ws.terminate());
      ws.on("open", () => socket.onopen?.({}));
      ws.on("close", (code) => socket.onclose?.({ code }));
      ws.on("message", (data) => socket.onmessage?.({ data: (data as Buffer).toString("base64") }));
      return socket;
    },
  });

  try {
    const first = await client.request(`/api/v1/assets/${encodeURIComponent(hash)}`, { method: "GET" });
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("image/png");
    expect(first.headers.get("x-learnt-body-encoding")).toBe("base64");
    expect(Buffer.from(await first.text(), "base64")).toEqual(png);

    // Switch route and fetch the asset again over the new encrypted channel.
    client.select("Tailscale");
    await vi.waitFor(() => expect(client.route).toBe("Tailscale"));
    const second = await client.request(`/api/v1/assets/${encodeURIComponent(hash)}`, { method: "GET" });
    expect(second.status).toBe(200);
    expect(Buffer.from(await second.text(), "base64")).toEqual(png);
    expect(opened.length).toBeGreaterThanOrEqual(2);
  } finally {
    client.close();
  }
}, 15_000);

it("bounds pending unauthenticated direct connections on /api/v1/remote and frees slots on close", async () => {
  const host = await startHost(tempDir(), { lan: true, tutor: null });
  const offer = host.host.issuePairing();
  const pair = await fetch(`${host.origin}/api/v1/auth/pair`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: offer.code, name: "Pending phone", remoteVersion: 1 }),
  });
  const paired = (await pair.json()) as PairResponse;
  const wsUrl = `${host.origin.replace(/^http/, "ws")}/api/v1/remote`;
  const protocol = `device.${paired.deviceId}`;

  const pending: WebSocket[] = [];
  try {
    for (let i = 0; i < 4; i++) {
      const ws = new WebSocket(wsUrl, [protocol]);
      pending.push(ws);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", reject);
      });
    }
    // 5th unauthenticated socket for the same device must be rejected with 1013.
    const extra = new WebSocket(wsUrl, [protocol]);
    const closeCode = await new Promise<number>((resolve) => {
      extra.once("close", (code) => resolve(code));
      extra.once("error", () => {});
    });
    expect(closeCode).toBe(1013);

    // Closing one pending socket frees a slot.
    pending.pop()!.close();
    await new Promise((r) => setTimeout(r, 100));
    const replacement = new WebSocket(wsUrl, [protocol]);
    pending.push(replacement);
    await new Promise<void>((resolve, reject) => {
      replacement.once("open", () => resolve());
      replacement.once("error", reject);
    });
  } finally {
    for (const ws of pending) ws.terminate();
  }
}, 15_000);

async function pairRemote(host: Awaited<ReturnType<typeof startHost>>, name: string) {
  const offer = host.host.issuePairing();
  const pair = await fetch(`${host.origin}/api/v1/auth/pair`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: offer.code, name, remoteVersion: 1 }),
  });
  const paired = (await pair.json()) as PairResponse;
  paired.remote!.direct = [{ url: host.origin, kind: "LAN" }];
  return paired;
}

function remoteClient(host: Awaited<ReturnType<typeof startHost>>, paired: PairResponse, key = paired.remote!.key) {
  const closes: number[] = [];
  const client = new RemoteClient({
    baseUrl: host.origin, fingerprint: paired.fingerprint, token: paired.token,
    deviceId: paired.deviceId, hostName: "Test Mac", remote: { ...paired.remote!, key },
  }, {
    crypto: packetCrypto, sign: relaySign,
    open(url, protocols) {
      const ws = new WebSocket(url, protocols);
      const socket: PacketSocket = {
        onopen: null, onclose: null, onmessage: null,
        send: (data) => ws.send(Buffer.from(data, "base64")),
        close: () => ws.terminate(),
      };
      ws.on("error", () => ws.terminate());
      ws.on("open", () => socket.onopen?.({}));
      ws.on("close", (code) => {
        closes.push(code);
        socket.onclose?.({ code });
      });
      ws.on("message", (data) => socket.onmessage?.({ data: (data as Buffer).toString("base64") }));
      return socket;
    },
  });
  return { client, closes };
}

it("keeps sign-in routes, other origins and device management out of the encrypted channel", async () => {
  const host = await startHost(tempDir(), { lan: true, tutor: null });
  const paired = await pairRemote(host, "Tunnel phone");
  const other = host.host.issuePairing();
  const { client } = remoteClient(host, paired);
  try {
    expect((await client.request("/api/v1/session")).status).toBe(200);
    const pairBody = JSON.stringify({ code: other.code, name: "Second phone" });
    for (const path of [
      "/api/v1/auth/pair", "/api/v1/auth/native", "/api/v1/lessons/../auth/pair", "/api/v1/../auth/bootstrap",
      "/api/v1/%2e%2e/auth/bootstrap", "/api/v1/\tauth/pair", "/auth/bootstrap", "//127.0.0.1/api/v1/session",
      "http://example.com/api/v1/session", "/api/v1\\..\\auth\\pair",
    ]) {
      expect((await client.request(path, { method: "POST", body: pairBody })).status, path).toBe(400);
    }
    // The unused pairing code is still valid: none of the refused requests reached the pairing route.
    expect(host.host.devices.list()).toHaveLength(1);
    expect((await client.request("/api/v1/devices")).status).toBe(403);
    expect((await client.request(`/api/v1/devices/${paired.deviceId}`, { method: "DELETE" })).status).toBe(403);
    expect((await client.request("/api/v1/session", { method: "TRACE" })).status).toBe(400);
  } finally {
    client.close();
  }
}, 15_000);

it("refuses a channel that holds the bearer without the pairing key, and a revoked pairing at hello", async () => {
  const host = await startHost(tempDir(), { lan: true, tutor: null });
  const paired = await pairRemote(host, "Key phone");
  const wrongKey = Buffer.alloc(32, 7).toString("base64url");
  const stranger = remoteClient(host, paired, wrongKey);
  try {
    await expect(stranger.client.request("/api/v1/session")).rejects.toMatchObject({ status: 0 });
    expect(stranger.client.isRevoked).toBe(false);
    expect(stranger.closes).toContain(1008);
  } finally {
    stranger.client.close();
  }

  expect((await host.request("DELETE", `/api/v1/devices/${paired.deviceId}`, { headers: { origin: host.origin } })).status).toBe(200);
  const revoked = remoteClient(host, paired);
  try {
    expect((await revoked.client.request("/api/v1/session")).status).toBe(401);
    expect(revoked.client.isRevoked).toBe(true);
  } finally {
    revoked.client.close();
  }
}, 15_000);
