import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it } from "vitest";
import { MAX_IMAGE_BYTES, type ImageAsset } from "@learnt/protocol";
import { hashImage } from "../src/assets.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { backupLibrary } from "../src/backup.ts";
import { lessonSnapshot } from "../src/protocol.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

const pixels = () => sharp({ create: { width: 80, height: 120, channels: 3, background: "#bca781" } });

function upload(host: Running, bytes: Buffer, type = "image/png", origin = host.origin) {
  return fetch(host.origin + "/api/v1/assets", {
    method: "POST",
    headers: { "content-type": type, origin, ...(host.cookie ? { cookie: "learnt_session=" + host.cookie } : {}) },
    body: new Uint8Array(bytes),
  });
}

async function save(host: Running, bytes: Buffer): Promise<ImageAsset> {
  const response = await upload(host, bytes);
  expect(response.status).toBe(200);
  return response.json() as Promise<ImageAsset>;
}

it("validates, deduplicates and authenticates content-addressed photo bytes", async () => {
  const dir = tempDir();
  const host = await startHost(dir);
  const png = await pixels().png().toBuffer();
  const [a, same] = await Promise.all([save(host, png), save(host, png)]);
  expect(a).toEqual(same);
  expect(a).toMatchObject({ hash: hashImage(png), mime: "image/png", width: 80, height: 120, size: png.length });
  expect(readdirSync(join(dir, "assets"))).toEqual([a.hash]);
  expect(readFileSync(join(dir, "assets", a.hash))).toEqual(png);

  const response = await fetch(host.origin + "/api/v1/assets/" + a.hash, { headers: { cookie: "learnt_session=" + host.cookie } });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  const assetUrl = host.origin + "/api/v1/assets/" + a.hash;
  const cookie = "learnt_session=" + host.cookie;
  const head = await fetch(assetUrl, { method: "HEAD", headers: { cookie } });
  expect(head.headers.get("content-length")).toBe(String(png.length));
  expect(await head.text()).toBe("");
  const ranged = await fetch(assetUrl, { headers: { cookie, range: "bytes=0-7" } });
  expect(ranged.status).toBe(200);
  expect(hashImage(Buffer.from(await ranged.arrayBuffer()))).toBe(a.hash);
  expect((await fetch(assetUrl, { headers: { cookie, origin: "https://other.example" } })).status).toBe(403);
  expect((await fetch(host.origin + "/api/v1/assets/" + a.hash)).status).toBe(401);
  expect((await host.get("/api/v1/assets/" + "0".repeat(64))).status).toBe(404);
  expect((await host.get("/api/v1/assets/..%2Flibrary.sqlite3")).status).toBe(404);

  expect((await upload(host, Buffer.from("<svg onload='alert(1)'/>"), "image/png")).status).toBe(415);
  expect((await upload(host, png.subarray(0, png.length - 25))).status).toBe(415);
  const bomb = await sharp({ create: { width: 5000, height: 5000, channels: 3, background: "#ffffff" } })
    .png({ compressionLevel: 9 }).toBuffer();
  expect((await upload(host, bomb)).status).toBe(415);
  expect((await upload(host, Buffer.alloc(MAX_IMAGE_BYTES + 1))).status).toBe(413);
  expect((await upload(host, png, "image/png", "https://other.example")).status).toBe(403);
  // Keep the body open. The host must reject as soon as the limit is crossed.
  const chunkedStatus = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(host.origin + "/api/v1/assets", { method: "POST", headers: { cookie, origin: host.origin } }, (res) => {
      res.resume();
      req.end();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.write(Buffer.alloc(MAX_IMAGE_BYTES));
    req.write(Buffer.alloc(1));
  });
  expect(chunkedStatus).toBe(413);
  const heic = await upload(host, Buffer.from("    ftypheic"), "application/octet-stream");
  expect(heic.status).toBe(415);
  expect(await heic.text()).toContain("Export the HEIC photo");
  if (process.platform === "darwin") {
    const heic = readFileSync(new URL("./fixtures/photo.heic", import.meta.url));
    expect(await save(host, heic)).toMatchObject({ mime: "image/jpeg", width: 80, height: 120 });
  }
  expect((await save(host, await pixels().webp().toBuffer())).mime).toBe("image/webp");
  expect((await save(host, await pixels().jpeg().toBuffer())).mime).toBe("image/jpeg");

  const animatedPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAACAAAAAgAAAAAAAAAAAAAD6AAAbedekAAAABBJREFUeJxj/M8AAkxgkgEADR0BA4LJcf8AAAAaZmNUTAAAAAEAAAACAAAAAgAAAAAAAAAAAAAD6AAA9pS0RAAAABZmZEFUAAAAAnicY2Rg+M/AwMDEAAYACx8BAyVgX34AAAAASUVORK5CYII=", "base64");
  expect((await upload(host, animatedPng)).status).toBe(415);
  expect((await upload(host, png, "image/heic")).status).toBe(200);
  const profiled = await pixels().withIccProfile("p3").jpeg().toBuffer();
  expect((await sharp(profiled).metadata()).hasProfile).toBe(true);
  const jpeg = await pixels().jpeg().toBuffer();
  const comment = Buffer.from("private camera note");
  const annotated = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([255, 254, 0, comment.length + 2]), comment, jpeg.subarray(2)]);
  const stripped = await save(host, annotated);
  expect(readFileSync(join(dir, "assets", stripped.hash)).includes(comment)).toBe(false);
  const converted = await save(host, profiled);
  expect((await sharp(readFileSync(join(dir, "assets", converted.hash))).metadata()).hasProfile).toBe(false);

  const tagged = await pixels().withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const clean = await save(host, tagged);
  expect(clean).toMatchObject({ width: 120, height: 80, mime: "image/jpeg" });
  expect((await sharp(readFileSync(join(dir, "assets", clean.hash))).metadata()).exif).toBeUndefined();
  host.cookie = null;
  expect((await upload(host, png)).status).toBe(401);
});

it("keeps learner corrections searchable after restart and backs up the same source photo and revisions", async () => {
  const dir = tempDir();
  let host = await startHost(dir, { tutor: null });
  const lesson = await host.createLesson("Handwritten algebra");
  const commands = "/api/v1/lessons/" + lesson + "/commands";
  const png = await pixels().png().toBuffer();
  const asset = await save(host, png);
  const orphan = await save(host, await pixels().webp().toBuffer());
  const placed = await host.post(commands, { kind: "object.create", commandId: cid(), objectId: "photo",
    object: { kind: "image", x: 24, y: 50, width: 240, height: 360, assetHash: asset.hash } });
  expect(placed.status, placed.text).toBe(200);
  const otherLesson = await host.createLesson("Other lesson");
  const foreignSelection = await host.post("/api/v1/lessons/" + otherLesson + "/commands", {
    kind: "message.send", commandId: cid(), text: "Transcribe this",
    selection: { kind: "object", objectId: "photo", revision: 1, intent: "transcribe" },
  });
  expect(foreignSelection.status).toBe(404);
  const request = { kind: "message.send", commandId: cid(), text: "Transcribe this handwritten work.",
    selection: { kind: "object", objectId: "photo", revision: 1, intent: "transcribe" } };
  expect((await host.post(commands, request)).status).toBe(200);
  const transcribed = await host.waitSettled(lesson);
  expectValid(lessonSnapshot, transcribed);
  expect(transcribed.turns[0]?.status).toBe("completed");
  expect(host.host.db.get("SELECT kind FROM command_receipts WHERE lesson_id = ? AND kind = 'tool.write_transcription'", lesson))
    .toBeDefined();
  const lines = transcribed.objects.filter((o) => o.transcription).sort((a, b) => a.transcription!.line - b.transcription!.line);
  expect(lines.map((line) => line.text)).toEqual(["$$2x+5=17$$", "$$2x=13$$", "Divide by two.", "$$x=6$$"]);
  const line = lines[1]!;
  expect(line).toMatchObject({ anchorId: "photo", revision: 1, author: "tutor",
    transcription: { photoRevision: 1, line: 2, uncertainty: expect.any(String) } });
  expect((await host.post(commands, { kind: "object.update", commandId: cid(), objectId: line.id, expectedRevision: 1,
    patch: { text: "$$2x=12$$" } })).status).toBe(200);
  const prose = lines[2]!;
  const notebook = await host.post(commands, { kind: "notebook.compose", commandId: cid(), pageId: "notes", title: "Working",
    blocks: [{ kind: "diagram", id: "work", objectIds: ["photo", line.id, prose.id] }] });
  expect(notebook.status, notebook.text).toBe(200);
  const corrected = "Divide both sides by two, leaving $$sample$$ as written.";
  expect(prose).toMatchObject({ anchorId: "photo", transcription: {
    photoRevision: 1, line: 3, format: "text", uncertainty: "The first word is faint.",
  } });
  expect((await host.post(commands, { kind: "object.update", commandId: cid(), objectId: prose.id, expectedRevision: 1,
    patch: { text: " " } })).status).toBe(400);
  expect((await host.post(commands, { kind: "object.update", commandId: cid(), objectId: prose.id, expectedRevision: 1,
    patch: { text: corrected } })).status).toBe(200);
  expect((await host.post(commands, { ...request, commandId: cid() })).status).toBe(200);
  expect((await host.waitSettled(lesson)).objects.filter((o) => o.transcription)).toHaveLength(4);

  expect((await host.post(commands, { kind: "message.send", commandId: cid(), text: "Why does this follow?",
    selection: { kind: "object", objectId: line.id, revision: 2 } })).status).toBe(200);
  const discussed = await host.waitSettled(lesson);
  expect(discussed.messages.at(-1)?.text).toContain("line 2, $$2x=12$$");
  expect(discussed.objects.find((o) => o.id === line.id)?.transcription?.uncertainty).toBeUndefined();

  await host.stop();
  host = await startHost(dir, { tutor: null });
  const libraryMatches = await host.get("/api/v1/equations?q=2x%3D12");
  expect(libraryMatches.status, libraryMatches.text).toBe(200);
  expect(libraryMatches.json().matches).toContainEqual({
    kind: "canvas", id: line.id, latex: "2x=12", display: true, lessonId: lesson, lessonTitle: "Handwritten algebra",
  });
  expect((await host.get("/api/v1/equations?q=sample")).json().matches).toEqual([]);
  expect((await host.get("/api/v1/search?q=%24%24sample%24%24")).json().results).toEqual([]);
  expect((await host.get("/api/v1/search?q=divide%20both%20sides")).json().results).toEqual(expect.arrayContaining([
    expect.objectContaining({ location: expect.objectContaining({ objectId: prose.id }) }),
    expect.objectContaining({ location: expect.objectContaining({ objectId: "photo" }) }),
    expect.objectContaining({ location: expect.objectContaining({ kind: "notebook", blockId: "work" }) }),
  ]));
  expect((await host.get("/api/v1/search?q=2x%3D12")).json().results).toContainEqual(
    expect.objectContaining({ equation: { latex: "2x=12", display: true } }),
  );
  const revisions = (await host.get("/api/v1/lessons/" + lesson + "/objects/" + line.id + "/revisions")).json().revisions;
  expect(revisions.map((rev: { state: { text: string } }) => rev.state.text)).toEqual(["$$2x=13$$", "$$2x=12$$"]);

  // A historical canvas still needs the bytes even after the original object is deleted.
  expect((await host.post(commands, { kind: "object.delete", commandId: cid(), objectId: "photo", expectedRevision: 1 })).status).toBe(200);
  expect(() => host.host.db.run("DELETE FROM assets WHERE hash = ?", asset.hash)).toThrow(/FOREIGN KEY/);
  expect((await host.post(commands, { kind: "canvas.undo", commandId: cid() })).status).toBe(200);
  expect((await host.snapshot(lesson)).objects.find((o) => o.id === "photo")).toMatchObject({ deleted: false, assetHash: asset.hash });
  expect((await host.post(commands, { kind: "canvas.redo", commandId: cid() })).status).toBe(200);
  const destination = join(tempDir(), "backup");
  const backup = backupLibrary(host.host.settings, destination);
  // This commit can land on either side of the SQLite snapshot boundary.
  const concurrent = host.post(commands, { kind: "object.create", commandId: cid(), objectId: "concurrent",
    object: { kind: "image", x: 0, y: 0, width: 80, height: 120, assetHash: orphan.hash } });
  await backup;
  expect((await concurrent).status).toBe(200);
  expect(readFileSync(join(destination, "assets", asset.hash))).toEqual(png);
  const restored = await startHost(destination);
  const includesConcurrent = (await restored.snapshot(lesson)).objects.some((o) => o.id === "concurrent");
  expect(!!restored.host.db.get("SELECT hash FROM assets WHERE hash = ?", orphan.hash)).toBe(includesConcurrent);
  expect(existsSync(join(destination, "assets", orphan.hash))).toBe(includesConcurrent);
  expect((await restored.snapshot(lesson)).objects.find((o) => o.id === line.id)).toMatchObject({ revision: 2, text: "$$2x=12$$" });
  expect((await restored.snapshot(lesson)).objects.find((o) => o.id === prose.id)).toMatchObject({
    revision: 2, text: corrected, anchorId: "photo", transcription: { photoRevision: 1, line: 3, format: "text" },
  });
  expect(restored.host.canvas.objectsAt(lesson, placed.json().sequence)).toMatchObject([{ id: "photo", assetHash: asset.hash }]);
});

it("upgrades a photo preview library that ran 0011 before learner evidence landed", () => {
  const db = new Database(":memory:");
  try {
    db.migrate(MIGRATIONS.slice(0, 9));
    const [name, sql] = MIGRATIONS.find(([file]) => file === "0011_image_assets.sql")!;
    db.write(() => {
      db.conn.exec(sql);
      db.run("INSERT INTO schema_migrations VALUES (11, ?, 'then')", name);
    });
    expect(db.schemaVersion()).toBe(11);
    const throughS42 = MIGRATIONS.slice(0, 11);
    expect(db.migrate(throughS42)).toEqual(["0010_learner_evidence.sql"]);
    expect(db.get("SELECT name FROM pragma_table_info('questions') WHERE name = 'skill_id'")).toBeDefined();
    expect(db.migrate(throughS42)).toEqual([]);
  } finally {
    db.close();
  }
});

it("prunes orphan assets in empty-photo backups and removes partial backups on missing files", async () => {
  const dir = tempDir();
  const host = await startHost(dir, { tutor: null });
  const orphan = await save(host, await pixels().png().toBuffer());

  const orphanOnly = join(tempDir(), "orphan-only");
  await backupLibrary(host.host.settings, orphanOnly);
  const restored = await startHost(orphanOnly);
  expect(restored.host.db.get("SELECT hash FROM assets WHERE hash = ?", orphan.hash)).toBeUndefined();
  expect(existsSync(join(orphanOnly, "assets"))).toBe(false);

  const lesson = await host.createLesson("Missing asset");
  const placed = await host.post("/api/v1/lessons/" + lesson + "/commands", {
    kind: "object.create", commandId: cid(), objectId: "photo",
    object: { kind: "image", x: 0, y: 0, width: 80, height: 120, assetHash: orphan.hash },
  });
  expect(placed.status, placed.text).toBe(200);
  rmSync(join(dir, "assets", orphan.hash));
  const broken = join(tempDir(), "broken-backup");
  await expect(backupLibrary(host.host.settings, broken)).rejects.toThrow();
  expect(existsSync(broken)).toBe(false);

  host.host.db.conn.exec("PRAGMA foreign_keys = OFF");
  host.host.db.run("DELETE FROM assets WHERE hash = ?", orphan.hash);
  await expect(backupLibrary(host.host.settings, broken)).rejects.toThrow(/missing library reference/);
  expect(existsSync(broken)).toBe(false);
});
