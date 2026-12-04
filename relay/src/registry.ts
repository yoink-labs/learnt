import type { Session } from "./account";
import { body, digest, encode, fromBase64url, HttpError, isId, isToken, json, randomToken } from "./http";

type Device = { id: string; account_id: string; role: "client" | "host"; public_key: string; revoked_at: number | null };
type Ticket = { device_id: string; host_id: string };
type Pending = Ticket & { action: "connect" | "allow"; client_id: string | null };

export const protocol = "learnt-relay-v1";

export function activeRoute(db: D1Database, hostId: string, deviceId: string) {
  return db.prepare(`
    SELECT d.role FROM devices d JOIN devices h ON h.id = ? AND h.account_id = d.account_id
    WHERE d.id = ? AND d.revoked_at IS NULL AND h.revoked_at IS NULL AND h.role = 'host'
    AND (d.id = h.id OR EXISTS (SELECT 1 FROM routes WHERE host_id = h.id AND client_id = d.id))
  `).bind(hostId, deviceId).first<{ role: Device["role"] }>();
}

function device(db: D1Database, accountId: string, id: string) {
  return db.prepare("SELECT id, account_id, role, public_key, revoked_at FROM devices WHERE account_id = ? AND id = ?")
    .bind(accountId, id).first<Device>();
}

export async function listDevices(db: D1Database, current: Session) {
  const { results } = await db.prepare(`
    SELECT id, name, role, created_at, revoked_at, last_connected_at FROM devices
    WHERE account_id = ? ORDER BY created_at DESC, id LIMIT 200
  `).bind(current.account_id).all();
  return json({ devices: results });
}

function importKey(key: string) {
  return crypto.subtle.importKey("raw", fromBase64url(key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
}

export async function registerDevice(db: D1Database, current: Session, request: Request) {
  const payload = await body(request);
  const { name, role, publicKey } = payload;
  if (Object.keys(payload).length !== 3 || typeof name !== "string" || name.trim().length < 1 ||
      name.trim().length > 60 || /[\u0000-\u001f\u007f]/.test(name) || (role !== "client" && role !== "host") ||
      typeof publicKey !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(publicKey)) {
    throw new HttpError(400, "Provide a device name, role and P-256 public key");
  }
  if (!await importKey(publicKey).catch(() => null)) throw new HttpError(400, "Invalid device public key");
  const created = await db.prepare(`
    INSERT INTO devices (id, account_id, name, role, public_key, created_at)
    SELECT ?, ?, ?, ?, ?, ?
    WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ? AND deleting = 0)
      AND (SELECT count(*) FROM devices WHERE account_id = ?) < 200
    ON CONFLICT(account_id, role, public_key) DO NOTHING
    RETURNING id
  `).bind(crypto.randomUUID(), current.account_id, name.trim(), role, publicKey, Date.now(), current.account_id, current.account_id)
    .first<{ id: string }>();
  if (!created) throw new HttpError(409, "Device key already registered or account device limit reached");
  return json(created, 201);
}

async function challengeDevice(db: D1Database, current: Session | null, id: string) {
  return current ? device(db, current.account_id, id) : db.prepare(
    "SELECT id, account_id, role, public_key, revoked_at FROM devices WHERE id = ?",
  ).bind(id).first<Device>();
}

export async function deviceChallenge(db: D1Database, current: Session | null, id: string, request: Request) {
  const registered = await challengeDevice(db, current, id);
  if (!registered || registered.revoked_at !== null) throw new HttpError(403, "Device unavailable");
  const { action, hostId, clientId } = await body(request);
  if (action === "connect" && isId(hostId)) {
    if (!await activeRoute(db, hostId, id)) throw new HttpError(403, "Relay route unavailable");
  } else if (action === "allow" && registered.role === "host" && hostId === id && isId(clientId)) {
    const client = await device(db, registered.account_id, clientId);
    if (client?.role !== "client" || client.revoked_at !== null) throw new HttpError(403, "Client unavailable");
  } else {
    throw new HttpError(400, "Invalid device operation");
  }
  const challenge = randomToken();
  const now = Date.now();
  const table = current ? "device_challenges" : "native_device_challenges";
  await db.batch([
    db.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).bind(now),
    db.prepare("DELETE FROM relay_tickets WHERE expires_at <= ?").bind(now),
    current ? db.prepare("INSERT INTO device_challenges VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(await digest(challenge), id, current.digest, action, hostId, action === "allow" ? clientId : null, now + 60_000)
      : db.prepare("INSERT INTO native_device_challenges VALUES (?, ?, ?, ?, ?, ?)")
        .bind(await digest(challenge), id, action, hostId, action === "allow" ? clientId : null, now + 60_000),
  ]);
  return json({ challenge });
}

export async function deviceProof(db: D1Database, current: Session | null, id: string, request: Request) {
  const { challenge, signature } = await body(request);
  if (!isToken(challenge) || typeof signature !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(signature)) {
    throw new HttpError(400, "Invalid device proof");
  }
  const registered = await challengeDevice(db, current, id);
  if (!registered || registered.revoked_at !== null) throw new HttpError(403, "Device unavailable");
  const hash = await digest(challenge);
  const now = Date.now();
  const pending = await (current ? db.prepare(`
    DELETE FROM device_challenges WHERE digest = ? AND device_id = ? AND session_digest = ? AND expires_at > ?
    RETURNING device_id, host_id, action, client_id
  `).bind(hash, id, current.digest, now) : db.prepare(`
    DELETE FROM native_device_challenges WHERE digest = ? AND device_id = ? AND expires_at > ?
    RETURNING device_id, host_id, action, client_id
  `).bind(hash, id, now)).first<Pending>();
  if (!pending || !await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" }, await importKey(registered.public_key),
    fromBase64url(signature), encode(`learnt-${current ? "" : "native-"}device-v1:${challenge}`),
  )) throw new HttpError(403, "Device proof refused");
  if (pending.action === "allow") {
    const linked = await db.prepare(`
      INSERT INTO routes (host_id, client_id)
      SELECT h.id, c.id FROM devices h JOIN devices c ON c.account_id = h.account_id
      WHERE h.id = ? AND c.id = ? AND h.role = 'host' AND c.role = 'client'
      AND h.revoked_at IS NULL AND c.revoked_at IS NULL
      ON CONFLICT(host_id, client_id) DO UPDATE SET client_id = excluded.client_id
      RETURNING client_id
    `).bind(pending.host_id, pending.client_id).first();
    if (!linked) throw new HttpError(403, "Relay route unavailable");
    return json({ allowed: true });
  }
  if (!await activeRoute(db, pending.host_id, id)) throw new HttpError(403, "Relay route unavailable");
  const ticket = randomToken();
  await db.prepare("INSERT INTO relay_tickets VALUES (?, ?, ?, ?)")
    .bind(await digest(ticket), id, pending.host_id, Date.now() + 30_000).run();
  return json({ ticket });
}

export async function redeemTicket(db: D1Database, request: Request) {
  const offered = request.headers.get("Sec-WebSocket-Protocol")?.split(",").map((value) => value.trim());
  const ticket = offered?.[1]?.startsWith("ticket.") ? offered[1].slice(7) : null;
  if (offered?.length !== 2 || offered[0] !== protocol || !isToken(ticket)) {
    throw new HttpError(401, "Relay ticket required");
  }
  const record = await db.prepare(`
    DELETE FROM relay_tickets WHERE digest = ? AND expires_at > ? RETURNING device_id, host_id
  `).bind(await digest(ticket), Date.now()).first<Ticket>();
  if (!record) throw new HttpError(403, "Relay ticket unavailable");
  return record;
}

export async function revokeDevice(db: D1Database, current: Session, id: string) {
  const [update, routes] = await db.batch<{ id: string }>([
    db.prepare(`
      UPDATE devices SET revoked_at = COALESCE(revoked_at, ?) WHERE account_id = ? AND id = ? RETURNING id
    `).bind(Date.now(), current.account_id, id),
    db.prepare(`
      SELECT id FROM devices WHERE account_id = ? AND role = 'host' AND (id = ? OR
      EXISTS (SELECT 1 FROM routes WHERE host_id = devices.id AND client_id = ?))
    `).bind(current.account_id, id, id),
  ]);
  if (!update!.results.length) throw new HttpError(404, "Device unavailable");
  return routes!.results.map((row) => row.id);
}

export async function beginAccountDeletion(db: D1Database, current: Session) {
  const [, , hosts] = await db.batch<{ id: string }>([
    db.prepare("UPDATE accounts SET deleting = 1 WHERE id = ?").bind(current.account_id),
    db.prepare("UPDATE devices SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL")
      .bind(Date.now(), current.account_id),
    db.prepare("SELECT id FROM devices WHERE account_id = ? AND role = 'host'").bind(current.account_id),
  ]);
  return hosts!.results.map((row) => row.id);
}

export async function finishAccountDeletion(db: D1Database, current: Session) {
  await db.prepare("DELETE FROM accounts WHERE id = ? AND deleting = 1").bind(current.account_id).run();
}

export async function canForward(db: D1Database, deviceId: string) {
  return Boolean(await db.prepare(`
    SELECT a.id FROM devices d JOIN accounts a ON a.id = d.account_id
    WHERE d.id = ? AND a.deleting = 0
  `).bind(deviceId).first());
}

export async function createEnrollment(db: D1Database, current: Session, request: Request) {
  const { role } = await body(request);
  if (role !== "host" && role !== "client") throw new HttpError(400, "Choose a device role");
  const code = randomToken();
  const now = Date.now();
  const [, created] = await db.batch<{ digest: string }>([
    db.prepare("DELETE FROM device_enrollments WHERE expires_at <= ?").bind(now),
    db.prepare(`
      INSERT INTO device_enrollments (digest, account_id, role, expires_at)
      SELECT ?, id, ?, ? FROM accounts WHERE id = ? AND deleting = 0
      ON CONFLICT(account_id, role) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at
      RETURNING digest
    `).bind(await digest(code), role, now + 5 * 60_000, current.account_id),
  ]);
  if (!created!.results.length) throw new HttpError(409, "Account unavailable");
  return json({ code });
}

export async function enrollDevice(db: D1Database, request: Request) {
  const { code, role, name, publicKey } = await body(request);
  if (!isToken(code) || (role !== "host" && role !== "client") ||
      typeof name !== "string" || !name.trim() || name.trim().length > 60 || /[\x00-\x1f\x7f]/.test(name) ||
      typeof publicKey !== "string" || !/^[A-Za-z0-9_-]{87}$/.test(publicKey) ||
      !await importKey(publicKey).catch(() => null)) {
    throw new HttpError(400, "Invalid device enrollment");
  }
  const id = crypto.randomUUID();
  const hash = await digest(code);
  const [insert] = await db.batch<{ id: string }>([
    db.prepare(`
      INSERT INTO devices (id, account_id, name, role, public_key, created_at)
      SELECT ?, e.account_id, ?, e.role, ?, ? FROM device_enrollments e JOIN accounts a ON a.id = e.account_id
      WHERE e.digest = ? AND e.role = ? AND e.expires_at > ? AND a.deleting = 0
      AND (SELECT count(*) FROM devices WHERE account_id = e.account_id) < 200
      ON CONFLICT(account_id, role, public_key) DO NOTHING
      RETURNING id
    `).bind(id, name.trim(), publicKey, Date.now(), hash, role, Date.now()),
    db.prepare("DELETE FROM device_enrollments WHERE digest = ? AND EXISTS (SELECT 1 FROM devices WHERE id = ?)")
      .bind(hash, id),
  ]);
  if (!insert!.results.length) throw new HttpError(403, "Enrollment unavailable");
  return json({ id }, 201);
}
