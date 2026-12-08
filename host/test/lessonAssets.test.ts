import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHostApi, HttpError, type Attachment, type LessonAsset, type SendMessageResult } from "@learnt/protocol";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { RoutingFake } from "./routing-fake.ts";
import { AssetStore } from "../src/assets.ts";
import { backupLibrary } from "../src/backup.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { lessonEvent, lessonQuestions, lessonSnapshot } from "../src/protocol.ts";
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
const send = (host: Running, lesson: string, command: Record<string, unknown>) =>
  host.post(commands(lesson), { commandId: cid(), ...command });

async function openQuestions(host: Running, lesson: string, questions: { id: string; prompt: string }[], text = "Ask me a question") {
  host.fake.auto = false;
  const turnId = (await host.send(lesson, text)).json().result.turnId;
  await vi.waitFor(() => expect(host.fake.sinks.has(turnId)).toBe(true));
  for (const { id, prompt } of questions) {
    expect(host.fake.sinks.get(turnId)!.question!({
      questionId: id, prompt, criteria: { kind: "numeric", value: 2, tolerance: 0 },
    })).toMatchObject({ ok: true });
  }
  host.fake.release(turnId);
  await host.waitSettled(lesson);
}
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

it("commits a question photo once, keeps its ungraded evidence and supplies the exact question to the tutor", async () => {
  const dir = tempDir();
  let host = await startHost(dir);
  const lesson = await host.createLesson();
  const other = await host.createLesson();
  const path = `/api/v1/lessons/${lesson}`;
  const { hash } = await upload(host);
  const attachment: Attachment = { hash, source: "phone", name: "My work.jpg" };
  await openQuestions(host, lesson, [{ id: "first", prompt: "One plus one?" }, { id: "chosen", prompt: "Four halves?" }]);
  await openQuestions(host, lesson, [{ id: "chosen", prompt: "Six thirds?" }]);
  const initial = await host.snapshot(lesson);
  const photoAnswer = { questionId: "chosen", questionVersion: 2 };
  const command = { kind: "message.send" as const, commandId: cid(), text: "", attachments: [attachment], photoAnswer };
  expect((await send(host, lesson, { ...command, attachments: undefined })).status).toBe(400);
  expect((await send(host, other, command)).status).toBe(404);
  expect((await send(host, lesson, { ...command, photoAnswer: { ...photoAnswer, questionVersion: 1 } })).json().error.code)
    .toBe("question_version_stale");
  expect((await send(host, lesson, { ...command, attachments: [{ ...attachment, hash: "f".repeat(64) }] })).status).toBe(404);
  expect(await host.snapshot(lesson)).toEqual(initial);
  expect((await host.get(files(lesson))).json().assets).toEqual([]);
  expect((await host.get(files(other))).json().assets).toEqual([]);

  host.fake.auto = true;
  const response = await send(host, lesson, command);
  expect(response.status, response.text).toBe(200);
  const { attempt, messageId, turnId } = response.json().result as SendMessageResult;
  expect(attempt).toMatchObject({
    ...photoAnswer, number: 1, answer: null, selected: [], assistance: [],
    result: { kind: "photo", status: "ungraded", correct: false, messageId, attachments: [attachment] },
  });
  await host.waitSettled(lesson);
  expect(host.fake.calls.find(([kind, args]) => kind === "thread.send" && args.turnId === turnId)?.[1]).toMatchObject({
    context: { exercise: { question: { id: "chosen", version: 2 }, recentAttempts: [expect.objectContaining({ id: attempt!.id })] } },
  });
  const questions = (await host.get(path + "/questions")).json();
  expectValid(lessonQuestions, questions);
  expect(questions.questions[0].attempts).toEqual([]);
  expect(questions.questions[1]).toMatchObject({
    attempts: [attempt], status: { status: "unknown", attemptId: null, correctionId: null },
  });
  expect((await host.get(path + "/skills")).json().skills).toEqual(
    expect.arrayContaining([expect.objectContaining({ skill: expect.objectContaining({ id: "chosen" }), status: "unknown" })]),
  );
  host.host.observations.apply(lesson, {
    kind: "observation.record", commandId: cid(), topic: "fractions", skill: { id: "chosen", label: "Six thirds?" },
    questionId: "chosen", interpretation: "Written working received.", status: "unknown", evidence: [{ kind: "attempt", id: attempt!.id }],
  }, { author: "tutor", turnId });
  const observations = (await host.get(path + "/observations")).json();
  expect(observations.observations[0].evidence[0].summary).toContain("photo submission: ungraded");
  const saved = await send(host, lesson, { kind: "card.save", questionId: "chosen" });
  expect(saved.status, saved.text).toBe(200);
  const cardId = saved.json().result.card.id;
  expect((await host.get(path + "/cards/" + cardId)).json().firstAttempt).toEqual(attempt);
  expect((await host.get(files(lesson))).json().assets[0].references).toMatchObject([
    { kind: "message", id: messageId }, { kind: "attempt", id: attempt!.id }, { kind: "card", id: cardId },
  ]);
  const socket = await host.connect();
  const frames = await socket.subscribe(lesson, initial.latestSequence);
  const submitted = frames.flatMap((frame) => frame.kind === "event" && frame.event.type === "attempt.submitted" ? [frame.event] : []);
  expect(submitted).toHaveLength(1);
  expectValid(lessonEvent, submitted[0]);
  expect(submitted[0]!.result.attempt).toEqual(attempt);
  await socket.close();

  const plainCommand = { kind: "message.send", commandId: cid(), text: "", attachments: [attachment] };
  const plainReceipt = (await send(host, lesson, plainCommand)).json();
  await host.waitSettled(lesson);
  expect(plainReceipt.result.attempt).toBeUndefined();
  const old = await send(host, lesson, { kind: "question.submit", questionId: "first", questionVersion: 1, answer: "2" });
  expect(old.json().result.attempt.result).toMatchObject({ kind: "numeric", status: "correct" });

  await host.stop();
  host = await startHost(dir);
  expect((await send(host, lesson, command)).json()).toEqual(response.json());
  expect((await send(host, lesson, plainCommand)).json()).toEqual(plainReceipt);
  expect(host.fake.count("thread.send")).toBe(0);
  expect((await host.get(path + "/attempts/" + attempt!.id)).json().attempt).toEqual(attempt);
  const revised = await send(host, lesson, { kind: "question.submit", ...photoAnswer, answer: "2" });
  expect(revised.json().result.attempt).toMatchObject({
    revisionOf: attempt!.id, number: 2, result: { status: "correct" }, assistance: [],
  });
  const { confirmation } = (await host.get(files(lesson))).json().assets[0];
  const removed = await host.request("DELETE", files(lesson) + "/" + hash + "?confirmation=" + confirmation, {
    headers: { origin: host.origin },
  });
  expect(removed.status).toBe(200);
  const backup = join(tempDir(), "backup");
  await backupLibrary(host.host.settings, backup);
  const restored = await startHost(backup);
  expect((await restored.get(path + "/attempts/" + attempt!.id)).json().attempt).toEqual(attempt);
  expect((await restored.get("/api/v1/assets/" + hash)).status).toBe(200);
});

it("warns about notebook and saved card uses by PDF page and preserves their originals after archive", async () => {
  const host = await startHost(tempDir());
  const lesson = await host.createLesson();
  const path = `/api/v1/lessons/${lesson}`;
  const { hash } = await upload(host);
  const attachments = [2, 4].map((page) => ({ hash, page, name: "Worksheet.pdf", source: "web" }));
  expect((await send(host, lesson, { kind: "message.send", text: "Worksheet", attachments })).status).toBe(200);
  await host.waitSettled(lesson);
  const place = await send(host, lesson, { kind: "asset.place", hash, page: 2, x: 0, y: 0 });
  expect(place.status, place.text).toBe(200);
  const { objectId } = place.json().result;
  const usage = async (page: number) => ((await host.get(files(lesson))).json().assets as LessonAsset[]).find((item) => item.page === page)!;
  const remove = (confirmation?: string) => host.request("DELETE", files(lesson) + "/" + hash + "?page=2" +
    (confirmation ? "&confirmation=" + confirmation : ""), { headers: { origin: host.origin } });
  const before = await usage(2);
  const page = await send(host, lesson, { kind: "notebook.compose", pageId: "notes", title: "Worked examples",
    blocks: [{ id: "diagram", kind: "diagram", objectIds: [objectId] }] });
  expect(page.status, page.text).toBe(200);
  const notebookUse = await usage(2);
  expect(notebookUse.references).toContainEqual({ kind: "notebook", id: "notes", label: "Notebook · Worked examples" });
  expect((await remove(before.confirmation)).status).toBe(409);
  await openQuestions(host, lesson, [{ id: "frozen", prompt: "Read the worksheet" }]);
  const card = await send(host, lesson, { kind: "card.save", questionId: "frozen" });
  expect(card.status, card.text).toBe(200);
  const cardId = card.json().result.card.id;
  expect((await usage(2)).references).toContainEqual({ kind: "card", id: cardId, label: "Saved card · Read the worksheet" });
  expect((await remove(notebookUse.confirmation)).status).toBe(409);
  expect((await usage(4)).references).toMatchObject([{ kind: "message" }]);

  const deleted = await send(host, lesson, { kind: "object.delete", objectId, expectedRevision: 1 });
  expect(deleted.status, deleted.text).toBe(200);
  const after = await usage(2);
  expect(after.references.map(({ kind }) => kind)).toEqual(["message", "history", "notebook", "card"]);
  expect((await remove()).status).toBe(409);
  expect((await remove(before.confirmation)).status).toBe(409);
  expect((await remove(after.confirmation)).status).toBe(200);
  expect((await host.get(files(lesson))).json().assets).toMatchObject([{ page: 4, hash }]);
  expect((await host.get(path + "/cards/" + cardId)).json().objects).toMatchObject([{ id: objectId, assetHash: hash }]);
  expect((await host.snapshot(lesson)).notebook).toMatchObject([{ id: "notes", blocks: [{ objectIds: [objectId] }] }]);
  expect((await host.get("/api/v1/assets/" + hash)).status).toBe(200);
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
  const photo = call("read_photo", { attachment: 2 });
  expect(photo).toMatchObject({ ok: true, value: { assetHash: b.hash } });
  expect(photo.ok && await photo.image).toMatchObject({ mimeType: "image/jpeg" });
  expect(call("read_photo", { attachment: 3 })).toMatchObject({ ok: false });
  expect(call("place_photo", { hash: a.hash })).toMatchObject({ ok: false });
  expect(call("write_transcription", { attachment: 2, lines: [] })).toMatchObject({ ok: false });
  for (const badLine of [{ text: " ", uncertainty: "Faint" }, { text: "Add one", latex: "x+1" }, { uncertainty: "Faint" }]) {
    expect(call("write_transcription", { attachment: 2, lines: [{ latex: "x=1" }, badLine] })).toMatchObject({ ok: false });
  }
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

it("saves only explicitly cited and read PDF pages with the completed reply and its replay", async () => {
  const dir = tempDir();
  let host = await startHost(dir);
  const lesson = await host.createLesson();
  const otherLesson = await host.createLesson();
  const { hash } = await upload(host);
  const foreign = await upload(host, "#116633");
  const attachment = { hash, page: 2, name: "Worksheet.pdf", source: "web" };
  const other = await send(host, otherLesson, { kind: "message.send", text: "Other lesson", attachments: [
    { ...attachment, hash: foreign.hash },
  ] });
  const otherMessage = other.json().result.messageId;
  await host.waitSettled(otherLesson);
  await host.send(lesson, "An earlier reply");
  const earlier = await host.waitSettled(lesson);
  expect(earlier.messages.at(-1)).not.toHaveProperty("pdfCitations");
  host.fake.auto = false;
  const response = await send(host, lesson, { kind: "message.send", text: "What do these pages show?", attachments: [
    attachment, { ...attachment, page: 4 }, { ...attachment, page: 7 }, { hash, name: "Photo.jpg", source: "web" },
  ] });
  const turnId = response.json().result.turnId;
  await vi.waitFor(() => expect(host.fake.sinks.has(turnId)).toBe(true));
  const tool = host.fake.sinks.get(turnId)!.tool!;
  const call = (name: string, args: Record<string, unknown>) => tool({ name, actionId: cid(), args });
  expect(call("cite_pdf_page", { attachment: 2 })).toMatchObject({ ok: false, code: "source_unread" });
  expect(call("cite_pdf_page", { attachment: 1, lessonId: otherLesson, messageId: otherMessage })).toMatchObject({ ok: false });
  expect(call("cite_pdf_page", { attachment: 1, hash: foreign.hash })).toMatchObject({ ok: false });
  expect(call("cite_pdf_page", { attachment: 7 })).toMatchObject({ ok: false });
  expect(call("read_photo", { attachment: 4 })).toMatchObject({ ok: true });
  expect(call("cite_pdf_page", { attachment: 4 })).toMatchObject({ ok: false });
  vi.spyOn(AssetStore.prototype, "preview").mockRejectedValueOnce(new Error("Preview unavailable"));
  const unavailable = call("read_photo", { attachment: 1 });
  expect(unavailable.ok).toBe(true);
  if (unavailable.ok) await expect(unavailable.image).rejects.toThrow("Preview unavailable");
  expect(call("cite_pdf_page", { attachment: 1 })).toMatchObject({ ok: false, code: "source_unread" });
  vi.restoreAllMocks();
  for (const index of [1, 2, 3]) {
    const read = call("read_photo", { attachment: index });
    expect(call("cite_pdf_page", { attachment: index })).toMatchObject({ ok: false, code: "source_unread" });
    expect(read.ok && await read.image).toMatchObject({ mimeType: "image/jpeg" });
  }
  for (const index of [1, 3, 1]) expect(call("cite_pdf_page", { attachment: index })).toMatchObject({ ok: true });
  expect((await host.snapshot(lesson)).messages.every((message) => !message.pdfCitations)).toBe(true);
  host.fake.release(turnId);
  const reply = (await host.waitSettled(lesson)).messages.at(-1)!;
  expect(reply.pdfCitations).toEqual([2, 7].map((page) => ({ hash, page, name: attachment.name })));
  const listed = (await host.get(files(lesson))).json().assets as LessonAsset[];
  expect(listed.filter((item) => item.references.some((ref) => ref.id === reply.id)).map((item) => item.page)).toEqual([2, 7]);
  const saved = listed.find((item) => item.page === 7)!;
  const remove = await host.request("DELETE", files(lesson) + "/" + hash + "?page=7&confirmation=" + saved.confirmation, {
    headers: { origin: host.origin },
  });
  expect(remove.status).toBe(200);

  const { cookie, port } = host;
  await host.stop();
  host = await startHost(dir, { port, cookie });
  const snapshot = await host.snapshot(lesson);
  expectValid(lessonSnapshot, snapshot);
  expect(snapshot.messages.at(-1)).toEqual(reply);
  expect((await host.get("/api/v1/assets/" + hash)).status).toBe(200);
  const client = await host.connect();
  const frames = await client.subscribe(lesson, earlier.latestSequence);
  const completed = frames.find((frame) => frame.kind === "event" && frame.event.type === "turn.completed");
  expect(completed).toMatchObject({ event: { result: { message: reply } } });
  if (completed?.kind === "event") expectValid(lessonEvent, completed.event);
  await client.close();
});

it.each(["failure", "cancellation"])("discards staged citations after %s and on retry", async (reason) => {
  const host = await startHost(tempDir());
  host.fake.auto = false;
  const lesson = await host.createLesson();
  const { hash } = await upload(host);
  const sent = await send(host, lesson, { kind: "message.send", text: "Which idea is shown?", attachments: [
    { hash, page: 2, name: "Worksheet.pdf", source: "web" },
  ] });
  const turnId = sent.json().result.turnId;
  await vi.waitFor(() => expect(host.fake.sinks.has(turnId)).toBe(true));
  const sink = host.fake.sinks.get(turnId)!;
  const read = sink.tool!({ name: "read_photo", actionId: cid(), args: {} });
  expect(read.ok && await read.image).toMatchObject({ mimeType: "image/jpeg" });
  expect(sink.tool!({ name: "cite_pdf_page", actionId: cid(), args: { attachment: 1 } })).toMatchObject({ ok: true });
  if (reason === "failure") sink.error({ code: "provider_failure", message: "Try again", recoverable: true, recovery: "retry" });
  else await send(host, lesson, { kind: "turn.cancel", turnId });
  expect(sink.tool!({ name: "cite_pdf_page", actionId: cid(), args: { attachment: 1 } })).toMatchObject({ ok: false });
  await host.waitSettled(lesson);
  const retried = await send(host, lesson, { kind: "turn.retry", turnId });
  expect(retried.status, retried.text).toBe(200);
  const retryId = retried.json().result.turnId;
  await vi.waitFor(() => expect(host.fake.sinks.has(retryId)).toBe(true));
  expect(host.fake.sinks.get(retryId)!.tool!({ name: "cite_pdf_page", actionId: cid(), args: { attachment: 1 } }))
    .toMatchObject({ ok: false, code: "source_unread" });
  host.fake.release(retryId);
  expect((await host.waitSettled(lesson)).messages.at(-1)).not.toHaveProperty("pdfCitations");
});

it("requires a fresh page read after an automatic tutor handoff", async () => {
  const tutor = new RoutingFake(() => {});
  const host = await startHost(tempDir(), { adapter: "daex", tutor });
  const routing = { tutors: [{ modelId: "haiku", effort: null }, { modelId: "sonnet", effort: null }],
    consultant: null, auto: true, fallbackOnProviderFailure: false };
  expect((await host.request("PUT", "/api/v1/tutor/routing", { headers: { origin: host.origin }, body: routing })).status).toBe(200);
  const lesson = await host.createLesson();
  const { hash } = await upload(host);
  await send(host, lesson, { kind: "message.send", text: "Explain this page", attachments: [
    { hash, page: 3, name: "Worksheet.pdf", source: "web" },
  ] });
  await vi.waitFor(() => expect(tutor.sends).toHaveLength(1));
  const first = tutor.sends[0]!.sink;
  const cite = { name: "cite_pdf_page", actionId: cid(), args: { attachment: 1 } };
  const image = first.tool!({ name: "read_photo", actionId: cid(), args: {} });
  expect(image.ok && await image.image).toMatchObject({ mimeType: "image/jpeg" });
  expect(first.tool!(cite)).toMatchObject({ ok: true });
  first.error({ code: "rate_limited", message: "Limit", recoverable: true });
  await vi.waitFor(() => expect(tutor.sends).toHaveLength(2));
  const successor = tutor.sends[1]!;
  expect(first.tool!(cite)).toMatchObject({ ok: false, code: "turn_ended" });
  expect(successor.sink.tool!(cite)).toMatchObject({ ok: false, code: "source_unread" });
  successor.sink.completed("Successor reply", successor.model);
  expect((await host.waitSettled(lesson)).messages.at(-1)).not.toHaveProperty("pdfCitations");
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
  const lessonLink = "/?mac=1#/lessons/" + lesson;
  const landing = async (query: string) => (await host.get(path + query, { authorization })).headers.location;
  expect(await landing("&attempt=a%2B2%2F%23")).toBe("/?mac=1&attemptPreview=1#/lessons/" + lesson + "?attempt=a%2B2%2F%23");
  expect(await landing("&attempt=")).toBe(lessonLink);
  expect(await landing("&question=q%2B2%2F%23&version=2")).toBe(lessonLink + "?question=q%2B2%2F%23&version=2");
  const sourceLink = "/?mac=1&notebookSource=1#/lessons/" + lesson;
  expect(await landing("&message=source%2B2%2F%23&at=4")).toBe(sourceLink + "?message=source%2B2%2F%23&at=4");
  expect(await landing("&message=m&at=0")).toBe(sourceLink + "?message=m&at=0");
  for (const query of ["&message=m", "&message=m&at=", "&message=m&at=%20", "&message=m&at=-1", "&message=m&at=1.5", "&at=4"]) {
    expect(await landing(query)).toBe(lessonLink);
  }
  for (const query of ["&question=q", "&question=q&version=0", "&question=q&version=-1", "&question=q&version=1.5", "&question=q&version=two", "&question=&version=1", "&version=1"]) {
    expect(await landing(query)).toBe(lessonLink);
  }
  expect((await host.get("/auth/embedded?lesson=missing&question=q&version=1", { authorization })).status).toBe(404);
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
  expect(transcribed.objects.filter((object) => object.transcription)).toHaveLength(4);
  expect(transcribed.messages.at(-1)?.text).toContain("sample transcription");
});
