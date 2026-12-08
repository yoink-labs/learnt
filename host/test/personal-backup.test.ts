import { createHash } from "node:crypto";
import { cpSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it } from "vitest";
import { DemoAdapter, gpsIds } from "@learnt/bridge";
import { commonIntersections, createHostApi, filterBank, markBox, ringCircle, type LessonQuestions, type SaveCardResult } from "@learnt/protocol";
import { AssetStore } from "../src/assets.ts";
import { BankStore } from "../src/bank.ts";
import { CanvasStore, LEARNER } from "../src/canvas.ts";
import { dbPath } from "../src/config.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { updateLessonAsset } from "../src/lessonAssets.ts";
import { savePersonalBackup } from "../src/personalBackup.ts";
import { QuestionStore } from "../src/questions.ts";
import { Store } from "../src/store.ts";
import { cid, startHost, tempDir, type Running } from "./harness.ts";

function native(host: Running) {
  const token = host.host.auth.redeemNativeLaunch(host.host.auth.issueBootstrap("native"))!.token;
  return createHostApi({ baseUrl: host.origin, headers: () => ({ authorization: `Bearer ${token}` }) });
}

function command(host: Running, lessonId: string, body: Record<string, unknown>) {
  return host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), ...body });
}

async function commit(host: Running, lessonId: string, body: Record<string, unknown>) {
  const result = await command(host, lessonId, body);
  expect(result.status, result.text).toBe(200);
  return result.json().result;
}

it("restores the original card diagram, saved notebook and historical image in an independent, credential-free host", async () => {
  const source = tempDir();
  const live = await startHost(source, { tutor: new DemoAdapter(0) });
  const api = native(live);
  const lesson = await live.createLesson("How GPS finds you");
  const trustedDevice = live.host.devices.create("Original phone");
  const browserHash = createHash("sha256").update(live.cookie!).digest("hex");
  const deviceHash = createHash("sha256").update(trustedDevice.token).digest("hex");
  writeFileSync(join(source, "provider-credentials.json"), "test credential");
  writeFileSync(join(source, "offline-practice.json"), "test cache");

  const bytes = await sharp({ create: { width: 50, height: 35, channels: 3, background: "#336688" } }).png().toBuffer();
  const upload = await fetch(live.origin + "/api/v1/assets", {
    method: "POST", headers: { "content-type": "image/png", origin: live.origin, cookie: "learnt_session=" + live.cookie },
    body: new Uint8Array(bytes),
  });
  expect(upload.status).toBe(200);
  const { hash } = await upload.json() as { hash: string };
  await commit(live, lesson, { kind: "object.create", objectId: "reference", object: {
    kind: "image", assetHash: hash, x: 560, y: 90, width: 50, height: 35,
  } });

  expect((await live.send(lesson, "How does GPS find my position?")).status).toBe(200);
  const initial = await live.waitSettled(lesson);
  const ids = gpsIds(lesson);
  const ring = initial.objects.find(({ id }) => id === ids.ring("a"))!;
  const otherRing = initial.objects.find(({ id }) => id === ids.ring("b"))!;
  const marks = [];
  for (const p of commonIntersections([ring, otherRing].map(ringCircle))) {
    marks.push((await commit(live, lesson, { kind: "object.create", object: { kind: "mark", ...markBox(p), text: "" } })).object.id);
  }
  const { questions } = (await live.get(`/api/v1/lessons/${lesson}/questions`)).json() as LessonQuestions;
  const step = questions.find(({ question }) => question.id === ids.step("ab"))!.question;
  const { attempt } = await commit(live, lesson, {
    kind: "question.submit", questionId: step.id, questionVersion: step.version, markIds: marks,
  });
  expect(attempt.result.correct).toBe(true);
  const { card } = await commit(live, lesson, { kind: "card.save", questionId: step.id });
  const frozen = await api.revisitCard(lesson, card.id);
  expect(frozen.firstAttempt).toEqual(attempt);
  expect(frozen.objects).toEqual(expect.arrayContaining([expect.objectContaining({ id: "reference", assetHash: hash })]));

  await commit(live, lesson, { kind: "object.update", objectId: ring.id, expectedRevision: ring.revision, patch: { x: ring.x + 90 } });
  await commit(live, lesson, { kind: "object.delete", objectId: "reference", expectedRevision: 1 });
  const { page } = await commit(live, lesson, { kind: "notebook.compose", pageId: "gps-notes", title: "GPS field notes",
    blocks: [{ kind: "passage", id: "updated-ring", text: "The latest ring is farther east." }] });
  await api.saveReading(lesson, { clientId: "macos", draft: "My next question", draftAt: Date.now() });
  const { view } = await api.saveCanvasView(lesson, "macos", {
    viewport: { x: 40, y: -20, zoom: 1.25 }, selectedQuestionId: step.id, selectedObjectId: ring.id, split: 0.4,
  });
  const caption = "Field sketch of the receiver";
  await api.captionAsset(lesson, hash, caption);
  const snapshot = await api.snapshot(lesson);
  const notebook = await api.notebookRevision(lesson, page.id, page.revision);
  const backup = join(tempDir(), "GPS library.learntbackup");

  expect((await live.post("/api/v1/library/personal-backup/save", { path: backup })).status).toBe(403);
  expect((await live.request("POST", "/api/v1/library/personal-backup/save", {
    body: { path: backup }, headers: { authorization: `Bearer ${trustedDevice.token}` },
  })).status).toBe(403);
  const saved = await api.savePersonalBackup(backup);
  expect(saved).toMatchObject({ title: "GPS library", path: backup, lessonCount: 1 });
  expect(readdirSync(backup).sort()).toEqual(["assets", "library.sqlite3", "manifest.json"]);
  const database = readFileSync(join(backup, "library.sqlite3"));
  expect(database.includes(browserHash)).toBe(false);
  expect(database.includes(deviceHash)).toBe(false);
  expect(database.includes(live.host.devices.hostId)).toBe(false);
  await expect(api.savePersonalBackup(backup)).rejects.toThrow("already exists");

  await live.createLesson("Created after backup");
  const { preview } = await api.previewPersonalBackup(backup);
  expect(preview).toEqual({
    title: saved.title, lessonCount: 1, createdAt: saved.createdAt, fingerprint: saved.fingerprint,
  });
  expect(readdirSync(join(source, "restored-libraries"))).toEqual([]);
  const { dataDir } = await api.restorePersonalBackup(backup, preview.fingerprint);
  expect((await api.restoredLibraries()).libraries).toMatchObject([{ title: saved.title, dataDir }]);
  const restored = await startHost(dataDir, { signedIn: false });
  const restoredApi = native(restored);
  expect(restored.host.devices.hostId).not.toBe(live.host.devices.hostId);
  expect(restored.host.auth.validSession(live.cookie)).toBe(false);
  expect(restored.host.devices.authenticate(trustedDevice.token)).toBeNull();
  expect(live.host.auth.validSession(live.cookie)).toBe(true);
  expect(live.host.devices.authenticate(trustedDevice.token)).toBe(trustedDevice.deviceId);
  expect((await restoredApi.lessons()).lessons.map(({ title }) => title)).toEqual(["How GPS finds you"]);
  expect((await restoredApi.snapshot(lesson)).objects).toEqual(snapshot.objects);
  expect(await restoredApi.revisitCard(lesson, card.id)).toEqual(frozen);
  expect(await restoredApi.notebookRevision(lesson, page.id, page.revision)).toEqual(notebook);
  expect((await restoredApi.reading(lesson, "macos")).draft).toBe("My next question");
  expect((await restoredApi.canvasView(lesson, "macos")).view).toEqual(view);
  expect((await restoredApi.lessonAssets(lesson)).assets).toMatchObject([{ hash, caption }]);
  expect((await restoredApi.search("field sketch")).results).toContainEqual(expect.objectContaining({ kind: "asset", lessonId: lesson }));
  const restoredBytes = await restored.request("GET", `/api/v1/assets/${hash}`, {
    headers: { authorization: `Bearer ${restored.host.auth.redeemNativeLaunch(restored.host.auth.issueBootstrap("native"))!.token}` },
  });
  expect(restoredBytes.status).toBe(200);
  expect(readFileSync(join(dataDir, "assets", hash))).toEqual(readFileSync(join(source, "assets", hash)));
});

it.each([
  { version: 58, pending: ["0059_asset_captions.sql", "0060_bank_objective_lesson.sql", "0061_remote_devices.sql"] },
  { version: 59, pending: ["0060_bank_objective_lesson.sql", "0061_remote_devices.sql"] },
])("upgrades a populated $version library directly and from its personal backup", async ({ version, pending }) => {
  const dataDir = tempDir();
  const db = new Database(dbPath({ dataDir }));
  const lessonTitle = "Reliable retries";
  const ownerTitle = "Platform interview";
  const linkedTitle = "Payments certification";
  const caption = version === 59 ? "Payment sequence sketch" : "";
  const prompt = "How many charges succeed?";
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336688" } }).png().toBuffer();
  let lessonId: string;
  let cardId: string;
  let hash: string;
  try {
    db.migrate(MIGRATIONS.filter(([name]) => Number(name.slice(0, 4)) <= version));
    const store = new Store(db);
    const canvas = new CanvasStore(store);
    const questions = new QuestionStore(store, canvas);
    const bank = new BankStore(store, canvas);
    const owner = store.createLesson(cid(), ownerTitle).receipt.lessonId;
    const linked = store.createLesson(cid(), linkedTitle).receipt.lessonId;
    lessonId = store.createLesson(cid(), lessonTitle).receipt.lessonId;
    const { messageId, turnId } = store.sendMessage(lessonId, {
      commandId: cid(), kind: "message.send", text: "Show me how to retry a payment safely.",
    }).receipt.result as { messageId: string; turnId: string };
    ({ hash } = await new AssetStore(db, dataDir).import(bytes));
    db.write(() => {
      for (const [id, title] of [[owner, ownerTitle], [linked, linkedTitle]] as const) {
        db.run("INSERT INTO study_goals (lesson_id, target_json) VALUES (?, ?)", id, JSON.stringify({ title }));
      }
      db.run("INSERT INTO study_sessions (goal_id, activity_id, lesson_id, first_message_id) VALUES (?, 'retries', ?, ?)",
        owner, lessonId, messageId);
      db.run("INSERT INTO study_objective_links (goal_id, activity_id, owner_id, owner_activity_id, lesson_id) VALUES (?, 'charges', ?, 'retries', ?)",
        linked, owner, lessonId);
      db.run("INSERT INTO lesson_assets (lesson_id, asset_hash, name, source, added_at) VALUES (?, ?, 'Payment sketch', 'web', 'now')",
        lessonId, hash);
    });
    if (caption) updateLessonAsset(store, lessonId, hash, 0, { caption });
    const questionId = "payment-retry";
    questions.apply(lessonId, {
      kind: "question.open", commandId: cid(), questionId, prompt, criteria: { kind: "numeric", value: 1, tolerance: 0 },
    }, { author: "tutor", turnId });
    store.completeTurn(turnId, prompt, "demo");
    questions.apply(lessonId, {
      kind: "question.submit", commandId: cid(), questionId, questionVersion: 1, answer: "1",
    }, LEARNER);
    const saved = bank.apply(lessonId, { kind: "card.save", commandId: cid(), questionId }, LEARNER);
    cardId = (saved.receipt.result as unknown as SaveCardResult).card.id;
  } finally {
    db.close();
  }

  const path = join(tempDir(), "Payment practice.learntbackup");
  const saved = await savePersonalBackup({ dataDir }, path);
  const upgrade = new Database(dbPath({ dataDir }));
  try {
    expect(upgrade.migrate()).toEqual(pending);
    expect(upgrade.migrate()).toEqual([]);
  } finally {
    upgrade.close();
  }

  const active = await startHost(dataDir);
  const { dataDir: restoredDir } = await native(active).restorePersonalBackup(path, saved.fingerprint);
  const restored = await startHost(restoredDir, { signedIn: false });
  expect(readFileSync(join(restoredDir, "assets", hash))).toEqual(bytes);
  for (const host of [active, restored]) {
    const api = native(host);
    expect(host.host.db.all("SELECT version, name FROM schema_migrations WHERE version IN (59, 60) ORDER BY version")).toEqual([
      { version: 59, name: "0059_asset_captions.sql" }, { version: 60, name: "0060_bank_objective_lesson.sql" },
    ]);
    const { cards } = await api.bank();
    for (const title of [ownerTitle, linkedTitle]) {
      expect(filterBank(cards, title).map(({ card }) => card.id)).toEqual([cardId]);
    }
    expect(await api.revisitCard(lessonId, cardId)).toMatchObject({ question: { prompt }, firstAttempt: { answer: "1" } });
    expect((await api.search(lessonTitle)).results).toContainEqual(expect.objectContaining({ kind: "lesson", lessonId }));
    expect((await api.lessonAssets(lessonId)).assets).toMatchObject([{ hash, caption }]);
    if (!caption) await api.captionAsset(lessonId, hash, "Payment sequence sketch");
    expect((await api.search("payment sequence")).results).toContainEqual(expect.objectContaining({ kind: "asset", lessonId }));
    expect(host.host.db.all("PRAGMA foreign_key_check")).toEqual([]);
  }
});

it.each([
  { prior: "fresh library", migrations: MIGRATIONS },
  { prior: "library with 0047 ahead of 0046 and 0053", migrations: MIGRATIONS.filter(([name]) => name < "0046" || name === "0047_lesson_glossary.sql") },
  {
    prior: "library with 0046 and 0053 ahead of 0047",
    migrations: MIGRATIONS.filter(([name]) => name < "0047" || name === "0053_package_uninstall.sql"),
  },
])("restores glossary, draft selection, and tool history from a $prior", async ({ migrations }) => {
  const dataDir = tempDir();
  const db = new Database(dbPath({ dataDir }));
  db.migrate(migrations);
  const store = new Store(db);
  const { lessonId } = store.createLesson(cid(), "Reliable retries").receipt;
  const { result } = store.sendMessage(lessonId, {
    commandId: cid(), kind: "message.send", text: "What is a retry?",
  }).receipt;
  db.run("INSERT INTO package_events (command_id, kind, package_id, version, installed_at) VALUES (?, 'capability', ?, ?, ?)",
    "install", "retry-tool", "1.0.0", "2026-01-01T00:00:00Z");
  if (!migrations.some(([name]) => name === "0047_lesson_glossary.sql")) db.migrate();
  const entry = { term: "Retry", definition: "A retry repeats an operation.", example: "Send the request again." };
  store.completeTurn(String(result.turnId), `${entry.definition} ${entry.example}`, "demo", { glossary: [entry] });
  db.close();

  const live = await startHost(dataDir);
  const api = native(live);
  const draft = "Try again";
  const draftSelection = { start: 4, end: 9 };
  await api.saveReading(lessonId, { clientId: "macos", draft, draftSelection, draftAt: Date.now() });
  expect(live.host.db.get("SELECT uninstalled_at FROM package_events WHERE command_id = 'install'")).toEqual({ uninstalled_at: null });
  const uninstalledAt = "2026-01-02T00:00:00Z";
  live.host.db.run("UPDATE package_events SET uninstalled_at = ? WHERE command_id = 'install'", uninstalledAt);
  const path = join(tempDir(), "Retries.learntbackup");
  const saved = await api.savePersonalBackup(path);
  const restored = await api.restorePersonalBackup(path, saved.fingerprint);
  const restoredHost = await startHost(restored.dataDir, { signedIn: false });
  const restoredApi = native(restoredHost);
  expect((await restoredApi.snapshot(lessonId)).messages.at(-1)?.glossary).toEqual([entry]);
  expect(await restoredApi.reading(lessonId, "macos")).toMatchObject({ draft, draftSelection });
  expect(restoredHost.host.db.get("SELECT package_id, installed_at, uninstalled_at FROM package_events WHERE command_id = 'install'"))
    .toEqual({ package_id: "retry-tool", installed_at: "2026-01-01T00:00:00Z", uninstalled_at: uninstalledAt });
});

it("rejects blank backup names before creating an archive and opens a valid name", async () => {
  const live = await startHost(tempDir());
  const api = native(live);
  const destination = tempDir();

  await expect(api.savePersonalBackup(join(destination, "   .learntbackup"))).rejects.toThrow("nonblank backup name");
  expect(readdirSync(destination)).toEqual([]);

  const path = join(destination, "GPS notes.learntbackup");
  const { path: savedPath, ...saved } = await api.savePersonalBackup(path);
  const { preview } = await api.previewPersonalBackup(path);
  const restored = await api.restorePersonalBackup(path, preview.fingerprint);

  expect(savedPath).toBe(path);
  expect(preview).toEqual(saved);
  expect(restored.preview).toEqual(saved);
  expect(readdirSync(restored.dataDir)).toContain("library.sqlite3");
});

it("diagnoses missing assets, changed previews and corrupt databases while the active library stays writable", async () => {
  const source = tempDir();
  const live = await startHost(source);
  const api = native(live);
  const lesson = await live.createLesson("Active work");
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#334455" } }).png().toBuffer();
  const upload = await fetch(live.origin + "/api/v1/assets", {
    method: "POST", headers: { "content-type": "image/png", origin: live.origin, cookie: "learnt_session=" + live.cookie },
    body: new Uint8Array(bytes),
  });
  expect(upload.status).toBe(200);
  const { hash } = await upload.json() as { hash: string };
  await commit(live, lesson, { kind: "object.create", objectId: "image", object: {
    kind: "image", assetHash: hash, x: 0, y: 0, width: 8, height: 8,
  } });
  const backup = join(tempDir(), "Good.learntbackup");
  const saved = await api.savePersonalBackup(backup);
  const broken = join(tempDir(), "Broken.learntbackup");
  cpSync(backup, broken, { recursive: true });
  const asset = join(broken, "assets", hash);
  rmSync(asset);
  await expect(api.previewPersonalBackup(broken)).rejects.toThrow(hash);
  symlinkSync(join(backup, "assets", hash), asset);
  await expect(api.restorePersonalBackup(broken, saved.fingerprint)).rejects.toThrow(hash);
  rmSync(asset);
  writeFileSync(asset, "corrupt");
  await expect(api.previewPersonalBackup(broken)).rejects.toThrow("Checksum mismatch");
  writeFileSync(join(broken, "library.sqlite3"), "not sqlite");
  await expect(api.previewPersonalBackup(broken)).rejects.toThrow("database");
  const manifestPath = join(broken, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.databaseHash = createHash("sha256").update("not sqlite").digest("hex");
  writeFileSync(manifestPath, JSON.stringify(manifest));
  await expect(api.previewPersonalBackup(broken)).rejects.toThrow("database is damaged");
  await expect(api.restorePersonalBackup(broken, saved.fingerprint)).rejects.toThrow("changed since you previewed");
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, version: 99 }));
  await expect(api.previewPersonalBackup(broken)).rejects.toThrow("different version");
  rmSync(manifestPath);
  await expect(api.previewPersonalBackup(broken)).rejects.toThrow("manifest");
  expect(readdirSync(join(source, "restored-libraries"))).toEqual([]);
  await live.createLesson("Still writable");
  expect((await api.lessons()).lessons).toHaveLength(2);
});
