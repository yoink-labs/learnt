import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHostApi, HttpError, type Attachment, type LessonAsset } from "@learnt/protocol";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { backupLibrary } from "../src/backup.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { lessonSnapshot } from "../src/protocol.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

async function upload(host: Running, color = "#aabbbb") {
  const bytes = await sharp({ create: { width: 55, height: 80, channels: 3, background: color } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const response = await fetch(host.origin + "/api/v1/assets", {
    method: "POST",
    headers: { "content-type": "image/jpeg", origin: host.origin, cookie: "learnt_session=" + host.cookie },
    body: new Uint8Array(bytes),
  });
  expect(response.status).toBe(200);
  return await response.json() as { hash: string };
}

const files = (lesson: string) => `/api/v1/lessons/${lesson}/assets`;
const commands = (lesson: string) => `/api/v1/lessons/${lesson}/commands`;
const native = async (host: Running) => {
  const launch = host.host.auth.issueBootstrap("native");
  const response = await host.request("POST", "/api/v1/auth/native", { headers: { authorization: "Bearer " + launch } });
  expect(response.status).toBe(200);
  return "Bearer " + String(response.json().token);
};

it("commits a phone attachment once across a lost receipt and restarts, with the same Mac snapshot and replay", async () => {
  const dir = tempDir();
  let host = await startHost(dir);
  const lesson = await host.createLesson("Algebra");
  const initial = await host.snapshot(lesson);
  const { hash } = await upload(host);
  const attachment: Attachment = { hash, source: "phone", name: "Handwritten algebra.jpg" };
  const command = { kind: "message.send" as const, commandId: cid(), text: "", attachments: [attachment] };
  const cookie = host.cookie;
  const port = host.port;
  const origin = host.origin;
  // The same stable intent was unable to send while the host was unreachable.
  const phone = createHostApi({ baseUrl: origin, headers: () => ({ origin, cookie: "learnt_session=" + cookie, connection: "close" }) });
  await host.stop();
  await expect(phone.command(lesson, command)).rejects.toMatchObject({ status: 0 });
  host = await startHost(dir, { port, cookie });
  const receipt = await phone.command(lesson, command);
  await host.waitSettled(lesson);
  await host.stop();
  host = await startHost(dir, { port, cookie });
  expect(await phone.command(lesson, command)).toEqual(receipt);
  await expect(phone.command(lesson, { ...command, text: "different" })).rejects.toBeInstanceOf(HttpError);
  expect(host.fake.count("thread.send")).toBe(0);

  const authorization = await native(host);
  const mac = createHostApi({ baseUrl: origin, headers: () => ({ authorization }) });
  const snapshot = await mac.snapshot(lesson);
  expectValid(lessonSnapshot, snapshot);
  expect(snapshot.messages.filter((message) => message.author === "learner")).toMatchObject([{ attachments: [attachment], text: "" }]);
  const socket = await host.connect({ authorization });
  const frames = await socket.subscribe(lesson, initial.latestSequence);
  const committed = frames.filter((frame) => frame.kind === "event" && frame.event.type === "message.committed");
  expect(committed).toHaveLength(1);
  expect(committed[0]).toMatchObject({ event: { result: { message: { attachments: [attachment] } } } });
  await socket.close();

  const restored = join(tempDir(), "backup");
  await backupLibrary(host.host.settings, restored);
  const clean = await sharp(readFileSync(join(restored, "assets", hash))).metadata();
  expect(clean).toMatchObject({ width: 80, height: 55 });
  expect(clean.exif).toBeUndefined();
});

it("tracks chat and canvas references, guards deletion and retains the bytes for history and other lessons", async () => {
  const host = await startHost(tempDir());
  const lesson = await host.createLesson();
  const other = await host.createLesson();
  const { hash } = await upload(host);
  const attachment = { hash, source: "web", name: "Worksheet.pdf", page: 3 };
  expect((await host.post(commands(lesson), { kind: "message.send", commandId: cid(), text: "" })).status).toBe(400);
  expect((await host.post(commands(lesson), { kind: "message.send", commandId: cid(), text: "", attachments: [] })).status).toBe(400);
  expect((await host.post(commands(lesson), {
    kind: "message.send", commandId: cid(), text: "", attachments: [{ ...attachment, hash: "f".repeat(64) }],
  })).status).toBe(404);
  expect((await host.post(commands(lesson), { kind: "message.send", commandId: cid(), text: "Look", attachments: [attachment] })).status).toBe(200);
  const renamePath = files(lesson) + "/" + hash + "?page=3";
  expect((await host.request("PATCH", renamePath, { body: { name: "   " }, headers: { origin: host.origin } })).status).toBe(400);
  expect((await host.request("PATCH", renamePath, { body: { name: "  Geometry worksheet.pdf  " }, headers: { origin: host.origin } })).status).toBe(200);
  const [before] = (await host.get(files(lesson))).json().assets as LessonAsset[];
  expect(before).toMatchObject({ ...attachment, name: "Geometry worksheet.pdf", references: [{ kind: "message" }] });
  const place = { kind: "asset.place", commandId: cid(), hash, x: 24, y: 40 };
  expect((await host.post(commands(other), place)).status).toBe(400);
  const placed = await host.post(commands(lesson), place);
  expect(placed.status, placed.text).toBe(200);
  const objectId = placed.json().result.objectId;
  const [after] = (await host.get(files(lesson))).json().assets as LessonAsset[];
  expect(after?.references.map(({ kind }) => kind)).toEqual(["message", "canvas"]);

  const deletePath = files(lesson) + "/" + hash;
  const remove = (confirmation?: string) => host.request("DELETE", deletePath + "?page=3" + (confirmation ? "&confirmation=" + confirmation : ""), {
    headers: { origin: host.origin },
  });
  expect((await remove()).status).toBe(409);
  expect((await remove(before!.confirmation)).status).toBe(409);
  expect((await remove(after!.confirmation)).status).toBe(200);
  expect((await remove(after!.confirmation)).status).toBe(200);
  expect((await host.get(files(lesson))).json().assets).toEqual([]);
  expect((await host.snapshot(lesson)).objects.some((object) => object.id === objectId)).toBe(true);
  expect((await host.get("/api/v1/assets/" + hash)).status).toBe(200);
  const preview = await host.get("/api/v1/assets/" + hash + "?preview=1");
  expect(preview.headers["content-type"]).toBe("image/jpeg");
  expect(preview.headers["x-content-type-options"]).toBe("nosniff");

  const imported = await host.post(commands(other), { commandId: cid(), kind: "object.create", importSource: attachment,
    object: { kind: "image", assetHash: hash, x: 0, y: 0, width: 80, height: 55 } });
  expect(imported.status).toBe(400); // Metadata may not override the validated object hash.
  const { hash: _, ...metadata } = attachment;
  expect((await host.post(commands(other), { commandId: cid(), kind: "object.create", importSource: metadata,
    objectId: "worksheet", object: { kind: "image", assetHash: hash, x: 0, y: 0, width: 80, height: 55 } })).status).toBe(200);
  expect((await host.post(commands(other), { commandId: cid(), kind: "object.delete", objectId: "worksheet", expectedRevision: 1 })).status).toBe(200);
  expect((await host.get(files(other))).json().assets[0]).toMatchObject({ ...attachment, references: [{ kind: "history", id: "worksheet" }] });
  expect(host.host.db.get("SELECT COUNT(*) AS n FROM assets")?.n).toBe(1);
});

it("lets the tutor inspect only the current chat attachments, place them, or transcribe them atomically", async () => {
  const host = await startHost(tempDir());
  host.fake.auto = false;
  const lesson = await host.createLesson();
  const a = await upload(host);
  const b = await upload(host, "#116633");
  const attachments = [a, b].map(({ hash }, index) => ({ hash, source: "mac", name: "Worksheet.pdf", page: index + 1 }));
  const response = await host.post(commands(lesson), { kind: "message.send", commandId: cid(), text: "Transcribe page 2", attachments });
  expect(response.status, response.text).toBe(200);
  const turnId = response.json().result.turnId;
  await vi.waitFor(() => expect(host.fake.sinks.has(turnId)).toBe(true));
  const tool = host.fake.sinks.get(turnId)!.tool!;
  const call = (name: string, args: Record<string, unknown>, actionId = cid()) => tool({ name, actionId, args });
  expect(host.fake.calls.find(([kind]) => kind === "thread.send")?.[1]).toMatchObject({
    text: "Transcribe page 2", context: { attachments: [{ name: "Worksheet.pdf", page: 1 }, { name: "Worksheet.pdf", page: 2 }] },
  });
  expect(call("read_photo", { attachment: 2 })).toMatchObject({ ok: true, value: { assetHash: b.hash } });
  expect(call("read_photo", { attachment: 3 })).toMatchObject({ ok: false });
  expect(call("place_photo", { hash: a.hash })).toMatchObject({ ok: false });
  expect(call("write_transcription", { attachment: 2, lines: [] })).toMatchObject({ ok: false });
  expect((await host.snapshot(lesson)).objects).toHaveLength(0);
  const placed = call("place_photo", {}) as { ok: true; value: { id: string } };
  expect(placed).toMatchObject({ ok: true, value: { assetHash: a.hash, sourceMessageId: response.json().result.messageId } });
  expect(call("place_photo", {})).toMatchObject({ ok: true, value: { id: placed.value.id } });
  const transcription = { attachment: 2, lines: [{ latex: "x=1", uncertainty: "Check the digit" }] };
  expect(call("write_transcription", transcription, "transcribe")).toMatchObject({ ok: true });
  expect(call("write_transcription", transcription, "transcribe")).toMatchObject({ ok: true });
  expect((await host.snapshot(lesson)).objects).toHaveLength(3);
  host.fake.release(turnId);

  const noAttachment = await host.send(lesson, "Read the previous photo");
  const nextTurn = noAttachment.json().result.turnId;
  await vi.waitFor(() => expect(host.fake.sinks.has(nextTurn)).toBe(true));
  expect(host.fake.sinks.get(nextTurn)!.tool!({ name: "read_photo", args: {}, actionId: cid() })).toMatchObject({ ok: false });
  host.fake.release(nextTurn);
});

it("exchanges only a valid native bearer for the loopback embedded classroom cookie", async () => {
  const dir = tempDir();
  const host = await startHost(dir);
  const lesson = await host.createLesson();
  const path = "/auth/embedded?lesson=" + lesson;
  expect((await host.get(path)).status).toBe(401);
  const authorization = await native(host);
  expect((await host.get(path, { authorization, origin: host.origin })).status).toBe(401);
  const response = await host.get(path, { authorization });
  expect(response.status).toBe(303);
  expect(response.headers.location).toBe("/?mac=1#/lessons/" + lesson);
  expect(response.headers["set-cookie"]?.[0]).toContain("HttpOnly; Path=/; SameSite=strict");
  const cookie = response.headers["set-cookie"]![0]!.split(";")[0]!;
  expect((await host.get("/api/v1/session", { cookie })).status).toBe(200);
  expect((await host.get(path, { authorization: "Bearer " + cookie.split("=")[1] })).status).toBe(401);
  const signOut = await host.request("POST", "/api/v1/session/sign-out", { body: {}, headers: { cookie, origin: host.origin } });
  expect(signOut.status).toBe(200);
  expect((await host.get("/api/v1/session", { cookie })).status).toBe(401);
  const reopened = await host.get(path, { authorization });
  expect(reopened.status).toBe(303);
  const newCookie = reopened.headers["set-cookie"]![0]!.split(";")[0]!;
  expect(newCookie).not.toBe(cookie);
  expect((await host.get("/api/v1/session", { cookie: newCookie })).status).toBe(200);
  expect((await host.get("/api/v1/session", { cookie })).status).toBe(401);
  await host.stop();
  const restarted = await startHost(dir);
  expect((await restarted.get("/api/v1/session", { cookie: newCookie })).status).toBe(401);
});

it("backfills S42 canvas-only assets and keeps existing message rows valid", () => {
  const db = new Database(":memory:");
  try {
    db.migrate(MIGRATIONS.slice(0, 16));
    const hash = "0".repeat(64);
    const state = JSON.stringify({ assetHash: hash, x: 0, y: 0, width: 55, height: 80 });
    db.run("INSERT INTO assets VALUES (?, 'image/jpeg', 100, 55, 80, '2026-11-11')", hash);
    db.run("INSERT INTO lessons VALUES ('lesson', 'Lesson', '2026-11-11', '2026-11-11', 2)");
    db.run("INSERT INTO canvas_objects VALUES ('image', 'lesson', 'image', ?, 1, 0, 'learner', 'learner', '2026-11-11', '2026-11-11')", state);
    db.run(`INSERT INTO object_revisions (object_id, revision, lesson_id, op, author, gesture_key, sequence, payload_json, state_json, created_at)
      VALUES ('image', 1, 'lesson', 'create', 'learner', 'one', 2, '{}', ?, '2026-11-11')`, state);
    expect(db.migrate(MIGRATIONS.slice(0, 17))).toEqual(["0017_lesson_assets.sql"]);
    expect(db.get("SELECT * FROM lesson_assets")).toMatchObject({ lesson_id: "lesson", asset_hash: hash, source: "unknown" });
    expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
  } finally {
    db.close();
  }
});

it("lists separately selected PDF pages with identical bytes and archives only the confirmed page", async () => {
  const host = await startHost(tempDir());
  const lesson = await host.createLesson();
  const { hash } = await upload(host);
  const attachments = [2, 4].map((page) => ({ hash, page, name: "Worksheet.pdf", source: "phone" }));
  expect((await host.post(commands(lesson), { kind: "message.send", commandId: cid(), text: "", attachments })).status).toBe(200);
  expect((await host.post(commands(lesson), { kind: "asset.place", commandId: cid(), hash, page: 2, x: 1, y: 1 })).status).toBe(200);
  const listed = (await host.get(files(lesson))).json().assets as LessonAsset[];
  expect(listed.map((item) => item.references.filter((ref) => ref.kind === "canvas").length)).toEqual([1, 0]);
  expect(listed.map((item) => item.page)).toEqual([2, 4]);
  expect(listed[0]?.confirmation).not.toBe(listed[1]?.confirmation);
  const remove = (confirmation: string) => host.request("DELETE", files(lesson) + "/" + hash + "?page=4&confirmation=" + confirmation, {
    headers: { origin: host.origin },
  });
  expect((await remove(listed[0]!.confirmation)).status).toBe(409);
  expect((await remove(listed[1]!.confirmation)).status).toBe(200);
  expect((await host.get(files(lesson))).json().assets).toMatchObject([{ hash, page: 2 }]);
});

it("follows a learner’s words to answer, place and transcribe in the demo lesson", async () => {
  const host = await startHost(tempDir(), { tutor: null });
  const lesson = await host.createLesson();
  const { hash } = await upload(host);
  const attachments = [{ hash, source: "web", name: "Written work.jpg" }];
  const send = async (text: string) => {
    expect((await host.post(commands(lesson), { kind: "message.send", commandId: cid(), text, attachments })).status).toBe(200);
    return host.waitSettled(lesson);
  };
  const answered = await send("This is handwritten. Just read it, don't transcribe.");
  expect(answered.objects).toHaveLength(0);
  expect(answered.messages.at(-1)?.text).toContain("here in chat");
  const placed = await send("Place the handwritten work on the canvas without transcribing it.");
  expect(placed.objects).toMatchObject([{ kind: "image", assetHash: hash }]);
  expect(placed.messages.at(-1)?.text).toContain("placed");
  const transcribed = await send("Transcribe this handwritten work.");
  expect(transcribed.objects.filter((object) => object.transcription)).toHaveLength(3);
  expect(transcribed.messages.at(-1)?.text).toContain("sample transcription");
});
