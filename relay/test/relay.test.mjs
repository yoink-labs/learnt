import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { buildRelay } from "../scripts/build.mjs";
import { compatibilityDate, development } from "../scripts/config.mjs";
import { authenticator } from "./authenticator.mjs";

const protocol = "learnt-relay-v1";
const remote = process.env.LEARNT_RELAY_VERIFY_DEVELOPMENT === "1";
const base = new URL(remote ? development.origin : "http://localhost");
const workerPath = new URL("../dist/worker.mjs", import.meta.url);
const marker = "S40-privacy-test-lesson-content";

function client(dispatch) {
  const cookies = new Map();
  return async (path, method, data, status = 200, origin = base.origin) => {
    const headers = new Headers({ Origin: origin });
    if (cookies.size) headers.set("Cookie", Array.from(cookies, ([key, value]) => `${key}=${value}`).join("; "));
    if (data !== undefined) headers.set("Content-Type", "application/json");
    const response = await dispatch(new URL(path, base), {
      method, headers, body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(10_000),
    });
    for (const header of response.headers.getSetCookie()) {
      assert.match(header, /; HttpOnly; Secure; SameSite=Strict;/);
      const cookie = header.split(";")[0];
      const index = cookie.indexOf("=");
      cookies.set(cookie.slice(0, index), cookie.slice(index + 1));
    }
    const payload = await response.json();
    assert.equal(response.status, status, `${method} ${path} (HTTP ${response.status}): ${payload.error ?? ""}`);
    return payload;
  };
}

async function registerDevice(api, role) {
  const keys = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", keys.publicKey)).toString("base64url");
  const payload = { name: `S40 verification ${role}`, role, publicKey };
  await api("/api/devices", "POST", { ...payload, lesson: marker }, 400);
  const { id } = await api("/api/devices", "POST", payload, 201);
  return { id, privateKey: keys.privateKey };
}

async function prove(api, device, data) {
  const root = `/api/devices/${device.id}`;
  const { challenge } = await api(`${root}/challenge`, "POST", data);
  const bytes = new TextEncoder().encode(`learnt-device-v1:${challenge}`);
  const signature = Buffer.from(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, device.privateKey, bytes,
  )).toString("base64url");
  return api(`${root}/proof`, "POST", { challenge, signature });
}

function event(socket, name) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`WebSocket ${name} timeout`)), 10_000);
    timeout.unref();
    socket.addEventListener(name, (value) => { clearTimeout(timeout); resolve(value); }, { once: true });
  });
}

async function openSocket(dispatch, ticket, sockets, expected = 101) {
  if (remote) {
    const socket = new WebSocket(base.origin.replace("https:", "wss:") + "/api/relay", [protocol, `ticket.${ticket}`]);
    sockets.push(socket);
    const result = await Promise.race([event(socket, "open"), event(socket, "error")]);
    // Node's standard WebSocket reports refused HTTP upgrades through an error event.
    assert.equal(result.type, expected === 101 ? "open" : "error");
    if (expected !== 101) return;
    assert.equal(socket.protocol, protocol);
    socket.binaryType = "arraybuffer";
    return socket;
  }
  const response = await dispatch(new URL("/api/relay", base), {
    headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `${protocol}, ticket.${ticket}` },
  });
  assert.equal(response.status, expected);
  if (expected !== 101) return;
  assert.equal(response.headers.get("Sec-WebSocket-Protocol"), protocol);
  response.webSocket.accept();
  sockets.push(response.webSocket);
  return response.webSocket;
}

test(`passkeys, device revocation and opaque forwarding (${remote ? "development" : "local Worker"})`, async (t) => {
  let dispatch = fetch;
  let db;
  if (!remote) {
    const { Miniflare, convertV4MiniflareOptions } = await import("miniflare");
    await buildRelay();
    const miniflare = new Miniflare(convertV4MiniflareOptions({
      telemetry: { enabled: false },
      scriptPath: workerPath.pathname,
      modules: true,
      compatibilityDate,
      durableObjects: { HOST_RELAY: { className: "HostRelay", useSQLite: true } },
      d1Databases: ["DB"],
      ratelimits: { AUTH_LIMIT: { namespace_id: "1040", simple: { limit: 30, period: 60 } } },
      bindings: { ACCOUNT_ORIGIN: base.origin },
    }));
    t.after(() => miniflare.dispose());
    dispatch = miniflare.dispatchFetch.bind(miniflare);
    db = await miniflare.getD1Database("DB");
    const sql = await readFile(new URL("../migrations/0001_registry.sql", import.meta.url), "utf8");
    await db.batch(sql.split(";").map((statement) => statement.trim()).filter(Boolean).map((statement) => db.prepare(statement)));
  }

  const sockets = [];
  const api = client(dispatch);
  try {
    assert.deepEqual(await api("/health", "GET"), { status: "ok" });
    await api("/api/devices", "GET", undefined, 401);
    await api("/api/passkeys/register/options", "POST", {}, 403, "https://example.com");
    const key = authenticator(base.origin);
    const options = await api("/api/passkeys/register/options", "POST");
    const enrollment = { credential: key.register(options) };
    await api("/api/passkeys/register/verify", "POST", enrollment);
    await api("/api/passkeys/register/verify", "POST", enrollment, 400);
    assert.deepEqual(await api("/api/session", "GET"), { signedIn: true });
    await api("/api/logout", "POST");
    await api("/api/devices", "GET", undefined, 401);
    const assertion = await api("/api/passkeys/login/options", "POST");
    await api("/api/passkeys/login/verify", "POST", { credential: key.assert(assertion) });

    const host = await registerDevice(api, "host");
    const device = await registerDevice(api, "client");
    await api(`/api/devices/${device.id}/challenge`, "POST", { action: "connect", hostId: host.id }, 403);
    await prove(api, host, { action: "allow", hostId: host.id, clientId: device.id });
    const { ticket: hostTicket } = await prove(api, host, { action: "connect", hostId: host.id });
    const hostSocket = await openSocket(dispatch, hostTicket, sockets);
    await openSocket(dispatch, hostTicket, sockets, 403);
    const connect = { action: "connect", hostId: host.id };
    const { ticket } = await prove(api, device, connect);
    const deviceSocket = await openSocket(dispatch, ticket, sockets);

    const cipher = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const iv = randomBytes(12);
    const ciphertext = Buffer.from(await crypto.subtle.encrypt(
      { name: "AES-GCM", iv }, cipher, Buffer.from(marker),
    ));
    const atHost = event(hostSocket, "message");
    deviceSocket.send(ciphertext);
    const envelope = Buffer.from((await atHost).data);
    assert.deepEqual(envelope, Buffer.concat([Buffer.from(device.id), ciphertext]));
    const atDevice = event(deviceSocket, "message");
    hostSocket.send(envelope);
    const echoed = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, cipher, (await atDevice).data);
    assert.equal(Buffer.from(echoed).toString(), marker);

    const { ticket: outstanding } = await prove(api, device, connect);
    const closed = event(deviceSocket, "close");
    await api(`/api/devices/${device.id}`, "DELETE");
    assert.equal((await closed).code, 4003);
    await openSocket(dispatch, outstanding, sockets, 403);
    await api(`/api/devices/${device.id}/challenge`, "POST", connect, 403);
    const { devices } = await api("/api/devices", "GET");
    assert.equal(devices.length, 2);
    assert.ok(devices.find((row) => row.id === device.id)?.revoked_at);
    assert.ok(devices.find((row) => row.id === host.id)?.last_connected_at);
    assert.ok(!JSON.stringify(devices).includes(marker));
    if (db) {
      const { results } = await db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all();
      // Inspect data in each application table after forwarding a sample.
      const applicationTables = results.map(({ name }) => name).filter((name) => !name.startsWith("_") && !name.startsWith("sqlite_"));
      assert.deepEqual(applicationTables.sort(), ["accounts", "device_challenges", "devices", "passkey_challenges", "passkeys", "relay_tickets", "routes", "sessions"]);
      for (const table of applicationTables) {
        const { results: records } = await db.prepare(`SELECT * FROM "${table}"`).all();
        const encoded = JSON.stringify(records);
        assert.ok(!encoded.includes(marker) && !encoded.includes(ciphertext.toString("base64url")));
      }
    }
    const inspectionSeconds = Number(process.env.LEARNT_RELAY_INSPECTION_SECONDS ?? "0");
    if (remote && inspectionSeconds > 0 && inspectionSeconds <= 60) {
      t.diagnostic("D1 inspection window open after forwarding and revocation");
      await delay(inspectionSeconds * 1000);
    }
    const hostClosed = event(hostSocket, "close");
    await api("/api/account", "DELETE");
    assert.equal((await hostClosed).code, 4003);
    assert.deepEqual(await api("/api/session", "GET"), { signedIn: false });
    if (db) {
      for (const table of ["accounts", "devices", "device_challenges", "passkeys", "relay_tickets", "routes", "sessions"]) {
        assert.equal(await db.prepare(`SELECT count(*) AS count FROM ${table}`).first("count"), 0);
      }
    }
  } finally {
    for (const socket of sockets) {
      if (socket.readyState === WebSocket.OPEN) socket.close();
    }
    // Clean up a remote test account if an assertion failed after sign-in.
    if ((await api("/api/session", "GET")).signedIn) await api("/api/account", "DELETE");
  }
});
