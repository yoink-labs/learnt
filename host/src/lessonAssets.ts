import { type AssetReference, type Attachment, type ImageAsset, type LessonAsset } from "@learnt/protocol";
import { type Database, type Row, utcnow } from "./db.ts";
import { CommandRejected, payloadHash, type Store } from "./store.ts";

export function registerAsset(db: Database, lessonId: string, attachment: Attachment, addedAt = utcnow()) {
  if (!db.get("SELECT 1 FROM assets WHERE hash = ?", attachment.hash)) {
    throw new CommandRejected("not_found", "The attachment could not be found. Add it again.", 404);
  }
  db.run(`INSERT INTO lesson_assets (lesson_id, asset_hash, name, source, page, added_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(lesson_id, asset_hash, page) DO UPDATE SET
      name = CASE WHEN excluded.source <> 'unknown' AND (lesson_assets.removed_at IS NOT NULL OR lesson_assets.source = 'unknown') THEN excluded.name ELSE lesson_assets.name END,
      source = CASE WHEN excluded.source <> 'unknown' AND (lesson_assets.removed_at IS NOT NULL OR lesson_assets.source = 'unknown') THEN excluded.source ELSE lesson_assets.source END,
      removed_at = NULL`,
  lessonId, attachment.hash, attachment.name, attachment.source, attachment.page ?? 0, addedAt);
}

function references(db: Database, lessonId: string, hash: string, page: number): AssetReference[] {
  const canvas = db.all(`SELECT c.id, c.deleted, MIN(r.sequence) AS sequence FROM object_revisions r
    JOIN canvas_objects c ON c.id = r.object_id
    JOIN object_revisions origin ON origin.object_id = r.object_id AND origin.revision = 1
    WHERE r.asset_hash = ? AND r.lesson_id = ? AND COALESCE(json_extract(origin.payload_json, '$.importSource.page'), 0) = ?
    GROUP BY c.id ORDER BY sequence`, hash, lessonId, page);
  const messages = db.all(`SELECT m.id, m.position FROM messages m
    WHERE m.lesson_id = ? AND (EXISTS (SELECT 1 FROM json_each(m.attachments_json) a WHERE json_extract(a.value, '$.hash') = ?
      AND COALESCE(json_extract(a.value, '$.page'), 0) = ?)
      OR EXISTS (SELECT 1 FROM object_revisions r JOIN object_revisions origin ON origin.object_id = r.object_id AND origin.revision = 1
        WHERE r.asset_hash = ? AND COALESCE(json_extract(origin.payload_json, '$.importSource.page'), 0) = ?
        AND r.object_id = json_extract(m.selection_json, '$.objectId')
        AND r.revision = json_extract(m.selection_json, '$.revision')))
    ORDER BY m.position`, lessonId, hash, page, hash, page);
  const attempts = db.all(`SELECT a.id, a.number, a.canvas_sequence, q.prompt FROM attempts a
    JOIN questions q ON q.id = a.question_id AND q.version = a.question_version
    WHERE a.lesson_id = ? AND EXISTS (
      SELECT 1 FROM json_each(a.object_revisions_json) item JOIN object_revisions r
      ON r.object_id = item.key AND r.revision = item.value JOIN object_revisions origin ON origin.object_id = r.object_id AND origin.revision = 1
      WHERE r.asset_hash = ? AND COALESCE(json_extract(origin.payload_json, '$.importSource.page'), 0) = ?
    ) ORDER BY a.sequence`, lessonId, hash, page);
  return [
    ...messages.map((row): AssetReference => ({
      kind: "message", id: String(row.id), label: `Chat message ${Number(row.position) + 1}`,
    })),
    ...canvas.map((row, index): AssetReference => ({
      kind: row.deleted ? "history" : "canvas", id: String(row.id),
      label: (row.deleted ? "Earlier canvas placement" : "Canvas placement") + (canvas.length > 1 ? ` ${index + 1}` : ""),
      sequence: Number(row.sequence),
    })),
    ...attempts.map((row): AssetReference => ({
      kind: "attempt", id: String(row.id), label: `Attempt ${row.number} · ${row.prompt}`, sequence: Number(row.canvas_sequence),
    })),
  ];
}

function toLessonAsset(db: Database, lessonId: string, row: Row): LessonAsset {
  const hash = String(row.hash);
  const refs = references(db, lessonId, hash, Number(row.page));
  return {
    hash, name: String(row.name), source: row.source as LessonAsset["source"],
    ...(Number(row.page) === 0 ? {} : { page: Number(row.page) }),
    mime: row.mime as ImageAsset["mime"], width: Number(row.width), height: Number(row.height),
    size: Number(row.size), createdAt: String(row.created_at), addedAt: String(row.added_at), references: refs,
    confirmation: payloadHash(lessonId, { hash, page: Number(row.page), refs }),
  };
}

export function lessonAssets(store: Store, lessonId: string): LessonAsset[] {
  return store.db.read(() => {
    store.lessonRow(lessonId);
    return store.db.all(`SELECT a.*, la.name, la.source, la.page, la.added_at FROM lesson_assets la
      JOIN assets a ON a.hash = la.asset_hash WHERE la.lesson_id = ? AND la.removed_at IS NULL
      ORDER BY la.added_at DESC, la.name COLLATE NOCASE, la.page, la.asset_hash`, lessonId).map((row) => toLessonAsset(store.db, lessonId, row));
  });
}

/** Archive the lesson entry. Immutable chat and canvas revisions still resolve the original bytes. */
export function removeLessonAsset(store: Store, lessonId: string, hash: string, page: number, confirmation: string | null) {
  store.db.write(() => {
    store.lessonRow(lessonId);
    const asset = store.db.get("SELECT removed_at FROM lesson_assets WHERE lesson_id = ? AND asset_hash = ? AND page = ?", lessonId, hash, page);
    if (!asset) throw new CommandRejected("not_found", "Asset not found in this lesson.", 404);
    if (asset.removed_at) return;
    const refs = references(store.db, lessonId, hash, page);
    if (refs.length && confirmation !== payloadHash(lessonId, { hash, page, refs })) {
      throw new CommandRejected("asset_referenced", "Review where this asset is used before deleting it.", 409);
    }
    store.db.run("UPDATE lesson_assets SET removed_at = ? WHERE lesson_id = ? AND asset_hash = ? AND page = ?", utcnow(), lessonId, hash, page);
  });
}

export function renameLessonAsset(store: Store, lessonId: string, hash: string, page: number, name: string) {
  store.db.write(() => {
    const result = store.db.conn.prepare("UPDATE lesson_assets SET name = ? WHERE lesson_id = ? AND asset_hash = ? AND page = ? AND removed_at IS NULL")
      .run(name, lessonId, hash, page);
    if (!result.changes) throw new CommandRejected("not_found", "Asset not found in this lesson.", 404);
  });
}
