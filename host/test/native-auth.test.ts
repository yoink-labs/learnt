/**
 * Native Mac client authentication: a single-use launch token from the launcher is exchanged for an
 * in-memory bearer session. Browser Host/Origin and cookie rules must still hold alongside it.
 */
import { describe, expect, it } from "vitest";
import type { ServerFrame } from "@learnt/protocol";
import { AuthManager } from "../src/auth.ts";
import { cid, rawRequest, startHost, tempDir, WsRejected, type Running, type WsClient } from "./harness.ts";

const EXCHANGE = "/api/v1/auth/native";

/** Exchange a launch token the way the Mac app does: Authorization header, no Origin, no cookie. */
async function exchange(host: Running, launch: string, extra: Record<string, string> = {}) {
  return rawRequest(host.port, "POST", EXCHANGE, { host: `127.0.0.1:${host.port}`, authorization: `Bearer ${launch}`, ...extra });
}

async function nativeSession(host: Running): Promise<string> {
  const r = await exchange(host, host.host.auth.issueBootstrap("native"));
  expect(r.status, r.text).toBe(200);
  return r.json().token;
}

/** A request as the native client sends it: bearer token, loopback Host, no Origin, no cookie. */
function native(host: Running, token: string, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  const headers: Record<string, string> = { host: `127.0.0.1:${host.port}`, authorization: `Bearer ${token}`, ...extra };
  if (body !== undefined) headers["content-type"] = "application/json";
  return rawRequest(host.port, method, path, headers, body === undefined ? undefined : JSON.stringify(body));
}

async function until(ws: WsClient, pred: (f: ServerFrame) => boolean): Promise<ServerFrame[]> {
  const seen: ServerFrame[] = [];
  for (;;) {
    const f = await ws.next();
    seen.push(f);
    if (pred(f)) return seen;
  }
}

describe("native client auth", () => {
  it("exchanges a launch token once for a bearer session that reads and writes without Origin", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    const launch = host.host.auth.issueBootstrap("native");
    const r = await exchange(host, launch);
    expect(r.status).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.headers["set-cookie"]).toBeUndefined();
    const { token, expiresIn } = r.json();
    expect(token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(expiresIn).toBeGreaterThan(0);

    // Single use.
    expect((await exchange(host, launch)).status).toBe(401);

    expect((await native(host, token, "GET", "/api/v1/session")).json().authenticated).toBe(true);
    const created = await native(host, token, "POST", "/api/v1/lessons", { commandId: cid(), title: "From the Mac" });
    expect(created.status, created.text).toBe(201);
    const lessonId = created.json().lessonId;
    const commandId = cid();
    const sent = await native(host, token, "POST", `/api/v1/lessons/${lessonId}/commands`, { commandId, kind: "message.send", text: "hi" });
    expect(sent.status, sent.text).toBe(200);
    // Retry with the same command ID returns the original receipt; one learner message.
    const again = await native(host, token, "POST", `/api/v1/lessons/${lessonId}/commands`, { commandId, kind: "message.send", text: "hi" });
    expect(again.json()).toEqual(sent.json());
    await host.signIn();
    const snap = await host.waitSettled(lessonId);
    expect(snap.messages.filter((m) => m.author === "learner")).toHaveLength(1);
  });

  it("keeps browser and native credentials apart", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    // A browser sign-in token can't be exchanged for a bearer session…
    const browser = host.host.auth.issueBootstrap();
    expect((await exchange(host, browser)).status).toBe(401);
    // …and presenting it there burned it.
    expect((await host.get(`/auth/bootstrap?token=${browser}`)).status).toBe(401);
    // A native launch token can't become a cookie.
    const launch = host.host.auth.issueBootstrap("native");
    expect((await host.get(`/auth/bootstrap?token=${launch}`)).status).toBe(401);
    expect((await exchange(host, launch)).status).toBe(401);
    // A bearer session is not a cookie session.
    const token = await nativeSession(host);
    host.cookie = token;
    expect((await host.get("/api/v1/session")).status).toBe(401);
  });

  it("refuses the exchange from a web page, an expired token or a bad header", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    const launch = host.host.auth.issueBootstrap("native");
    expect((await exchange(host, launch, { origin: host.origin })).status).toBe(403);
    expect((await exchange(host, "not-a-real-token-but-long-enough")).status).toBe(401);
    // No Authorization and no Origin: the Host/Origin guard refuses it before auth.
    expect((await rawRequest(host.port, "POST", EXCHANGE, { host: `127.0.0.1:${host.port}` })).status).toBe(403);
    expect((await rawRequest(host.port, "GET", EXCHANGE, { host: `127.0.0.1:${host.port}`, authorization: `Bearer ${launch}` })).status).toBe(405);
    const dup = await rawRequest(host.port, "POST", EXCHANGE, [
      "host", `127.0.0.1:${host.port}`, "authorization", `Bearer ${launch}`, "authorization", `Bearer ${launch}`,
    ]);
    expect(dup.status).toBe(401);

    const expired = await startHost(tempDir(), { signedIn: false, bootstrapTtl: -1 });
    expect((await exchange(expired, expired.host.auth.issueBootstrap("native"))).status).toBe(401);
  });

  it("still enforces Host and Origin for bearer requests", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    const token = await nativeSession(host);
    expect((await native(host, token, "GET", "/api/v1/lessons", undefined, { host: "evil.example" })).status).toBe(403);
    const crossSite = await native(host, token, "POST", "/api/v1/lessons", { commandId: cid(), title: "x" }, { origin: "http://evil.example" });
    expect(crossSite.status).toBe(403);
    await expect(host.connect({ authorization: `Bearer ${token}`, origin: "http://evil.example" })).rejects.toThrow(WsRejected);
  });

  it("authenticates by the bearer alone when one is sent, and keeps cookie writes Origin-bound", async () => {
    const host = await startHost(tempDir());
    // A valid cookie does not rescue a bad bearer.
    const bad = await host.request("GET", "/api/v1/lessons", { headers: { authorization: "Bearer xxxxxxxxxxxxxxxxxxxxxxxx" } });
    expect(bad.status).toBe(401);
    const malformed = await host.request("GET", "/api/v1/lessons", { headers: { authorization: "Basic abc" } });
    expect(malformed.status).toBe(401);
    // A cookie write without Origin is still refused (browser CSRF rule unchanged).
    const r = await host.request("POST", "/api/v1/lessons", { body: { commandId: cid(), title: "x" } });
    expect(r.status).toBe(403);
    await expect(host.connect({})).rejects.toThrow(WsRejected);
  });

  it("subscribes to events with a bearer token and sees turns sent from the browser", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const token = await nativeSession(host);

    // Native socket: bearer, no Origin and no cookie.
    const cookie = host.cookie;
    host.cookie = null;
    const mac = await host.connect({ authorization: `Bearer ${token}` });
    host.cookie = cookie;
    const browser = await host.connect();
    expect((await mac.subscribe(lesson, 1)).at(-1)?.kind).toBe("subscribed");
    expect((await browser.subscribe(lesson, 1)).at(-1)?.kind).toBe("subscribed");

    // From the browser → both see one committed turn.
    await host.send(lesson, "from the browser");
    const completed = (f: ServerFrame) => f.kind === "event" && f.event.type === "turn.completed";
    const macFrames = await until(mac, completed);
    const browserFrames = await until(browser, completed);
    const committed = (frames: ServerFrame[]) =>
      frames.flatMap((f) => (f.kind === "event" ? [`${f.event.sequence}:${f.event.type}`] : []));
    expect(committed(macFrames)).toEqual(committed(browserFrames));

    // From the Mac → the browser sees it.
    const sent = await native(host, token, "POST", `/api/v1/lessons/${lesson}/commands`, { commandId: cid(), kind: "message.send", text: "from the Mac" });
    expect(sent.status).toBe(200);
    const fromMac = await until(browser, completed);
    expect(fromMac.some((f) => f.kind === "event" && f.event.type === "message.committed" && f.event.result.message.text === "from the Mac")).toBe(true);
    await until(mac, completed);

    // Closing the browser leaves the Mac usable.
    await browser.close();
    expect((await native(host, token, "POST", `/api/v1/lessons/${lesson}/commands`, { commandId: cid(), kind: "message.send", text: "still here" })).status).toBe(200);
    await until(mac, completed);
    const reopened = await host.connect();
    await reopened.subscribe(lesson, (await host.waitSettled(lesson)).latestSequence);
    await mac.close();
    await host.send(lesson, "after closing the Mac");
    expect((await until(reopened, completed)).some((f) => f.kind === "event" && f.event.type === "message.committed" && f.event.result.message.text === "after closing the Mac")).toBe(true);
    await reopened.close();
  });

  it("closes a socket with an invalid bearer as signed out", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    const ws = await host.connect({ authorization: "Bearer xxxxxxxxxxxxxxxxxxxxxxxx" });
    expect(await ws.closed).toBe(4401);
  });

  it("signs the app out when the host restarts or the session idles out", async () => {
    const dir = tempDir();
    let host = await startHost(dir, { signedIn: false });
    const token = await nativeSession(host);
    await host.stop();
    host = await startHost(dir, { signedIn: false });
    expect((await native(host, token, "GET", "/api/v1/session")).status).toBe(401);

    const auth = new AuthManager(host.host.db, 120, 3600, -1);
    const session = auth.redeemNativeLaunch(auth.issueBootstrap("native"));
    expect(session).not.toBeNull();
    expect(auth.validNativeSession(session!.token)).toBe(false);
  });
});
