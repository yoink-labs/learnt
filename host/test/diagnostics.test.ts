import { once } from "node:events";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHostApi } from "@learnt/protocol";
import { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cid, rawRequest, startHost, tempDir, WsClient } from "./harness.ts";

const credential = "synthetic-credential-canary";
const learnerText = "synthetic-learner-content-canary";
const forgedId = "synthetic-client-request-id-canary";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const logged = vi.fn();

beforeEach(() => {
  logged.mockClear();
  for (const method of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => logged(...args));
  }
});

afterEach(() => {
  // Inspect arguments (including thrown errors), so a console formatter cannot hide a leak.
  const output = logged.mock.calls.flat().map((arg) =>
    arg instanceof Error ? arg.stack : JSON.stringify(arg)).join("\n");
  for (const canary of [credential, learnerText, forgedId]) expect(output).not.toContain(canary);
  vi.restoreAllMocks();
});

describe("local request diagnostics", () => {
  it("reports separate readiness checks to an authenticated local client", async () => {
    const host = await startHost(tempDir(), { adapter: "demo", signedIn: false });
    const path = "/api/v1/diagnostics";
    expect((await host.get(path)).status).toBe(401);
    const device = host.host.devices.create("Test phone");
    expect((await host.get(path, { authorization: `Bearer ${device.token}` })).status).toBe(403);
    expect(host.fake.calls).toEqual([]);

    await host.signIn();
    expect((await host.post(path, {})).status).toBe(405);
    const response = await host.get(path);
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toEqual({
      host: { reachable: true }, database: { readable: true }, provider: { ready: true, demo: true },
    });
    expect(host.fake.calls.map(([method]) => method)).toEqual(["readiness"]);
  });

  it.each(["missing", "corrupt"])("leaves liveness and tutor readiness intact with a %s library file", async (fault) => {
    const host = await startHost(tempDir());
    const launch = host.host.auth.issueBootstrap("native");
    const exchange = await host.request("POST", "/api/v1/auth/native", { headers: { authorization: `Bearer ${launch}` } });
    expect(exchange.status).toBe(200);
    const headers = { authorization: `Bearer ${exchange.json().token}` };
    const api = createHostApi({ baseUrl: host.origin, headers: () => headers });
    const before = await host.get("/api/v1/health", headers);
    const library = host.host.db.path;
    const saved = `${library}.saved`;
    const invalid = `not SQLite ${credential} ${learnerText}`;
    // SQLite can read a valid library from its WAL even if the main file is damaged.
    host.host.db.conn.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    renameSync(library, saved);
    try {
      if (fault === "corrupt") writeFileSync(library, invalid);
      await expect(api.diagnostics()).resolves.toEqual({
        host: { reachable: true }, database: { readable: false },
        provider: { ready: true, demo: true },
      });
      const liveness = await host.get("/api/v1/health", headers);
      expect(liveness.status).toBe(200);
      expect(liveness.json()).toEqual(before.json());
      if (fault === "corrupt") expect(readFileSync(library, "utf8")).toBe(invalid);
      else expect(existsSync(library)).toBe(false);
      expect(host.fake.calls.map(([method]) => method)).toEqual(["readiness"]);
      expect(logged.mock.calls).toEqual([["[learnt] failure", {
        requestId: expect.stringMatching(uuid), transport: "http", category: "database_unreadable",
      }]]);
    } finally {
      renameSync(saved, library);
    }
  });

  it("reports an unavailable provider with a readable library and redacts its details", async () => {
    const host = await startHost(tempDir(), { adapter: "daex" });
    const detail = `${credential} ${learnerText}`;
    const readiness = vi.spyOn(host.adapter, "readiness")
      .mockResolvedValueOnce({ ready: false, adapter: "daex", provider: detail, detail })
      .mockRejectedValueOnce(new Error(detail));

    for (let check = 0; check < 2; check++) {
      const response = await host.get("/api/v1/diagnostics");
      expect(response.status).toBe(200);
      expect(response.json()).toEqual({
        host: { reachable: true }, database: { readable: true }, provider: { ready: false, demo: false },
      });
      expect(logged).toHaveBeenNthCalledWith(check + 1, "[learnt] failure", {
        requestId: response.headers["x-request-id"], transport: "http", category: "provider_unavailable",
      });
    }
    expect(readiness).toHaveBeenCalledTimes(2);
    expect(host.fake.calls).toEqual([]);
  });

  it("correlates ordinary HTTP rejections and unexpected failures with response IDs", async () => {
    const host = await startHost(tempDir());
    const headers = { "x-request-id": forgedId };
    const invalid = await host.request("POST", "/api/v1/lessons", {
      headers: { ...headers, origin: host.origin },
      body: { commandId: cid(), title: { text: learnerText } },
    });
    const denied = await host.get("/api/v1/health", { ...headers, authorization: "Bearer " + credential });
    const bootstrap = await host.get("/auth/bootstrap?token=" + credential);
    const missing = await host.get(`/api/v1/lessons/${learnerText}/snapshot`);
    vi.spyOn(host.host.store, "snapshot").mockImplementationOnce(() => {
      throw new Error(`${credential} ${learnerText}`);
    });
    const failed = await host.get(`/api/v1/lessons/${learnerText}/snapshot?key=${credential}`);
    const healthy = await host.get("/api/v1/health");

    expect(invalid.json().error.code).toBe("bad_request");
    expect(denied.json().error.code).toBe("unauthorized");
    expect(bootstrap.text).toContain("This sign-in link has expired");
    expect(missing.json().error.code).toBe("not_found");
    expect(failed.json()).toEqual({ error: { code: "internal", message: "Internal error" } });
    expect(healthy.status).toBe(200);
    const cases = [
      [invalid, 400, "invalid_request"], [denied, 401, "authentication"],
      [bootstrap, 401, "authentication"], [missing, 404, "not_found"], [failed, 500, "internal"],
    ] as const;
    const ids = [...cases.map(([res]) => res.headers["x-request-id"]), healthy.headers["x-request-id"]];
    ids.forEach((id) => expect(id).toMatch(uuid));
    expect(new Set(ids).size).toBe(ids.length);
    expect(logged.mock.calls).toEqual(cases.map(([res, status, category]) => {
      expect(res.status).toBe(status);
      return ["[learnt] failure", { requestId: res.headers["x-request-id"], transport: "http", status, category }];
    }));
  });

  it("correlates provider readiness and asynchronous tutor failures", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const failure = new Error(`${credential} ${learnerText}`);
    vi.spyOn(host.fake, "readiness").mockRejectedValueOnce(failure);
    const tutor = await host.get("/api/v1/tutor");
    expect(tutor.status).toBe(200);
    expect(tutor.json().readiness).toMatchObject({ ready: false, detail: failure.message });
    vi.spyOn(host.fake, "openThread").mockRejectedValueOnce(failure);
    const accepted = await host.send(lesson, learnerText);
    expect(accepted.status).toBe(200);
    expect((await host.waitSettled(lesson)).turns[0]?.status).toBe("failed");
    expect(logged.mock.calls).toEqual([
      ["[learnt] failure", { requestId: tutor.headers["x-request-id"], transport: "http", category: "provider_unavailable" }],
      ["[learnt] failure", { requestId: accepted.headers["x-request-id"], transport: "http", category: "tutor_turn" }],
    ]);
  });

  it("uses one server-generated ID across a socket's event failures and preserves frames", async () => {
    const host = await startHost(tempDir());
    const ws = new WebSocket(`ws://127.0.0.1:${host.port}/api/v1/events?token=${credential}`, {
      headers: { origin: host.origin, cookie: `learnt_session=${host.cookie}`, "x-request-id": forgedId },
    });
    const client = new WsClient(ws);
    const opened = once(ws, "open");
    const [upgrade] = await once(ws, "upgrade");
    await opened;
    const requestId = upgrade.headers["x-request-id"];
    expect(requestId).toMatch(uuid);
    ws.send(`{"text":"${learnerText}"`);
    expect(await client.next()).toEqual({ kind: "error", code: "bad_frame", message: "Unrecognized frame" });
    expect(await client.subscribe(learnerText, 0)).toEqual([
      { kind: "error", code: "not_found", message: `Unknown lesson ${learnerText}` },
    ]);
    vi.spyOn(host.host.store, "latestSequence").mockImplementationOnce(() => {
      throw new Error(`${credential} ${learnerText}`);
    });
    expect(await client.subscribe(learnerText, 0)).toEqual([
      { kind: "error", code: "internal", message: "Internal error" },
    ]);
    await client.close();
    expect(logged.mock.calls).toEqual(["invalid_frame", "not_found", "internal"].map((category) =>
      ["[learnt] failure", { requestId, transport: "events", category }]));
  });

  it("keeps overlapping HTTP, socket, adapter output and cancellation failures associated", async () => {
    const host = await startHost(tempDir());
    host.fake.auto = false;
    const [first, second] = await Promise.all([host.createLesson(), host.createLesson()]);
    const [sent, other] = await Promise.all([host.send(first, learnerText), host.send(second, learnerText)]);
    const firstTurn = sent.json().result.turnId;
    const secondTurn = other.json().result.turnId;
    const sink = host.fake.sinks.get(firstTurn)!;
    host.host.bus.subscribe(first, frame => {
      if (frame.kind === "delta") throw new Error(learnerText);
    });
    vi.spyOn(host.fake, "cancel").mockImplementationOnce(() => {
      // A shared provider can dispatch output for the first turn while cancelling the second.
      sink.delta(0, learnerText);
      throw new Error(credential);
    });
    const ws = new WebSocket(`ws://127.0.0.1:${host.port}/api/v1/events`, {
      headers: { origin: host.origin, cookie: `learnt_session=${host.cookie}`, "x-request-id": forgedId },
    });
    const client = new WsClient(ws);
    const opened = once(ws, "open");
    const [upgrade] = await once(ws, "upgrade");
    await opened;
    const [cancel, missing, frames] = await Promise.all([
      host.post(`/api/v1/lessons/${second}/commands`, { commandId: cid(), kind: "turn.cancel", turnId: secondTurn }),
      host.get(`/api/v1/lessons/${learnerText}/snapshot`),
      client.subscribe(learnerText, 0),
    ]);
    await client.close();
    sink.completed("done", "fake");
    expect((await host.waitSettled(first)).turns[0]?.status).toBe("completed");
    expect((await host.snapshot(second)).turns[0]?.status).toBe("interrupted");
    expect(cancel.status).toBe(200);
    expect(missing.status).toBe(404);
    expect(frames[0]).toMatchObject({ kind: "error", code: "not_found" });
    expect(logged.mock.calls).toHaveLength(4);
    for (const record of [
      { requestId: sent.headers["x-request-id"], transport: "http", category: "tutor_output" },
      { requestId: cancel.headers["x-request-id"], transport: "http", category: "tutor_cleanup" },
      { requestId: missing.headers["x-request-id"], transport: "http", category: "not_found", status: 404 },
      { requestId: upgrade.headers["x-request-id"], transport: "events", category: "not_found" },
    ]) expect(logged.mock.calls).toContainEqual(["[learnt] failure", record]);
  });

  it("correlates a version negotiation rejection and preserves the supported versions", async () => {
    const host = await startHost(tempDir());
    const reply = await rawRequest(host.port, "GET", "/api/v1/events", {
      host: `127.0.0.1:${host.port}`, origin: host.origin, connection: "Upgrade", upgrade: "websocket",
      "sec-websocket-key": "AAAAAAAAAAAAAAAAAAAAAA==", "sec-websocket-version": "7", "x-request-id": forgedId,
    });
    expect(reply.status).toBe(400);
    expect(reply.headers["sec-websocket-version"]).toBe("13, 8");
    expect(reply.text).toBe("Missing or invalid Sec-WebSocket-Version header");
    expect(reply.headers["x-request-id"]).toMatch(uuid);
    expect(logged.mock.calls).toEqual([["[learnt] failure", {
      requestId: reply.headers["x-request-id"], transport: "events", category: "invalid_request", status: 400,
    }]]);
  });

  it("preserves the two event access rejection paths", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    const url = `ws://127.0.0.1:${host.port}/api/v1/events?token=${credential}`;
    const headers = { authorization: `Bearer ${credential}`, "x-request-id": forgedId };
    const forbidden = new WebSocket(url, { headers: { ...headers, origin: `http://${learnerText}.invalid` } });
    forbidden.on("error", () => {});
    const [, rejection] = await once(forbidden, "unexpected-response");
    forbidden.terminate();
    expect(rejection.statusCode).toBe(403);
    expect(rejection.headers["x-request-id"]).toMatch(uuid);

    const denied = new WebSocket(url, { headers: { ...headers, origin: host.origin } });
    const closed = once(denied, "close");
    const [upgrade] = await once(denied, "upgrade");
    const [code, reason] = await closed;
    expect(code).toBe(4401);
    expect(String(reason)).toBe("unauthorized");
    expect(upgrade.headers["x-request-id"]).toMatch(uuid);
    expect(upgrade.headers["x-request-id"]).not.toBe(rejection.headers["x-request-id"]);
    expect(logged.mock.calls).toEqual([
      ["[learnt] failure", { requestId: rejection.headers["x-request-id"], transport: "events", status: 403, category: "authorization" }],
      ["[learnt] failure", { requestId: upgrade.headers["x-request-id"], transport: "events", category: "authentication" }],
    ]);
  });
});
