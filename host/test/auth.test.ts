import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cid, rawRequest, startHost, tempDir, WsRejected } from "./harness.ts";

describe("auth, Host/Origin and static serving", () => {
  it("API requires a session", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    const cases: Array<[string, string, unknown]> = [
      ["GET", "/api/v1/health", undefined],
      ["GET", "/api/v1/session", undefined],
      ["GET", "/api/v1/tutor", undefined],
      ["GET", "/api/v1/lessons", undefined],
      ["POST", "/api/v1/lessons", { commandId: cid(), title: "x" }],
      ["GET", "/api/v1/lessons/lsn_1/snapshot", undefined],
      ["GET", "/api/v1/lessons/lsn_1/notebook/pages/page/revisions/1", undefined],
      ["GET", "/api/v1/lessons/lsn_1/notebook/position?client=reader", undefined],
      ["PUT", "/api/v1/lessons/lsn_1/notebook/position?client=reader", { pageId: "page", scrollTop: 0 }],
      ["POST", "/api/v1/lessons/lsn_1/commands", { commandId: cid(), kind: "message.send", text: "hi" }],
    ];
    for (const [method, path, body] of cases) {
      const headers = method === "GET" ? undefined : { origin: host.origin };
      const r = await host.request(method, path, { body, headers });
      expect(r.status, `${method} ${path}`).toBe(401);
      expect(r.json().error.code).toBe("unauthorized");
    }
  });

  it("rejects an expired session on HTTP and WebSocket", async () => {
    const host = await startHost(tempDir(), { signedIn: false, sessionTtl: -1 });
    await host.signIn();
    expect((await host.get("/api/v1/session")).status).toBe(401);
    const ws = await host.connect();
    expect(await ws.closed).toBe(4401);
  });

  it("rejects duplicate Host or Origin headers", async () => {
    const host = await startHost(tempDir());
    const h = `127.0.0.1:${host.port}`;
    const cookie = `learnt_session=${host.cookie}`;
    const dupHost = await rawRequest(host.port, "GET", "/api/v1/health", ["host", "evil.example", "host", h]);
    expect(dupHost.status).toBe(403);
    const dupOrigin = await rawRequest(host.port, "GET", "/api/v1/lessons", [
      "host", h, "cookie", cookie, "origin", "http://evil.example", "origin", host.origin,
    ]);
    expect(dupOrigin.status).toBe(403);
    const ok = await rawRequest(host.port, "GET", "/api/v1/lessons", ["host", h, "cookie", cookie, "origin", host.origin]);
    expect(ok.status).toBe(200);
  });

  it("static serving blocks traversal and returns JSON 404 for unknown API paths", async () => {
    const root = tempDir();
    const dist = join(root, "dist");
    mkdirSync(dist);
    writeFileSync(join(dist, "index.html"), "<html>index</html>");
    writeFileSync(join(dist, "app.js"), "console.log(1)");
    writeFileSync(join(root, "secret.txt"), "do-not-serve");
    const host = await startHost(join(root, "library"), { webDist: dist });
    expect((await host.get("/app.js")).text).toBe("console.log(1)");
    expect((await host.get("/lessons/abc")).text).toBe("<html>index</html>"); // SPA fallback
    // Traversal falls back to index.html, never serves outside dist.
    for (const path of ["/../secret.txt", "/%2e%2e/secret.txt", "/..%2fsecret.txt", "/%2e%2e%2f%2e%2e%2fdist/../secret.txt"]) {
      const r = await host.get(path);
      expect(r.text, path).not.toContain("do-not-serve");
    }
    // Unknown /api/* returns JSON 404, not index.html.
    const missing = await host.get("/api/v1/does-not-exist");
    expect(missing.status).toBe(404);
    expect(missing.json().error.code).toBe("not_found");
  });

  it("bootstrap sets an HTTP-only cookie and is single use", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    const token = host.host.auth.issueBootstrap();
    const r = await host.get(`/auth/bootstrap?token=${token}`);
    expect(r.status).toBe(303);
    expect(r.headers.location).toBe("/");
    const cookie = String(r.headers["set-cookie"]).toLowerCase();
    expect(cookie).toContain("learnt_session=");
    expect(cookie).toContain("httponly");
    expect(cookie).toContain("samesite=strict");
    host.cookie = /learnt_session=([^;]+)/.exec(String(r.headers["set-cookie"]))![1]!;
    expect((await host.get("/api/v1/session")).json().authenticated).toBe(true);

    host.cookie = null;
    expect((await host.get(`/auth/bootstrap?token=${token}`)).status).toBe(401);
    expect((await host.get("/api/v1/session")).status).toBe(401);
  });

  it("rejects expired or bogus bootstrap tokens", async () => {
    const host = await startHost(tempDir(), { signedIn: false, bootstrapTtl: -1 });
    const token = host.host.auth.issueBootstrap();
    expect((await host.get(`/auth/bootstrap?token=${token}`)).status).toBe(401);
    expect((await host.get("/auth/bootstrap?token=nope")).status).toBe(401);
    expect((await host.get("/auth/bootstrap")).status).toBe(401);
  });

  it("the session reopens after a host restart", async () => {
    const dir = tempDir();
    const first = await startHost(dir);
    expect((await first.get("/api/v1/lessons")).status).toBe(200);
    await first.stop();
    const second = await startHost(dir, { cookie: first.cookie });
    expect((await second.get("/api/v1/lessons")).status).toBe(200);
  });

  it.each(["evil.example:8765", "127.0.0.1:9999", "attacker.localhost"])("rejects bad Host %s", async (bad) => {
    const host = await startHost(tempDir());
    const r = await host.get("/api/v1/lessons", { host: bad });
    expect(r.status).toBe(403);
    expect(r.json().error.message).toBe("Host not allowed");
  });

  it("allows the localhost alias", async () => {
    const host = await startHost(tempDir());
    expect((await host.get("/api/v1/health", { host: `localhost:${host.port}` })).status).toBe(200);
  });

  it("rejects bad or missing Origin on writes", async () => {
    const host = await startHost(tempDir());
    const body = { commandId: cid(), title: "x" };
    const evil = await host.request("POST", "/api/v1/lessons", { body, headers: { origin: "http://evil.example" } });
    expect(evil.status).toBe(403);
    const missing = await host.request("POST", "/api/v1/lessons", { body });
    expect(missing.status).toBe(403);
    expect((await host.get("/api/v1/lessons", { origin: "http://evil.example" })).status).toBe(403);
    expect((await host.post("/api/v1/lessons", body)).status).toBe(201);
  });

  it("accepts the dev origin only when configured", async () => {
    const dev = { host: "127.0.0.1:5173", origin: "http://127.0.0.1:5173" };
    const plain = await startHost(tempDir());
    expect((await plain.get("/api/v1/lessons", dev)).status).toBe(403);
    const withDev = await startHost(tempDir(), { extraHosts: ["127.0.0.1:5173"] });
    expect((await withDev.get("/api/v1/lessons", dev)).status).toBe(200);
  });

  it("WebSocket checks Origin, Host and session", async () => {
    const host = await startHost(tempDir());
    await expect(host.connect({ origin: "http://evil.example" })).rejects.toEqual(new WsRejected(403));
    await expect(host.connect({})).rejects.toEqual(new WsRejected(403)); // no Origin
    await expect(host.connect({ origin: host.origin, host: "evil.example" })).rejects.toEqual(new WsRejected(403));
    const ws = await host.connect();
    ws.send({ kind: "subscribe", lessonId: "missing", afterSequence: 0 });
    expect(await ws.next()).toMatchObject({ kind: "error", code: "not_found" });
    ws.send({ kind: "nope" });
    expect(await ws.next()).toMatchObject({ kind: "error", code: "bad_frame" });
    await ws.close();

    const signedOut = await startHost(tempDir(), { signedIn: false });
    expect(await (await signedOut.connect()).closed).toBe(4401);
    await signedOut.signIn();
    const ok = await signedOut.connect();
    await ok.close();
  });
});
