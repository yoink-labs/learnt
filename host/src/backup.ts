import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { hashImage } from "./assets.ts";
import { dbPath, type Settings } from "./config.ts";

const { DatabaseSync, backup } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export const packAssetHashes = `SELECT json_extract(file.value, '$.hash') AS asset_hash
  FROM installed_packages p, json_each(p.manifest_json, '$.assets') file WHERE p.kind = 'lesson-pack'`;

/** Snapshot the live SQLite library, then resolve asset references from that
 * snapshot. An image file is immutable and retained by every referencing
 * revision, so later host commits cannot change the bytes being copied. */
export async function backupLibrary(settings: Pick<Settings, "dataDir">, destination: string): Promise<void> {
  const source = new DatabaseSync(dbPath(settings), { readOnly: true, timeout: 5000 });
  let created = false;
  try {
    // Refuse an existing destination so failure cleanup touches only this run.
    mkdirSync(destination, { mode: 0o700 });
    created = true;
    const targetPath = join(destination, "library.sqlite3");
    await backup(source, targetPath);
    const snapshot = new DatabaseSync(targetPath);
    try {
      if (snapshot.prepare("PRAGMA foreign_key_check").get()) {
        throw new Error("Backup contains a missing library reference.");
      }
      snapshot.exec("DELETE FROM sessions; PRAGMA journal_mode = DELETE");
      // The table is present in photo-aware libraries. Older libraries have no photo refs.
      const column = snapshot.prepare("SELECT 1 FROM pragma_table_xinfo('object_revisions') WHERE name = 'asset_hash'").get();
      if (!column) return;
      const membership = snapshot.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'lesson_assets'").get();
      const packs = snapshot.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'installed_packages'").get();
      const hashes = "SELECT asset_hash FROM object_revisions WHERE asset_hash IS NOT NULL"
        + (membership ? " UNION SELECT asset_hash FROM lesson_assets" : "")
        + (packs ? ` UNION ${packAssetHashes}` : "");
      const assets = snapshot.prepare(`SELECT asset_hash AS hash, size FROM (${hashes}) LEFT JOIN assets ON hash = asset_hash`).all();
      snapshot.exec(`DELETE FROM assets WHERE hash NOT IN (${hashes})`);
      if (!assets.length) return;
      const directory = join(destination, "assets");
      mkdirSync(directory, { mode: 0o700 });
      for (const { hash, size } of assets) {
        if (typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid asset hash in library.");
        const target = join(directory, hash);
        copyFileSync(join(settings.dataDir, "assets", hash), target);
        const bytes = readFileSync(target);
        if (bytes.length !== size || hashImage(bytes) !== hash) throw new Error("Asset checksum mismatch: " + hash);
      }
    } finally {
      snapshot.close();
    }
  } catch (error) {
    if (created) rmSync(destination, { recursive: true, force: true });
    throw error;
  } finally {
    source.close();
  }
}
