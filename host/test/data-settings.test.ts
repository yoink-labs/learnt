import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { createHostApi } from "@learnt/protocol";
import { expect, it } from "vitest";
import { cid, startHost, tempDir, WsRejected } from "./harness.ts";
import { directKind } from "../src/connectionRoutes.ts";
import { lanAddresses } from "../src/devices.ts";

it("reports route setup when the host only listens on loopback", async () => {
  const host = await startHost(tempDir());
  const result = await host.post("/api/v1/devices/routes/LAN/check", {});
  expect(result.json()).toMatchObject({ ok: false, detail: expect.stringContaining("--lan") });
});

const lan = lanAddresses().find((address) => directKind(address) === "LAN");

it.skipIf(!lan)("measures, disables and persists the advertised LAN route", async () => {
  const dir = tempDir();
  const host = await startHost(dir, { lan: true });
  const check = await host.post("/api/v1/devices/routes/LAN/check", {});
  expect(check.json()).toMatchObject({ ok: true, latencyMs: expect.any(Number) });
  const paired = host.host.devices.create("Test phone", false);
  const headers = { authorization: `Bearer ${paired.token}` };
  const cookie = host.cookie;
  host.cookie = "";
  const socket = await host.connect(headers, lan);
  host.cookie = cookie;
  try {
    const update = await host.request("PUT", "/api/v1/devices/routes/LAN", { body: { enabled: false }, headers: { origin: host.origin } });
    expect(update.status, update.text).toBe(200);
    expect(await socket.closed).toBe(1012);
    host.cookie = "";
    await expect(host.connect(headers, lan)).rejects.toMatchObject({ status: 503 } satisfies Partial<WsRejected>);
    host.cookie = cookie;
    expect((await host.post("/api/v1/devices/routes/LAN/check", {})).json()).toMatchObject({ ok: false, detail: "Disabled on this Mac." });
    expect(host.host.issuePairing().urls).not.toContain(`http://${lan}:${host.port}`);
    await host.stop();
    const restarted = await startHost(dir, { lan: true });
    expect((await restarted.get("/api/v1/devices")).json().routes).toContainEqual(expect.objectContaining({ kind: "LAN", enabled: false }));
  } finally {
    socket.ws.terminate();
  }
});

it("lists each stored asset once and keeps removed memberships out of reference counts", async () => {
  const host = await startHost(tempDir());
  const lessonId = await host.createLesson("Test optics");
  const larger = "a".repeat(64);
  const smaller = "b".repeat(64);
  const db = host.host.db;
  db.write(() => {
    db.run("INSERT INTO assets VALUES (?, 'image/png', 100, 1, 1, '2026-12-03')", larger);
    db.run("INSERT INTO assets VALUES (?, 'image/jpeg', 50, 1, 1, '2026-12-03')", smaller);
    db.run("INSERT INTO lesson_assets (lesson_id, asset_hash, name, source, page, added_at, removed_at) VALUES (?, ?, 'Optics photo', 'unknown', 0, '2026-12-03', NULL)", lessonId, larger);
    db.run("INSERT INTO lesson_assets (lesson_id, asset_hash, name, source, page, added_at, removed_at) VALUES (?, ?, 'Retake', 'unknown', 0, '2026-12-03', '2026-12-04')", lessonId, smaller);
  });
  const result = await host.get("/api/v1/library/data");
  expect(result.status, result.text).toBe(200);
  expect(result.headers["cache-control"]).toBe("no-store");
  expect(result.json()).toMatchObject({
    databaseBytes: expect.any(Number), imageBytes: 150, otherAssetBytes: 0,
    assets: [
      { hash: larger, name: "Optics photo", size: 100, references: 1, lessons: [{ id: lessonId, title: "Test optics" }] },
      { hash: smaller, name: "Retake", size: 50, references: 0, lessons: [] },
    ],
  });
});

it("reports the latest saved backup across host restarts", async () => {
  const source = tempDir();
  const host = await startHost(source);
  expect((await host.get("/api/v1/library/data")).json().lastBackup).toBeNull();
  const token = host.host.auth.redeemNativeLaunch(host.host.auth.issueBootstrap("native"))!.token;
  const api = createHostApi({ baseUrl: host.origin, headers: () => ({ authorization: `Bearer ${token}` }) });
  const saved = await api.savePersonalBackup(join(tempDir(), "Pilot library.learntbackup"));
  await host.stop();
  const restarted = await startHost(source);
  const { lastBackup } = (await restarted.get("/api/v1/library/data")).json();
  expect(lastBackup).toMatchObject({ title: "Pilot library", createdAt: saved.createdAt });
  expect(lastBackup.size).toBeGreaterThan(0);
});

function zipEntry(zip: Buffer, wanted: string): string {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  for (let at = zip.readUInt32LE(end + 16); at < end;) {
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    if (name === wanted) {
      const size = zip.readUInt32LE(at + 20);
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const content = zip.subarray(start, start + size);
      return (zip.readUInt16LE(at + 10) === 8 ? inflateRawSync(content) : content).toString("utf8");
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error(`Missing archive entry ${wanted}`);
}

it("exports a private ZIP with Markdown and canvas SVG", async () => {
  const host = await startHost(tempDir());
  const lesson = await host.createLesson("Angles & circles");
  const edit = await host.post(`/api/v1/lessons/${lesson}/commands`, {
    commandId: cid(), kind: "object.create", object: { kind: "ellipse", x: 2, y: 3, width: 50, height: 80, text: "<circle>" },
  });
  expect(edit.status, edit.text).toBe(200);
  const path = `${host.origin}/api/v1/library/data/export`;
  expect((await fetch(path)).status).toBe(401);
  const response = await fetch(path, { headers: { cookie: `learnt_session=${host.cookie}` } });
  expect(response.headers.get("content-type")).toBe("application/zip");
  const zip = Buffer.from(await response.arrayBuffer());
  expect(zipEntry(zip, "README.md")).toContain("[Angles & circles](lessons/lesson-1.md)");
  expect(zipEntry(zip, "lessons/lesson-1.md")).toContain("lesson-1.svg");
  const svg = zipEntry(zip, "lessons/lesson-1.svg");
  expect(svg).toContain("<ellipse");
  expect(svg).toContain("&lt;circle&gt;");
});
