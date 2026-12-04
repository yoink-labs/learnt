import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { base64url, body, cookie, digest, encode, fromBase64url, HttpError, isToken, json, randomToken, setCookie } from "./http";

const sessionCookie = "__Host-learnt-session";
const challengeCookie = "__Host-learnt-passkey";
const challengeSeconds = 300;
const sessionSeconds = 12 * 60 * 60;
type Kind = "register" | "login";
export type Session = { account_id: string; digest: string; deleting: 0 | 1 };

export async function session(db: D1Database, request: Request) {
  const token = cookie(request, sessionCookie);
  if (!isToken(token)) return null;
  return db.prepare(`
    SELECT s.account_id, s.digest, a.deleting FROM sessions s JOIN accounts a ON a.id = s.account_id
    WHERE s.digest = ? AND s.expires_at > ?
  `).bind(await digest(token), Date.now()).first<Session>();
}

export async function logout(db: D1Database, request: Request) {
  const current = await session(db, request);
  if (current) await db.prepare("DELETE FROM sessions WHERE digest = ?").bind(current.digest).run();
  return clearSession();
}

export function clearSession() {
  const headers = new Headers();
  setCookie(headers, sessionCookie, "", 0);
  return json({ signedIn: false }, 200, headers);
}

export async function passkey(db: D1Database, request: Request, origin: URL, kind: Kind, step: string) {
  if (step === "options") return options(db, request, origin, kind);
  if (step !== "verify") throw new HttpError(404, "Unknown passkey operation");

  const token = cookie(request, challengeCookie);
  if (!isToken(token)) throw new HttpError(400, "Start a new passkey request");
  const payload = (await body(request)).credential;
  if (!payload || typeof payload !== "object" || !("id" in payload) || typeof payload.id !== "string") {
    throw new HttpError(400, "Passkey response is required");
  }
  const pending = await db.prepare(
    "DELETE FROM passkey_challenges WHERE digest = ? AND kind = ? AND expires_at > ? RETURNING challenge, account_id",
  ).bind(await digest(token), kind, Date.now()).first<{ challenge: string; account_id: string | null }>();
  if (!pending) throw new HttpError(400, "Start a new passkey request");

  const verification = {
    expectedChallenge: pending.challenge,
    expectedOrigin: origin.origin,
    expectedRPID: origin.hostname,
    requireUserVerification: true,
  };
  const now = Date.now();
  const newToken = randomToken();
  const sessionDigest = await digest(newToken);
  let accountId: string;
  if (kind === "register" && pending.account_id) {
    const result = await verifyRegistrationResponse({
      ...verification, response: payload as RegistrationResponseJSON,
    }).catch(() => null);
    if (!result?.verified) throw new HttpError(401, "Passkey could not be verified");
    accountId = pending.account_id;
    const { credential } = result.registrationInfo;
    await db.batch([
      db.prepare("INSERT INTO accounts (id, created_at) VALUES (?, ?)").bind(accountId, now),
      db.prepare("INSERT INTO passkeys (id, account_id, public_key, counter) VALUES (?, ?, ?, ?)")
        .bind(credential.id, accountId, base64url(credential.publicKey), credential.counter),
      insertSession(db, sessionDigest, accountId, now),
    ]);
  } else {
    const key = await db.prepare("SELECT account_id, public_key, counter FROM passkeys WHERE id = ?")
      .bind(payload.id).first<{ account_id: string; public_key: string; counter: number }>();
    const assertion = payload as AuthenticationResponseJSON;
    if (!key || assertion.response?.userHandle !== base64url(encode(key.account_id))) {
      throw new HttpError(401, "Passkey could not be verified");
    }
    const result = await verifyAuthenticationResponse({
      ...verification, response: assertion,
      credential: { id: payload.id, publicKey: fromBase64url(key.public_key), counter: key.counter },
    }).catch(() => null);
    if (!result?.verified) throw new HttpError(401, "Passkey could not be verified");
    accountId = key.account_id;
    const counter = result.authenticationInfo.newCounter;
    const updated = await db.prepare("UPDATE passkeys SET counter = ? WHERE id = ? AND counter = ?")
      .bind(counter, payload.id, key.counter).run();
    if (updated.meta.changes !== 1) throw new HttpError(409, "Start a new passkey request");
    await insertSession(db, sessionDigest, accountId, now).run();
  }
  const headers = new Headers();
  setCookie(headers, challengeCookie, "", 0);
  setCookie(headers, sessionCookie, newToken, sessionSeconds);
  return json({ signedIn: true }, 200, headers);
}

function insertSession(db: D1Database, hash: string, accountId: string, now: number) {
  return db.prepare("INSERT INTO sessions (digest, account_id, expires_at) VALUES (?, ?, ?)")
    .bind(hash, accountId, now + sessionSeconds * 1000);
}

async function options(db: D1Database, request: Request, origin: URL, kind: Kind) {
  if (await session(db, request)) throw new HttpError(409, "Sign out before using another passkey");
  const accountId = kind === "register" ? crypto.randomUUID() : null;
  const options = accountId
    ? await generateRegistrationOptions({
      rpName: "learnt relay", rpID: origin.hostname, userID: new Uint8Array(encode(accountId)),
      userName: `learnt-${accountId.slice(0, 12)}`, userDisplayName: "learnt account",
      supportedAlgorithmIDs: [-7], attestationType: "none",
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    })
    : await generateAuthenticationOptions({ rpID: origin.hostname, userVerification: "required" });

  const token = randomToken();
  const now = Date.now();
  const previous = cookie(request, challengeCookie);
  await db.batch([
    db.prepare("DELETE FROM passkey_challenges WHERE expires_at <= ? OR digest = ?")
      .bind(now, isToken(previous) ? await digest(previous) : ""),
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db.prepare("INSERT INTO passkey_challenges VALUES (?, ?, ?, ?, ?)")
      .bind(await digest(token), kind, options.challenge, accountId, now + challengeSeconds * 1000),
  ]);
  const headers = new Headers();
  setCookie(headers, challengeCookie, token, challengeSeconds);
  return json(options, 200, headers);
}
