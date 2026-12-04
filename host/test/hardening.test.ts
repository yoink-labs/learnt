/** Regressions for review findings on the TypeScript port. */
import { mkdirSync, unlinkSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Database } from "../src/db.ts";
import { pyStrip } from "../src/protocol.ts";
import { payloadHash } from "../src/store.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, rawRequest, startHost, tempDir } from "./harness.ts";

describe("hardening", () => {
  it("protects a streaming lesson from a second host opening the same library", async () => {
    const dir = tempDir();
    const first = await startHost(dir, { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await first.createLesson();
    await first.send(lesson, "hello");
    await expect(startHost(dir)).rejects.toThrow(/lock library/);
    expect((await first.snapshot(lesson)).turns[0]?.status).toBe("streaming");
  });

  it("times out a silent send and releases the lesson for a retry", async () => {
    const fake = new FakeAdapter();
    const send = fake.send.bind(fake);
    fake.send = () => new Promise<void>(() => {});
    const host = await startHost(tempDir(), { tutor: fake, idleTimeoutMs: 150 });
    const lesson = await host.createLesson();
    await host.send(lesson, "hello");
    await host.waitSettled(lesson);
    expect(host.host.store.eventsAfter(lesson, 0).at(-1)).toMatchObject({
      type: "turn.failed", result: { error: { code: "tutor_timeout", recovery: "retry" } },
    });
    fake.send = send;
    await host.send(lesson, "retry");
    expect((await host.waitSettled(lesson)).turns.at(-1)?.status).toBe("completed");
  });

  it("malformed request targets and session cookies are rejected without taking the host down", async () => {
    const host = await startHost(tempDir());
    const h = `127.0.0.1:${host.port}`;
    expect((await rawRequest(host.port, "GET", "http://[bad/", { host: h })).status).toBe(400);
    expect((await host.get("/api/v1/lessons/%E0%A4%A/snapshot")).status).toBe(400);
    const bad = host.cookie;
    host.cookie = "%E0%A4%A";
    expect((await host.get("/api/v1/session")).status).toBe(401);
    expect(await (await host.connect()).closed).toBe(4401);
    host.cookie = bad;
    expect((await host.get("/api/v1/session")).status).toBe(200);
  });

  it("a stalled thread open fails the turn instead of blocking the lesson or shutdown", async () => {
    const fake = new FakeAdapter();
    fake.openThread = () => new Promise(() => {}); // never settles
    const host = await startHost(tempDir(), { tutor: fake, openTimeoutMs: 50 });
    const lesson = await host.createLesson();
    await host.send(lesson, "hello");
    const snap = await host.waitSettled(lesson);
    expect(snap.turns[0]!.status).toBe("failed");
    const last = host.host.store.eventsAfter(lesson, 0).at(-1)!;
    expect(last.type === "turn.failed" && last.result.error.code).toBe("tutor_timeout");
    await host.send(lesson, "again"); // opening again, then shut down mid-open
    const started = Date.now();
    await host.stop();
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("a turn cancelled while opening never replaces a later turn's thread", async () => {
    const fake = new FakeAdapter();
    const opens: Array<(id: string) => void> = [];
    fake.openThread = (params) => {
      fake.calls.push(["thread.open", params]);
      return new Promise((resolve) => opens.push((threadId) => resolve({ threadId, model: "fake" })));
    };
    const host = await startHost(tempDir(), { tutor: fake });
    const lesson = await host.createLesson();
    const commands = `/api/v1/lessons/${lesson}/commands`;
    const a = (await host.send(lesson, "A")).json().result.turnId;
    await host.post(commands, { commandId: cid(), kind: "turn.cancel", turnId: a });
    await host.send(lesson, "B");
    expect(opens).toHaveLength(2);
    opens[1]!("thread-B");
    await host.waitSettled(lesson);
    opens[0]!("thread-A"); // the cancelled turn's open resolves last
    await new Promise((r) => setImmediate(r));
    await host.send(lesson, "C");
    await host.waitSettled(lesson);
    const sends = fake.calls.filter(([m]) => m === "thread.send").map(([, p]) => p.threadId);
    expect(sends).toEqual(["thread-B", "thread-B"]);
  });

  it("a failed COMMIT rolls back so the connection stays usable", () => {
    const db = new Database(join(tempDir(), "x.sqlite3"));
    try {
      db.conn.exec(`CREATE TABLE p (id TEXT PRIMARY KEY);
        CREATE TABLE c (p TEXT REFERENCES p(id) DEFERRABLE INITIALLY DEFERRED);`);
      expect(() => db.write(() => db.run("INSERT INTO c VALUES ('missing')"))).toThrow(/FOREIGN KEY/);
      expect(db.conn.isTransaction).toBe(false);
      db.write(() => db.run("INSERT INTO p VALUES ('ok')"));
      expect(db.get("SELECT COUNT(*) AS n FROM p")?.n).toBe(1);
    } finally {
      db.close();
    }
  });

  it("titles strip and hash exactly as the Python host did", async () => {
    // Vectors from Python: str.strip() then sha256 of json.dumps(sort_keys=True, separators=(",", ":")).
    expect(pyStrip("\x85Spin　")).toBe("Spin");
    expect(pyStrip("﻿x")).toBe("﻿x");
    expect(payloadHash("lesson.create", { title: pyStrip("\x85Spin　") })).toBe(
      "fe1d5f679f7472d5b4a6d7e0a6ce0850fe9dea29220123b21ecaa19902bdb5e8",
    );
    expect(payloadHash("lesson.create", { title: "Café 😀" })).toBe(
      "18c209589afd4a3b96197c2a510dfc15eee22c7ba97677e3ec9ce35eaeb752cb",
    );
    const host = await startHost(tempDir());
    expect((await host.post("/api/v1/lessons", { commandId: cid(), title: "\x85　" })).status).toBe(400);
    const r = await host.post("/api/v1/lessons", { commandId: cid(), title: "\x85Spin　" });
    expect(r.json().result.lesson.title).toBe("Spin");
  });

  it("does not serve a symlinked index.html from outside the build folder", async () => {
    const root = tempDir();
    const dist = join(root, "dist");
    mkdirSync(dist);
    writeFileSync(join(root, "secret.html"), "do-not-serve");
    symlinkSync(join(root, "secret.html"), join(dist, "index.html"));
    const host = await startHost(join(root, "library"), { webDist: dist });
    const r = await host.get("/");
    expect(r.text).not.toContain("do-not-serve");
  });

  it("does not serve a symlinked asset pointing outside the build folder", async () => {
    const root = tempDir();
    const dist = join(root, "dist");
    mkdirSync(dist);
    writeFileSync(join(dist, "index.html"), "<html>index</html>");
    writeFileSync(join(root, "secret.txt"), "do-not-serve");
    symlinkSync(join(root, "secret.txt"), join(dist, "leak.txt"));
    const host = await startHost(join(root, "library"), { webDist: dist });
    const r = await host.get("/leak.txt");
    expect(r.text).toBe("<html>index</html>");
    expect(r.text).not.toContain("do-not-serve");
    unlinkSync(join(dist, "index.html"));
    symlinkSync(join(root, "secret.txt"), join(dist, "index.html"));
    expect((await host.get("/")).status).toBe(404);
  });

  it("HEAD on /auth/bootstrap does not consume the one-time bootstrap token", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    const token = host.host.auth.issueBootstrap();
    await host.request("HEAD", `/auth/bootstrap?token=${token}`);
    const r = await host.get(`/auth/bootstrap?token=${token}`);
    expect(r.status).toBe(303);
    expect(String(r.headers["set-cookie"])).toContain("learnt_session=");
  });

  it("an async adapter whose send() rejects fails the turn cleanly instead of crashing", async () => {
    const fake = new FakeAdapter();
    fake.send = (async () => {
      await Promise.resolve();
      throw new Error("async boom");
    }) as unknown as typeof fake.send;
    const host = await startHost(tempDir(), { tutor: fake });
    const lesson = await host.createLesson();
    await host.send(lesson, "hello");
    const snap = await host.waitSettled(lesson);
    expect(snap.turns[0]!.status).toBe("failed");
    const last = host.host.store.eventsAfter(lesson, 0).at(-1)!;
    expect(last.type === "turn.failed" && last.result.error.message).toBe("async boom");
  });

  it("closing the host aborts a hung openThread immediately instead of waiting for the grace period", async () => {
    const fake = new FakeAdapter();
    fake.openThread = () => new Promise(() => {}); // never settles
    const host = await startHost(tempDir(), { tutor: fake, openTimeoutMs: 30_000 });
    const lesson = await host.createLesson();
    await host.send(lesson, "hello");
    const started = Date.now();
    await host.stop();
    expect(Date.now() - started).toBeLessThan(500);
  });
});
