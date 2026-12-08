import { WebSocket, WebSocketServer } from "ws";
import { expect, it, vi } from "vitest";
import { createHostApi, RemoteClient, type PacketSocket, type PairResponse } from "@learnt/protocol";
import { packetCrypto } from "../src/remoteCrypto.ts";
import { directKind } from "../src/connectionRoutes.ts";
import { lanAddresses } from "../src/devices.ts";
import { startHost, tempDir } from "./harness.ts";

const hostId = "11111111-1111-1111-1111-111111111111";
const clientId = "22222222-2222-2222-2222-222222222222";
const hostTicket = "a".repeat(43);
const clientTicket = "b".repeat(43);

// The Worker owns proof validation. Exercise the actual encrypted transport and settings against a local relay.
vi.mock("@learnt/protocol", async (importOriginal) => ({
  ...await importOriginal<typeof import("@learnt/protocol")>(),
  relayProof: async () => ({ ticket: hostTicket }),
}));

it("disables an active relay route, falls back, and closes the revoked device session", async () => {
  const relay = new WebSocketServer({ host: "127.0.0.1", port: 0, handleProtocols: () => "learnt-relay-v1" });
  await new Promise<void>((resolve) => relay.once("listening", resolve));
  const address = relay.address();
  if (!address || typeof address === "string") throw new Error("Missing relay test address");
  let upstream: WebSocket | undefined;
  let phone: WebSocket | undefined;
  relay.on("connection", (socket, request) => {
    const protocols = request.headers["sec-websocket-protocol"] ?? "";
    if (protocols.includes(hostTicket)) {
      upstream = socket;
      socket.on("message", (frame: Buffer) => {
        if (frame.subarray(0, 36).toString() === clientId && phone?.readyState === WebSocket.OPEN) {
          phone.send(frame.subarray(36));
        }
      });
    } else if (protocols.includes(clientTicket) && upstream?.readyState === WebSocket.OPEN) {
      phone = socket;
      socket.on("message", (frame: Buffer) => {
        if (upstream?.readyState === WebSocket.OPEN) upstream.send(Buffer.concat([Buffer.from(clientId), frame]));
      });
    } else socket.close(1012, "Host unavailable");
  });

  let client: RemoteClient | undefined;
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  try {
    host = await startHost(tempDir(), { lan: true, relay: { origin: `http://127.0.0.1:${address.port}`, id: hostId, privateKey: "test" } });
    await vi.waitFor(() => expect(upstream?.readyState).toBe(WebSocket.OPEN));
    expect((await host.post("/api/v1/devices/routes/Relay/check", {})).json()).toMatchObject({ ok: true, latencyMs: expect.any(Number) });
    const offer = host.host.issuePairing();
    const pair = await fetch(`${host.origin}/api/v1/auth/pair`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: offer.code, name: "Demo iPhone", remoteVersion: 1 }),
    });
    const paired = await pair.json() as PairResponse;
    expect(host.host.devices.linkRelay(paired.deviceId, clientId)).toBe(true);
    const lan = lanAddresses().find((address) => directKind(address) === "LAN");
    const baseUrl = lan ? `http://${lan}:${host.port}` : host.origin;
    client = new RemoteClient({
      baseUrl, token: paired.token, deviceId: paired.deviceId, fingerprint: paired.fingerprint,
      hostName: "Test Mac", remote: paired.remote,
      relay: { origin: "https://relay.test", clientId, hostId, privateKey: "test" },
    }, {
      crypto: packetCrypto, sign: async () => "test",
      relayFetch: async (url) => new Response(JSON.stringify(String(url).endsWith("/challenge")
        ? { challenge: "c".repeat(43) } : { ticket: clientTicket })),
      open(url, protocols) {
        const ws = new WebSocket(url.replace("wss://relay.test", `ws://127.0.0.1:${address.port}`), protocols);
        const wire: PacketSocket = {
          onopen: null, onmessage: null, onclose: null, send: (data) => ws.send(Buffer.from(data, "base64")),
          close: () => ws.terminate(),
        };
        ws.on("open", () => wire.onopen?.({}));
        ws.on("message", (data: Buffer) => wire.onmessage?.({ data: data.toString("base64") }));
        ws.on("close", (code) => wire.onclose?.({ code }));
        ws.on("error", () => ws.terminate());
        return wire;
      },
    });
    client.select("Relay");
    const api = createHostApi({ fetch: client.request });
    expect((await api.session()).fingerprint).toBe(paired.fingerprint);
    expect(client.route).toBe("Relay");
    await vi.waitFor(async () => {
      expect((await host!.get("/api/v1/devices")).json().devices[0]).toMatchObject({ route: "Relay", latencyMs: expect.any(Number) });
    });

    const update = await host.request("PUT", "/api/v1/devices/routes/Relay", {
      headers: { origin: host.origin }, body: { enabled: false },
    });
    expect(update.status, update.text).toBe(200);
    await vi.waitFor(() => expect(client?.connectionIssue).toBe("Relay was disabled on the Mac."));
    expect((await host.post("/api/v1/devices/routes/Relay/check", {})).json()).toMatchObject({ ok: false, detail: "Disabled on this Mac." });
    expect((await api.session()).fingerprint).toBe(paired.fingerprint);
    expect(client.route).toBe("LAN");
    if (lan) {
      client.select(null);
      await vi.waitFor(() => expect(client?.route).toBe("LAN"));
      const updateLan = (enabled: boolean) => host!.request("PUT", "/api/v1/devices/routes/LAN", {
        headers: { origin: host!.origin }, body: { enabled },
      });
      expect((await updateLan(false)).status).toBe(200);
      await vi.waitFor(() => expect(client?.connectionIssue).toBe("LAN was disabled on the Mac."));
      expect((await updateLan(true)).status).toBe(200);
      client.select(null);
      await vi.waitFor(() => expect(client?.route).toBe("LAN"));
      expect(client.connectionIssue).toBeNull();
    }
    const enable = await host.request("PUT", "/api/v1/devices/routes/Relay", {
      headers: { origin: host.origin }, body: { enabled: true },
    });
    expect(enable.status, enable.text).toBe(200);
    await vi.waitFor(async () => {
      expect((await host!.post("/api/v1/devices/routes/Relay/check", {})).json().ok).toBe(true);
    });
    client.select("Relay");
    await vi.waitFor(() => expect(client?.route).toBe("Relay"));

    const revoked = await host.request("DELETE", `/api/v1/devices/${paired.deviceId}`, { headers: { origin: host.origin } });
    expect(revoked.status).toBe(200);
    await vi.waitFor(() => expect(client?.isRevoked).toBe(true));
    await expect(api.session()).rejects.toMatchObject({ status: 401 });
  } finally {
    client?.close();
    await host?.stop();
    for (const socket of relay.clients) socket.terminate();
    await new Promise<void>((resolve) => relay.close(() => resolve()));
  }
}, 15_000);
