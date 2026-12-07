import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import type { PersonalBackupPreview, RestoredLibrary, SavedPersonalBackup } from "@learnt/protocol";
import { backupLibrary, packAssetHashes } from "./backup.ts";
import { dbPath, type Settings } from "./config.ts";
import { Database, MIGRATIONS } from "./db.ts";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const EXTENSION = ".learntbackup";
const MANIFEST = "manifest.json";
const DATABASE = "library.sqlite3";
const RESTORED = "restored-library.json";
const SHA256 = /^[a-f0-9]{64}$/;

interface Manifest {
  format: "learnt-personal-backup";
  version: 1;
  title: string;
  createdAt: string;
  databaseHash: string;
}

export class PersonalBackupError extends Error {}

function directory(path: string, message: string): void {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry?.isDirectory()) throw new PersonalBackupError(message);
}

async function regularFile(path: string) {
  // O_NONBLOCK keeps a substituted FIFO from blocking the host.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error("Not a regular file");
    return file;
  } catch (err) {
    await file.close();
    throw err;
  }
}

async function smallJson(path: string): Promise<unknown> {
  const file = await regularFile(path);
  try {
    const bytes = Buffer.alloc(4097);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 4096) throw new Error("Metadata too large");
    return JSON.parse(bytes.toString("utf8", 0, bytesRead));
  } finally {
    await file.close();
  }
}

function validTitle(title: unknown): title is string {
  return typeof title === "string" && title.length <= 255 && title.trim().length > 0;
}

async function readManifest(path: string): Promise<Manifest> {
  try {
    const data = await smallJson(path);
    if (typeof data === "object" && data !== null) {
      const { format, version, title, createdAt, databaseHash } = data as Partial<Manifest>;
      if (format === "learnt-personal-backup" && version !== 1) {
        throw new PersonalBackupError("This personal backup format requires a different version of learnt.");
      }
      if (format === "learnt-personal-backup" && version === 1 &&
          validTitle(title) &&
          typeof createdAt === "string" && Number.isFinite(Date.parse(createdAt)) &&
          typeof databaseHash === "string" && SHA256.test(databaseHash)) {
        return { format, version, title, createdAt, databaseHash };
      }
    }
  } catch (err) {
    if (err instanceof PersonalBackupError) throw err;
  }
  throw new PersonalBackupError("The personal backup manifest is missing or damaged.");
}

/** Hash exactly the bytes read or copied. No archive-supplied path is ever extracted. */
async function fingerprint(path: string, destination?: string): Promise<{ hash: string; size: number }> {
  const source = await regularFile(path);
  const digest = createHash("sha256");
  let size = 0;
  let target: Awaited<ReturnType<typeof open>> | undefined;
  try {
    if (destination) target = await open(destination, "wx", 0o600);
    const buffer = Buffer.allocUnsafe(256 * 1024);
    for (;;) {
      const { bytesRead } = await source.read(buffer);
      if (!bytesRead) break;
      const bytes = buffer.subarray(0, bytesRead);
      digest.update(bytes);
      size += bytesRead;
      if (target) await target.writeFile(bytes);
    }
    await target?.sync();
    return { hash: digest.digest("hex"), size };
  } finally {
    await Promise.all([source.close(), target?.close()]);
  }
}

const schemaSql = "SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name";
const knownSchemas = new Map<string, string>();

function validateSchema(db: InstanceType<typeof DatabaseSync>): void {
  const rows = db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all();
  const names = new Set(rows.map(({ name }) => name));
  const migrations = MIGRATIONS.filter(([name]) => names.has(name));
  if (migrations.length !== rows.length || !names.has("0024_devices.sql") ||
      rows.some(({ name, version }) => typeof name !== "string" || Number(name.slice(0, 4)) !== version)) {
    throw new PersonalBackupError("The backup uses an incompatible library schema. Open it with a compatible version of learnt.");
  }
  const key = migrations.map(([name]) => name).join(",");
  let expected = knownSchemas.get(key);
  if (!expected) {
    const reference = new Database(":memory:");
    try {
      reference.migrate(migrations);
      expected = JSON.stringify(reference.all(schemaSql));
      // Older releases have different migrations. Cache only this build's schema.
      if (migrations.length === MIGRATIONS.length) knownSchemas.set(key, expected);
    } finally {
      reference.close();
    }
  }
  if (JSON.stringify(db.prepare(schemaSql).all()) !== expected) {
    throw new PersonalBackupError("The backup library schema is missing or has unexpected tables, columns or indexes.");
  }
}

function inspectDatabase(path: string) {
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec("PRAGMA trusted_schema = OFF");
      validateSchema(db);
      if (db.prepare("PRAGMA integrity_check(1)").get()?.integrity_check !== "ok" ||
          db.prepare("PRAGMA foreign_key_check").get()) throw new Error("SQLite integrity check failed");
      if (!db.prepare("SELECT 1 FROM host_identity WHERE id = 1").get()) {
        throw new PersonalBackupError("The backup database is missing its library identity.");
      }
      if (db.prepare("SELECT 1 FROM sessions UNION ALL SELECT 1 FROM devices LIMIT 1").get()) {
        throw new PersonalBackupError("The archive contains sign-in or pairing records and cannot be opened as a personal backup.");
      }
      const lessonCount = Number(db.prepare("SELECT count(*) AS total FROM lessons").get()?.total);
      const packs = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'installed_packages'").get();
      const hashes = "SELECT asset_hash FROM object_revisions WHERE asset_hash IS NOT NULL UNION SELECT asset_hash FROM lesson_assets"
        + (packs ? ` UNION ${packAssetHashes}` : "");
      const assets = db.prepare(`SELECT asset_hash AS hash, size FROM (${hashes}) LEFT JOIN assets ON assets.hash = asset_hash ORDER BY asset_hash`).all();
      return { lessonCount, assets };
    } finally {
      db.close();
    }
  } catch (err) {
    if (err instanceof PersonalBackupError) throw err;
    throw new PersonalBackupError("The backup library database is damaged or uses an incompatible schema.");
  }
}

function resetIdentity(db: InstanceType<typeof DatabaseSync>): void {
  db.prepare("UPDATE host_identity SET host_id = ?, created_at = ? WHERE id = 1")
    .run("host_" + randomBytes(16).toString("hex"), new Date().toISOString());
}

/** Called by the running host, which already owns the library writer lock. */
export async function savePersonalBackup(settings: Pick<Settings, "dataDir">, path: string): Promise<SavedPersonalBackup> {
  const title = basename(path, EXTENSION);
  if (!validTitle(title)) {
    throw new PersonalBackupError("Choose a nonblank backup name of up to 255 characters.");
  }
  if (lstatSync(path, { throwIfNoEntry: false })) {
    throw new PersonalBackupError("A file or folder already exists at that destination. Choose a new name.");
  }
  let staging: string | undefined;
  let reserved = false;
  try {
    staging = mkdtempSync(join(dirname(path), ".learnt-backup-"));
    const snapshot = join(staging, "snapshot");
    const createdAt = new Date().toISOString();
    await backupLibrary(settings, snapshot);
    const db = new DatabaseSync(dbPath({ dataDir: snapshot }));
    try {
      db.exec("DELETE FROM devices");
      resetIdentity(db);
      // Remove credential digests from freed pages as well as from the logical tables.
      db.exec("VACUUM");
    } finally {
      db.close();
    }
    const { lessonCount } = inspectDatabase(join(snapshot, DATABASE));
    const { hash: databaseHash } = await fingerprint(join(snapshot, DATABASE));
    const manifest: Manifest = {
      format: "learnt-personal-backup",
      version: 1,
      title,
      createdAt,
      databaseHash,
    };
    writeFileSync(join(snapshot, MANIFEST), JSON.stringify(manifest), { mode: 0o600, flush: true });
    // Reserve the name exclusively. Publish the manifest last so an interrupted
    // save can only be opened after all required files have arrived.
    mkdirSync(path, { mode: 0o700 });
    reserved = true;
    renameSync(join(snapshot, DATABASE), join(path, DATABASE));
    if (lstatSync(join(snapshot, "assets"), { throwIfNoEntry: false })) {
      renameSync(join(snapshot, "assets"), join(path, "assets"));
    }
    renameSync(join(snapshot, MANIFEST), join(path, MANIFEST));
    return { ...preview(manifest, lessonCount), path };
  } catch (err) {
    if (reserved) rmSync(path, { recursive: true, force: true });
    if (err instanceof PersonalBackupError) throw err;
    const message = (err as NodeJS.ErrnoException).code === "EEXIST"
      ? "A file or folder already exists at that destination. Choose a new name."
      : `Could not save the backup. ${err instanceof Error ? err.message : "Check storage and library access."}`;
    throw new PersonalBackupError(message);
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true });
  }
}

function preview(manifest: Manifest, lessonCount: number): PersonalBackupPreview {
  return {
    title: manifest.title,
    createdAt: manifest.createdAt,
    lessonCount,
    fingerprint: createHash("sha256").update(JSON.stringify(manifest)).digest("hex"),
  };
}

/** Both preview and restore examine private copies. The confirmation is tied
 * to the exact manifest and database hash the learner previewed. */
export async function openPersonalBackup(
  settings: Pick<Settings, "dataDir">, path: string, confirmed?: string,
): Promise<{ preview: PersonalBackupPreview; dataDir?: string }> {
  directory(path, "Choose a learnt personal backup package.");
  const root = realpathSync(path);
  const manifest = await readManifest(join(root, MANIFEST));
  const selected = preview(manifest, 0);
  if (confirmed !== undefined && confirmed !== selected.fingerprint) {
    throw new PersonalBackupError("The backup changed since you previewed it. Select it again to review the new copy.");
  }
  const libraries = join(settings.dataDir, "restored-libraries");
  mkdirSync(libraries, { recursive: true, mode: 0o700 });
  directory(libraries, "The restored libraries folder cannot be opened safely.");
  const staging = mkdtempSync(join(libraries, ".checking-"));
  try {
    const target = join(staging, DATABASE);
    const database = await fingerprint(join(root, DATABASE), target).catch(() => null);
    if (database?.hash !== manifest.databaseHash) {
      throw new PersonalBackupError("The backup library database is missing, unreadable or has a checksum mismatch.");
    }
    const { lessonCount, assets } = inspectDatabase(target);
    const targetAssets = join(staging, "assets");
    if (assets.length) mkdirSync(targetAssets, { mode: 0o700 });
    for (const { hash, size } of assets) {
      if (typeof hash !== "string" || !SHA256.test(hash) || typeof size !== "number" || size <= 0) {
        throw new PersonalBackupError(`Invalid library reference for asset ${String(hash)}.`);
      }
      directory(join(root, "assets"), `Missing backup asset ${hash}.`);
      const copy = await fingerprint(join(root, "assets", hash), join(targetAssets, hash)).catch(() => null);
      if (!copy) throw new PersonalBackupError(`Missing or unreadable backup asset ${hash}.`);
      if (copy.size !== size || copy.hash !== hash) throw new PersonalBackupError(`Checksum mismatch for backup asset ${hash}.`);
    }
    const details = { ...selected, lessonCount };
    if (confirmed === undefined) return { preview: details };
    const db = new DatabaseSync(target);
    try {
      resetIdentity(db);
    } finally {
      db.close();
    }
    const dataDir = join(libraries, randomUUID());
    writeFileSync(join(staging, RESTORED), JSON.stringify({ title: details.title, restoredAt: new Date().toISOString() }),
      { mode: 0o600, flush: true });
    renameSync(staging, dataDir);
    return { preview: details, dataDir };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export async function restoredLibraries(settings: Pick<Settings, "dataDir">): Promise<RestoredLibrary[]> {
  const root = join(settings.dataDir, "restored-libraries");
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
  const libraries: RestoredLibrary[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue;
    const dataDir = join(root, entry.name);
    if (!lstatSync(join(dataDir, DATABASE), { throwIfNoEntry: false })?.isFile()) continue;
    const metadata = await smallJson(join(dataDir, RESTORED)).catch(() => null) as Partial<RestoredLibrary> | null;
    if (metadata && typeof metadata.title === "string" && typeof metadata.restoredAt === "string") {
      libraries.push({ title: metadata.title, restoredAt: metadata.restoredAt, dataDir });
    }
  }
  return libraries.sort((a, b) => b.restoredAt.localeCompare(a.restoredAt));
}
