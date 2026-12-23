/**
 * Phone pairing (S25-lite): a single-use code from the Mac becomes a per-device, persistent and
 * revocable bearer token; with --lan, LAN connections admit paired devices only.
 */
import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import type { ServerFrame } from "@learnt/protocol";
import { connectionRoute, LanGuard } from "../src/auth.ts";
import { dbPath } from "../src/config.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { hostFingerprint, lanAddresses, MAX_CODE_FAILURES, normalizePairingCode, PAIRING_ALPHABET } from "../src/devices.ts";
import { cid, rawRequest, startHost, tempDir, type Running, type WsClient } from "./harness.ts";

const PAIR = "/api/v1/auth/pair";

/** POST /auth/pair the way the phone does: JSON body, loopback Host, no Origin, no cookie. */
function pair(host: Running, code: unknown, name: unknown = "Harris's iPhone", extra: Record<string, string> = {}) {
  return rawRequest(
    host.port,
    "POST",
    PAIR,
    { host: `127.0.0.1:${host.port}`, "content-type": "application/json", ...extra },
    JSON.stringify({ code, name }),
  );
}

async function paired(host: Running, name = "Phone"): Promise<{ token: string; deviceId: string }> {
  const r = await pair(host, host.host.issuePairing().code, name);
  expect(r.status, r.text).toBe(200);
  return r.json();
}

/** A request as the phone sends it: device bearer, loopback Host, no Origin, no cookie. */
function device(host: Running, token: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { host: `127.0.0.1:${host.port}`, authorization: `Bearer ${token}` };
  if (body !== undefined) headers["content-type"] = "application/json";
  return rawRequest(host.port, method, path, headers, body === undefined ? undefined : JSON.stringify(body));
}

async function deviceSocket(host: Running, token: string, origin?: string, address?: string): Promise<WsClient> {
  const cookie = host.cookie;
  host.cookie = null;
  try {
    return await host.connect({ authorization: `Bearer ${token}`, origin }, address);
  } finally {
    host.cookie = cookie;
  }
}

async function until(ws: WsClient, pred: (f: ServerFrame) => boolean): Promise<void> {
  for (;;) if (pred(await ws.next())) return;
}

describe("pairing codes", () => {
  it("formats codes and fingerprints", async () => {
    const host = await startHost(tempDir());
    const offer = host.host.issuePairing();
    expect(offer.code).toMatch(new RegExp(`^[${PAIRING_ALPHABET}]{4}-[${PAIRING_ALPHABET}]{4}$`));
    expect(PAIRING_ALPHABET).not.toMatch(/[ILOU]/);
    expect(offer.fingerprint).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){4}$/);
    expect(offer.fingerprint).toBe(hostFingerprint(host.host.devices.hostId));
    expect(offer.urls.at(-1)).toBe(`http://127.0.0.1:${host.port}`);
    expect(offer.link).toBe(
      `learnt://pair?host=${encodeURIComponent(`http://127.0.0.1:${host.port}`)}&code=${offer.code}&fp=${offer.fingerprint}`,
    );
    expect(Date.parse(offer.expiresAt) - Date.now()).toBeGreaterThan(290_000);
    expect(normalizePairingCode(" ab12 cd34 ")).toBe("AB12CD34");
    expect(normalizePairingCode("ab12-cd34")).toBe("AB12CD34");
    expect(normalizePairingCode("AB12CD3I")).toBeNull();
    expect(normalizePairingCode("AB12CD3")).toBeNull();
  });

  it("pairs once; the bearer reads, writes and subscribes over loopback without Origin", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const offer = host.host.issuePairing();
    // Lowercase and without the dash is fine.
    const r = await pair(host, offer.code.replace("-", "").toLowerCase(), "  Harris's iPhone  ");
    expect(r.status, r.text).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["set-cookie"]).toBeUndefined();
    const body = r.json();
    expect(Object.keys(body).sort()).toEqual(["deviceId", "fingerprint", "hostId", "hostName", "token"]);
    expect(body.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.deviceId).toMatch(/^dev_[a-f0-9]{32}$/);
    expect(body.fingerprint).toBe(offer.fingerprint);
    // The token is never stored in plain text.
    const row = host.host.db.get("SELECT name, token_hash FROM devices WHERE id = ?", body.deviceId)!;
    expect(row.name).toBe("Harris's iPhone");
    expect(row.token_hash).not.toBe(body.token);

    // Single use.
    expect((await pair(host, offer.code)).status).toBe(401);
    expect(host.host.pairing.current()).toBeNull();

    const session = (await device(host, body.token, "GET", "/api/v1/session")).json();
    expect(session).toMatchObject({ authenticated: true, client: "device", fingerprint: offer.fingerprint });
    expect((await device(host, body.token, "GET", "/api/v1/lessons")).json().lessons).toHaveLength(1);

    const ws = await deviceSocket(host, body.token);
    expect((await ws.subscribe(lesson, 1)).at(-1)?.kind).toBe("subscribed");
    const sent = await device(host, body.token, "POST", `/api/v1/lessons/${lesson}/commands`, { commandId: cid(), kind: "message.send", text: "from the phone" });
    expect(sent.status, sent.text).toBe(200);
    await until(ws, (f) => f.kind === "event" && f.event.type === "turn.completed");
    await ws.close();
    expect((await host.get("/api/v1/session")).json().client).toBe("browser");
  });

  it("refuses a wrong, expired or missing code, a bad name and any Origin", async () => {
    const host = await startHost(tempDir());
    expect((await pair(host, "ABCD-EFGH")).json().error.code).toBe("pairing_failed"); // no active code
    const offer = host.host.issuePairing();
    expect((await pair(host, offer.code, "")).status).toBe(400);
    expect((await pair(host, offer.code, "x".repeat(65))).status).toBe(400);
    expect((await pair(host, offer.code, "line\nbreak")).status).toBe(400);
    const fromPage = await pair(host, offer.code, "Phone", { origin: host.origin });
    expect(fromPage.status).toBe(403);
    // None of that consumed the code.
    expect((await pair(host, offer.code)).status).toBe(200);
    expect((await rawRequest(host.port, "GET", PAIR, { host: `127.0.0.1:${host.port}` })).status).toBe(405);

    const expiring = await startHost(tempDir(), { pairingTtl: 0.05 });
    const code = expiring.host.issuePairing().code;
    await new Promise((r) => setTimeout(r, 100));
    const late = await pair(expiring, code);
    expect(late.status).toBe(401);
    expect(late.json().error.code).toBe("pairing_failed");
  });

  it("burns the code after five wrong attempts", async () => {
    const host = await startHost(tempDir());
    const { code } = host.host.issuePairing();
    const wrong = code.startsWith("0") ? "1111-1111" : "0000-0000";
    for (let i = 1; i < MAX_CODE_FAILURES; i++) expect((await pair(host, wrong)).status).toBe(401);
    const last = await pair(host, wrong);
    expect(last.status).toBe(429);
    expect(last.json().error.code).toBe("pairing_rate_limited");
    expect((await pair(host, code)).status).toBe(429);
    // A new code works again.
    expect((await pair(host, host.host.issuePairing().code)).status).toBe(200);
  });

  it("caps failed attempts across codes per minute", async () => {
    const host = await startHost(tempDir());
    for (let n = 0; n < 4; n++) {
      host.host.issuePairing();
      for (let i = 0; i < MAX_CODE_FAILURES; i++) await pair(host, "zzzz-zzzz");
    }
    const r = await pair(host, host.host.issuePairing().code);
    expect(r.status).toBe(429);
  });
});

describe("device management", () => {
  it("creates a device with only a bearer credential when remote access is omitted", async () => {
    const { host } = await startHost(tempDir());
    const device = host.devices.create("Original phone");
    expect(device).toStrictEqual({ deviceId: expect.any(String), token: expect.any(String) });
    expect(host.devices.authenticate(device.token)).toBe(device.deviceId);
    expect(host.devices.remote(device.deviceId, false)).toBeNull();
  });

  it("lists devices, issues and cancels codes from the browser and the Mac app", async () => {
    const host = await startHost(tempDir());
    let list = (await host.get("/api/v1/devices")).json();
    expect(list).toEqual({
      devices: [],
      pairing: null,
      hostName: expect.any(String),
      relayAccountUrl: expect.any(String),
      routes: expect.arrayContaining([expect.objectContaining({ kind: "LAN", configured: false })]),
      fingerprint: host.host.devices.fingerprint,
      lan: { enabled: false, urls: [`http://127.0.0.1:${host.port}`] },
    });
    const created = await host.post("/api/v1/devices/pairing", {});
    expect(created.status).toBe(200);
    expect(created.headers["cache-control"]).toBe("no-store");
    const offer = created.json();
    expect(Object.keys(offer).sort()).toEqual(["code", "expiresAt", "fingerprint", "hostName", "link", "qr", "urls"]);
    list = (await host.get("/api/v1/devices")).json();
    expect(list.pairing).toEqual(offer);

    // A cookie write still needs the Origin.
    expect((await host.request("POST", "/api/v1/devices/pairing")).status).toBe(403);
    const cancelled = await host.request("DELETE", "/api/v1/devices/pairing", { headers: { origin: host.origin } });
    expect(cancelled.status).toBe(200);
    expect((await pair(host, offer.code)).status).toBe(401);

    const { deviceId } = await paired(host, "iPad");
    list = (await host.get("/api/v1/devices")).json();
    expect(list.devices).toEqual([{ id: deviceId, name: "iPad", createdAt: expect.any(String), lastSeenAt: expect.any(String) }]);
  });

  it("refuses device management to a paired device", async () => {
    const host = await startHost(tempDir());
    const { token, deviceId } = await paired(host);
    expect((await device(host, token, "GET", "/api/v1/devices")).status).toBe(403);
    expect((await device(host, token, "POST", "/api/v1/devices/pairing", {})).status).toBe(403);
    expect((await device(host, token, "DELETE", "/api/v1/devices/pairing")).status).toBe(403);
    expect((await device(host, token, "DELETE", `/api/v1/devices/${deviceId}`)).status).toBe(403);
    expect(host.host.devices.list()).toHaveLength(1);
  });

  it("revokes a device: HTTP 401 and its open sockets close with 4401", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const phone = await paired(host, "Phone");
    const other = await paired(host, "Tablet");
    const ws = await deviceSocket(host, phone.token);
    await ws.subscribe(lesson, 1);
    const idleSocket = await deviceSocket(host, phone.token, host.origin);
    const otherWs = await deviceSocket(host, other.token);

    const r = await host.request("DELETE", `/api/v1/devices/${phone.deviceId}`, { headers: { origin: host.origin } });
    expect(r.status, r.text).toBe(200);
    expect(r.json()).toEqual({ id: phone.deviceId, revokedAt: expect.any(String) });
    expect(await ws.closed).toBe(4401);
    expect(await idleSocket.closed).toBe(4401);
    const refused = await device(host, phone.token, "GET", "/api/v1/lessons");
    expect(refused.status).toBe(401);
    expect(refused.json().error.code).toBe("unauthorized");
    expect(await (await deviceSocket(host, phone.token)).closed).toBe(4401);
    expect((await host.request("DELETE", `/api/v1/devices/${phone.deviceId}`, { headers: { origin: host.origin } })).status).toBe(404);

    // Other devices are untouched.
    expect((await device(host, other.token, "GET", "/api/v1/lessons")).status).toBe(200);
    expect(otherWs.ws.readyState).toBe(otherWs.ws.OPEN);
    expect(host.host.devices.list().map((d) => d.name)).toEqual(["Tablet"]);
    await otherWs.close();
  });

  it("keeps a device token across a host restart, unlike the Mac app's session", async () => {
    const dir = tempDir();
    let host = await startHost(dir, { signedIn: false });
    const { token } = await paired(host);
    const launch = host.host.auth.issueBootstrap("native");
    const exchanged = await rawRequest(host.port, "POST", "/api/v1/auth/native", { host: `127.0.0.1:${host.port}`, authorization: `Bearer ${launch}` });
    const native = exchanged.json().token;
    expect((await device(host, native, "GET", "/api/v1/session")).json().client).toBe("native");
    const fingerprint = host.host.devices.fingerprint;
    await host.stop();

    host = await startHost(dir, { signedIn: false });
    expect(host.host.devices.fingerprint).toBe(fingerprint);
    expect((await device(host, token, "GET", "/api/v1/session")).json().client).toBe("device");
    expect((await device(host, native, "GET", "/api/v1/session")).status).toBe(401);
  });

  it("revokes only the device signing itself out and closes its socket", async () => {
    const host = await startHost(tempDir());
    const phone = await paired(host);
    const other = await paired(host, "Tablet");
    const socket = await deviceSocket(host, phone.token);
    const otherSocket = await deviceSocket(host, other.token);
    const response = await device(host, phone.token, "POST", "/api/v1/session/sign-out");
    expect(response.status, response.text).toBe(200);
    expect(await socket.closed).toBe(4401);
    expect((await device(host, phone.token, "GET", "/api/v1/session")).status).toBe(401);
    expect(await (await deviceSocket(host, phone.token)).closed).toBe(4401);
    expect((await device(host, other.token, "GET", "/api/v1/session")).status).toBe(200);
    expect(otherSocket.ws.readyState).toBe(otherSocket.ws.OPEN);
    expect((await host.get("/api/v1/session")).status).toBe(200);
    await otherSocket.close();
  });

  it.each([13, 14])("preserves a pairing and fingerprint while upgrading S25 slot %i", async (slot) => {
    const dir = tempDir();
    const host = await startHost(dir);
    const { token } = await paired(host);
    const { fingerprint } = host.host.devices;
    await host.stop();

    // Build the original schema and transfer just the existing pairing and host identity.
    const legacyDir = tempDir();
    const legacy = new Database(dbPath({ dataDir: legacyDir }));
    try {
      const devices = MIGRATIONS.find(([name]) => name === "0024_devices.sql")!;
      const prior = MIGRATIONS.filter(([name]) => Number(name.slice(0, 4)) < slot);
      legacy.migrate([...prior, [`00${slot}_devices.sql`, devices[1]]]);
      legacy.run("ATTACH DATABASE ? AS paired_library", host.host.db.path);
      legacy.conn.exec(`
        DELETE FROM host_identity;
        INSERT INTO host_identity SELECT * FROM paired_library.host_identity;
        INSERT INTO devices SELECT * FROM paired_library.devices;
      `);
    } finally {
      legacy.close();
    }
    const upgraded = await startHost(legacyDir);
    expect(upgraded.host.db.schemaVersion()).toBeGreaterThanOrEqual(24);
    expect(upgraded.host.db.migrate()).toEqual([]);
    expect(upgraded.host.db.all("SELECT name FROM schema_migrations ORDER BY version").map(row => row.name)).toEqual(MIGRATIONS.map(([name]) => name));
    expect(upgraded.host.db.all("SELECT * FROM study_goals")).toEqual([]);
    expect((await device(upgraded, token, "GET", "/api/v1/session")).json()).toMatchObject({ client: "device", fingerprint });
    await upgraded.stop();
    const restarted = await startHost(legacyDir);
    expect((await device(restarted, token, "GET", "/api/v1/session")).json()).toMatchObject({ client: "device", fingerprint });
  });

  it("adds devices to a routing library and preserves routing and identity on restart", async () => {
    const dir = tempDir();
    const db = new Database(dbPath({ dataDir: dir }));
    try {
      db.migrate(MIGRATIONS.slice(0, -1));
      db.run("INSERT INTO tutor_routing VALUES ('demo', 'v1', '{}')");
    } finally {
      db.close();
    }
    const first = await startHost(dir);
    const identity = first.host.devices.hostId;
    await first.stop();
    const second = await startHost(dir);
    expect(second.host.devices.hostId).toBe(identity);
    expect(second.host.db.migrate()).toEqual([]);
    expect(second.host.db.get("SELECT * FROM tutor_routing WHERE adapter = 'demo'")).toEqual({ adapter: "demo", version: "v1", config_json: "{}" });
  });
});

describe("LAN connections", () => {
  type FakeReq = Pick<IncomingMessage, "rawHeaders" | "headers" | "url" | "method"> & { socket: { localAddress: string } };
  const lanReq = (path: string, headers: string[], localAddress = "192.168.1.20", method = "GET"): FakeReq => {
    const lower: Record<string, string> = {};
    for (let i = 0; i + 1 < headers.length; i += 2) lower[headers[i]!.toLowerCase()] = headers[i + 1]!;
    return { url: path, method, rawHeaders: headers, headers: lower, socket: { localAddress } };
  };

  it("classifies connections by local address", () => {
    expect(connectionRoute({ socket: { localAddress: "127.0.0.1" } })).toBe("loopback");
    expect(connectionRoute({ socket: { localAddress: "::ffff:127.0.0.1" } })).toBe("loopback");
    expect(connectionRoute({ socket: { localAddress: "::1" } })).toBe("loopback");
    expect(connectionRoute({ socket: { localAddress: "192.168.1.20" } })).toBe("lan");
    expect(connectionRoute({ socket: { localAddress: "100.101.102.103" } })).toBe("lan");
    expect(connectionRoute({ socket: {} })).toBe("lan");
  });

  it("admits device bearers only, without Origin or cookie, on the address it reached", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    await host.signIn();
    const { token } = await paired(host);
    const launch = host.host.auth.issueBootstrap("native");
    const nativeToken = (await rawRequest(host.port, "POST", "/api/v1/auth/native", { host: `127.0.0.1:${host.port}`, authorization: `Bearer ${launch}` })).json().token;
    const guard = new LanGuard(8765);
    const auth = host.host.auth;
    const H = "192.168.1.20:8765";
    const check = (req: FakeReq, ws = false) => guard.check(req, ws);

    const ok = lanReq("/api/v1/lessons", ["Host", H, "Authorization", `Bearer ${token}`]);
    expect(check(ok)).toBeNull();
    expect(auth.identify(ok, "lan")).toMatchObject({ kind: "device" });
    expect(check(lanReq("/api/v1/events", ["Host", H, "Authorization", `Bearer ${token}`]), true)).toBeNull();
    expect(check(lanReq("/api/v1/auth/pair", ["Host", H], undefined, "POST"))).toBeNull();
    // IPv4-mapped local address.
    expect(check(lanReq("/api/v1/lessons", ["Host", H, "Authorization", `Bearer ${token}`], "::ffff:192.168.1.20"))).toBeNull();

    // Origin refused, even with a device bearer.
    expect(check(lanReq("/api/v1/lessons", ["Host", H, "Authorization", `Bearer ${token}`, "Origin", `http://${H}`]))?.status).toBe(403);
    // Cookie refused (alone or alongside a bearer); never authenticates on the LAN.
    const cookie = lanReq("/api/v1/lessons", ["Host", H, "Cookie", `learnt_session=${host.cookie}`]);
    expect(check(cookie)?.status).toBe(403);
    expect(auth.identify(cookie, "loopback")).toEqual({ kind: "browser" });
    expect(auth.identify(cookie, "lan")).toBeNull();
    expect(check(lanReq("/api/v1/lessons", ["Host", H, "Authorization", `Bearer ${token}`, "Cookie", "learnt_session=x"]))?.status).toBe(403);
    // A native session bearer passes the structural check but never authenticates on the LAN.
    const native = lanReq("/api/v1/lessons", ["Host", H, "Authorization", `Bearer ${nativeToken}`]);
    expect(check(native)).toBeNull();
    expect(auth.identify(native, "loopback")).toEqual({ kind: "native" });
    expect(auth.identify(native, "lan")).toBeNull();
    // Bootstrap, the web UI and the native exchange are not on the LAN.
    expect(check(lanReq(`/auth/bootstrap?token=${host.host.auth.issueBootstrap()}`, ["Host", H]))?.status).toBe(404);
    expect(check(lanReq("/", ["Host", H]))?.status).toBe(404);
    expect(check(lanReq("/index.html", ["Host", H]))?.status).toBe(404);
    expect(check(lanReq("/api/v1/auth/native", ["Host", H, "Authorization", `Bearer ${token}`], undefined, "POST"))?.status).toBe(403);
    // Wrong, missing or duplicated Host.
    for (const hostHeader of [["Host", "127.0.0.1:8765"], ["Host", "192.168.1.21:8765"], ["Host", "192.168.1.20:9999"], ["Host", "evil.example"], [], ["Host", H, "Host", H]]) {
      expect(check(lanReq("/api/v1/lessons", [...hostHeader, "Authorization", `Bearer ${token}`]))?.status).toBe(403);
    }
    // No credentials at all.
    expect(check(lanReq("/api/v1/lessons", ["Host", H]))?.status).toBe(401);
    // Revoked: structurally fine, never authenticates.
    const { deviceId, token: revoked } = await paired(host);
    host.host.devices.revoke(deviceId);
    expect(auth.identify(lanReq("/api/v1/lessons", ["Host", H, "Authorization", `Bearer ${revoked}`]), "lan")).toBeNull();
  });

  it("keeps loopback rules unchanged and serves paired devices on a LAN address with --lan", async () => {
    const host = await startHost(tempDir(), { lan: true });
    const { token, deviceId } = await paired(host);
    // Loopback is unchanged: the browser still works, Origin rules still apply.
    expect((await host.get("/api/v1/lessons")).status).toBe(200);
    expect((await host.request("POST", "/api/v1/lessons", { body: { commandId: cid(), title: "x" } })).status).toBe(403);
    const list = (await host.get("/api/v1/devices")).json();
    expect(list.lan.enabled).toBe(true);
    expect(list.lan.urls.at(-1)).toBe(`http://127.0.0.1:${host.port}`);

    const ip = lanAddresses()[0];
    if (!ip) return; // no LAN interface on this machine
    expect(list.lan.urls[0]).toBe(`http://${ip}:${host.port}`);
    const viaLan = (headers: Record<string, string>, path = "/api/v1/lessons", method = "GET") =>
      new Promise<number>((resolve, reject) => {
        import("node:http").then(({ request }) => {
          const req = request({ host: ip, port: host.port, method, path, headers, setHost: false }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          });
          req.on("error", reject);
          req.end();
        }, reject);
      });
    const H = `${ip}:${host.port}`;
    expect(await viaLan({ host: H, authorization: `Bearer ${token}` })).toBe(200);
    expect(await viaLan({ host: H, cookie: `learnt_session=${host.cookie}` })).toBe(403);
    expect(await viaLan({ host: H, authorization: `Bearer ${token}`, origin: `http://${H}` })).toBe(403);
    expect(await viaLan({ host: H }, "/")).toBe(404);
    await expect(
      host.connect({ authorization: `Bearer ${token}` }).then((ws) => ws.close()),
    ).resolves.toBeUndefined();
    await expect(deviceSocket(host, token, `http://${H}`, ip)).rejects.toMatchObject({ status: 403 });
    const socket = await deviceSocket(host, token, undefined, ip);
    const lesson = await host.createLesson();
    expect((await socket.subscribe(lesson, 1)).at(-1)?.kind).toBe("subscribed");
    expect((await host.request("DELETE", `/api/v1/devices/${deviceId}`, { headers: { origin: host.origin } })).status).toBe(200);
    expect(await socket.closed).toBe(4401);
    expect(await viaLan({ host: H, authorization: `Bearer ${token}` })).toBe(401);
    expect(await (await deviceSocket(host, token, undefined, ip)).closed).toBe(4401);
  });
});
