import { readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LibraryAsset, LibraryData, SavedPersonalBackup } from "@learnt/protocol";
import type { Database } from "./db.ts";
import { dbPath } from "./config.ts";
import { packAssetHashes } from "./backup.ts";

export function libraryData(db: Database, location: string): LibraryData {
  const dbFile = dbPath({ dataDir: location });
  const fileSize = (file: string) => statSync(file, { throwIfNoEntry: false })?.size ?? 0;

  return db.read(() => {
    // A removed lesson membership can still have immutable canvas references or chat attachments.
    const assets = new Map<string, LibraryAsset>();
    for (const row of db.all(`SELECT a.hash, a.mime, a.size, (
      SELECT la.name FROM lesson_assets la WHERE la.asset_hash = a.hash
      ORDER BY la.removed_at IS NULL DESC, la.added_at DESC, la.lesson_id, la.page LIMIT 1
    ) AS name FROM assets a ORDER BY a.size DESC, a.hash`)) {
      const hash = String(row.hash);
      assets.set(hash, {
        hash, name: String(row.name ?? `Asset ${hash.slice(0, 12)}`), mime: String(row.mime),
        size: Number(row.size), lessons: [], references: 0,
      });
    }
    for (const row of db.all(`WITH refs AS (
      SELECT asset_hash AS hash, lesson_id FROM lesson_assets WHERE removed_at IS NULL
      UNION ALL SELECT asset_hash, lesson_id FROM object_revisions WHERE asset_hash IS NOT NULL
      UNION ALL SELECT json_extract(a.value, '$.hash'), m.lesson_id
        FROM messages m, json_each(m.attachments_json) a
    )
    SELECT refs.hash, l.id, l.title, COUNT(*) AS refs FROM refs
      JOIN lessons l ON l.id = refs.lesson_id GROUP BY refs.hash, l.id ORDER BY l.title, l.id`)) {
      const asset = assets.get(String(row.hash));
      if (!asset) continue;
      asset.lessons.push({ id: String(row.id), title: String(row.title) });
      asset.references += Number(row.refs);
    }
    for (const { asset_hash } of db.all(packAssetHashes)) {
      const asset = assets.get(String(asset_hash));
      if (asset) asset.references++;
    }
    let imageBytes = 0;
    let otherAssetBytes = 0;
    for (const asset of assets.values()) {
      if (asset.mime.startsWith("image/")) imageBytes += asset.size;
      else otherAssetBytes += asset.size;
    }
    return {
      lastBackup: lastBackup(location),
      location, assets: [...assets.values()], imageBytes, otherAssetBytes,
      databaseBytes: fileSize(dbFile) + fileSize(dbFile + "-wal") + fileSize(dbFile + "-shm"),
    };
  });
}

const backupStatusFile = "last-personal-backup.json";

export function recordLibraryBackup(location: string, result: SavedPersonalBackup) {
  const path = join(location, backupStatusFile);
  const assetsDir = join(result.path, "assets");
  const assets = statSync(assetsDir, { throwIfNoEntry: false })
    ? readdirSync(assetsDir).map((name) => join(assetsDir, name))
    : [];
  const size = [join(result.path, "library.sqlite3"), join(result.path, "manifest.json"), ...assets]
    .reduce((sum, file) => sum + (statSync(file, { throwIfNoEntry: false })?.size ?? 0), 0);
  const data = { title: result.title, createdAt: result.createdAt, size };
  writeFileSync(path + ".tmp", JSON.stringify(data), { mode: 0o600 });
  renameSync(path + ".tmp", path);
}

function lastBackup(location: string): LibraryData["lastBackup"] {
  try {
    const info = JSON.parse(readFileSync(join(location, backupStatusFile), "utf8")) as Partial<NonNullable<LibraryData["lastBackup"]>>;
    if (typeof info?.title === "string" && typeof info.createdAt === "string" &&
        Number.isFinite(Date.parse(info.createdAt)) && typeof info.size === "number" && info.size >= 0) {
      return { title: info.title, createdAt: info.createdAt, size: info.size };
    }
  } catch { /* A library can have no saved backup, or an older version can have made one elsewhere. */ }
  return null;
}
