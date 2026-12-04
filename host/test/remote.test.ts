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
