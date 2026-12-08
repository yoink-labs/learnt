import { type AssetReference, type Attachment, type ImageAsset, type LessonAsset } from "@learnt/protocol";
import { type Database, type Row, utcnow } from "./db.ts";
import { indexAssetCaption } from "./search.ts";
import { CommandRejected, payloadHash, type Store } from "./store.ts";

export function registerAsset(db: Database, lessonId: string, attachment: Attachment & { caption?: string }, addedAt = utcnow()) {
  if (!db.get("SELECT 1 FROM assets WHERE hash = ?", attachment.hash)) {
    throw new CommandRejected("not_found", "The attachment could not be found. Add it again.", 404);
  }
  const page = attachment.page ?? 0;
  const registered = db.get(`INSERT INTO lesson_assets (lesson_id, asset_hash, name, source, page, added_at, caption) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(lesson_id, asset_hash, page) DO UPDATE SET
      name = CASE WHEN excluded.source <> 'unknown' AND (lesson_assets.removed_at IS NOT NULL OR lesson_assets.source = 'unknown') THEN excluded.name ELSE lesson_assets.name END,
      source = CASE WHEN excluded.source <> 'unknown' AND (lesson_assets.removed_at IS NOT NULL OR lesson_assets.source = 'unknown') THEN excluded.source ELSE lesson_assets.source END,
      removed_at = NULL
    RETURNING caption`,
  lessonId, attachment.hash, attachment.name, attachment.source, page, addedAt, attachment.caption ?? "");
  if (registered?.caption) indexAssetCaption(db, lessonId, attachment.hash, page);
}

function references(db: Database, lessonId: string, hash: string, page: number): AssetReference[] {
  // Match the page as well as the hash: two pages can contain identical bytes.
  const rows = db.all(`
    WITH revisions AS (
      SELECT r.object_id, r.revision, r.sequence FROM object_revisions r
      JOIN object_revisions origin ON origin.object_id = r.object_id AND origin.revision = 1
      WHERE r.lesson_id = ? AND r.asset_hash = ?
        AND COALESCE(json_extract(origin.payload_json, '$.importSource.page'), 0) = ?
    ), citing_messages AS (
      SELECT json_extract(e.result_json, '$.message.id') AS id
      FROM events e JOIN json_each(e.result_json, '$.message.pdfCitations') citation
      WHERE e.lesson_id = ? AND e.type = 'turn.completed'
        AND json_extract(citation.value, '$.hash') = ? AND json_extract(citation.value, '$.page') = ?
    ), matching_messages AS (
      SELECT m.id, m.turn_id, m.position FROM messages m WHERE m.lesson_id = ? AND (
        EXISTS (SELECT 1 FROM json_each(m.attachments_json) a WHERE json_extract(a.value, '$.hash') = ?
          AND COALESCE(json_extract(a.value, '$.page'), 0) = ?)
        OR m.id IN (SELECT id FROM citing_messages)
        OR EXISTS (SELECT 1 FROM revisions r WHERE r.object_id = json_extract(m.selection_json, '$.objectId')
          AND r.revision = json_extract(m.selection_json, '$.revision'))
      )
    ), matching_attempts AS (
      SELECT a.id, a.number, a.canvas_sequence, a.question_id, a.question_version, a.sequence FROM attempts a
      WHERE a.lesson_id = ? AND (
        EXISTS (SELECT 1 FROM json_each(a.result_json, '$.attachments') item WHERE json_extract(item.value, '$.hash') = ?
          AND COALESCE(json_extract(item.value, '$.page'), 0) = ?)
        OR EXISTS (SELECT 1 FROM json_each(a.object_revisions_json) item
          JOIN revisions r ON r.object_id = item.key AND r.revision = item.value)
      )
    ), placements AS (
      SELECT c.id, c.deleted, MIN(r.sequence) AS sequence FROM revisions r
      JOIN canvas_objects c ON c.id = r.object_id GROUP BY c.id
    ), matching_assessment_items AS (
      SELECT v.assessment_id, v.version, item.key AS question_index, json_extract(v.definition_json, '$.title') AS title
      FROM assessment_versions v JOIN json_each(v.definition_json, '$.items') item
      WHERE json_extract(item.value, '$.question.source.lessonId') = ?
        AND EXISTS (
          SELECT 1 FROM json_each(item.value, '$.question.diagram.objects') object
          JOIN revisions r ON r.object_id = json_extract(object.value, '$.id')
            AND r.revision = json_extract(object.value, '$.revision')
        )
    ), numbered_rounds AS (
      SELECT id, assessment_id, version, state_json, rowid,
        ROW_NUMBER() OVER (PARTITION BY assessment_id ORDER BY rowid) AS round_number
      FROM assessment_runs
      WHERE assessment_id IN (SELECT assessment_id FROM matching_assessment_items)
    )
    SELECT 0 AS section, position AS ordering, 'message' AS kind, id, 'Chat message ' || (position + 1) AS label,
      NULL AS sequence, NULL AS run_id FROM matching_messages
    UNION ALL
    SELECT 1, sequence, CASE WHEN deleted THEN 'history' ELSE 'canvas' END, id,
      CASE WHEN deleted THEN 'Earlier canvas placement' ELSE 'Canvas placement' END ||
      CASE WHEN COUNT(*) OVER () > 1 THEN ' ' || ROW_NUMBER() OVER (ORDER BY sequence, id) ELSE '' END,
      sequence, NULL FROM placements
    UNION ALL
    SELECT 2, a.sequence, 'attempt', a.id, 'Attempt ' || a.number || ' · ' || q.prompt, a.canvas_sequence, NULL
      FROM matching_attempts a JOIN questions q ON q.id = a.question_id AND q.version = a.question_version
    UNION ALL
    SELECT 3, p.position, 'notebook', p.id, 'Notebook · ' || json_extract(n.page_json, '$.title'), NULL, NULL
      FROM notebook_pages p JOIN notebook_revisions n
        ON n.lesson_id = p.lesson_id AND n.page_id = p.id AND n.revision = p.revision
      WHERE p.lesson_id = ? AND p.deleted = 0 AND EXISTS (
        SELECT 1 FROM json_each(n.page_json, '$.blocks') block
        JOIN json_each(block.value, '$.objectIds') object
        JOIN placements r ON r.id = object.value
      )
    UNION ALL
    SELECT 4, b.sequence, 'card', b.id, 'Saved card · ' || q.prompt, NULL, NULL
      FROM bank_cards b JOIN questions q ON q.id = b.question_id AND q.version = b.question_version
      WHERE b.lesson_id = ? AND (
        EXISTS (SELECT 1 FROM matching_messages m WHERE m.turn_id = q.turn_id OR m.id = b.message_id)
        OR EXISTS (SELECT 1 FROM matching_attempts a WHERE a.question_id = b.question_id
          AND a.question_version = b.question_version AND a.number = (
            SELECT MIN(first.number) FROM attempts first WHERE first.question_id = q.id AND first.question_version = q.version
          ))
        OR EXISTS (SELECT 1 FROM revisions r
          JOIN object_revisions frozen ON frozen.object_id = r.object_id AND frozen.revision = r.revision
          WHERE frozen.op <> 'delete' AND frozen.revision = (
            SELECT MAX(prior.revision) FROM object_revisions prior WHERE prior.object_id = r.object_id AND prior.sequence <= q.sequence
          ))
      )
    UNION ALL
    SELECT 5, ROW_NUMBER() OVER (ORDER BY run.rowid, item.question_index, attempt.key),
      'assessment', json_extract(attempt.value, '$.id'),
      item.title || ' · Round ' || run.round_number || ' · Question ' || (item.question_index + 1) || ' · Submission ' || (attempt.key + 1),
      NULL, run.id
      FROM matching_assessment_items item JOIN numbered_rounds run USING (assessment_id, version)
      JOIN json_each(run.state_json, '$.responses[' || item.question_index || '].attempts') attempt
    ORDER BY section, ordering, id`,
    lessonId, hash, page, lessonId, hash, page, lessonId, hash, page, lessonId, hash, page, lessonId, lessonId, lessonId);
  return rows.map(({ kind, id, label, sequence, run_id }) => {
    const reference = { id: String(id), label: String(label) };
    return kind === "assessment"
      ? { ...reference, kind, runId: String(run_id) }
      : { ...reference, kind: kind as Exclude<AssetReference["kind"], "assessment">,
        ...(sequence === null ? {} : { sequence: Number(sequence) }) };
  });
}

function toLessonAsset(db: Database, lessonId: string, row: Row): LessonAsset {
  const hash = String(row.hash);
  const refs = references(db, lessonId, hash, Number(row.page));
  return {
    hash, name: String(row.name), caption: String(row.caption), source: row.source as LessonAsset["source"],
    ...(Number(row.page) === 0 ? {} : { page: Number(row.page) }),
    mime: row.mime as ImageAsset["mime"], width: Number(row.width), height: Number(row.height),
    size: Number(row.size), createdAt: String(row.created_at), addedAt: String(row.added_at), references: refs,
    confirmation: payloadHash(lessonId, { hash, page: Number(row.page), refs }),
  };
}

export function lessonAssets(store: Store, lessonId: string): LessonAsset[] {
  return store.db.read(() => {
    store.lessonRow(lessonId);
    return store.db.all(`SELECT a.*, la.name, la.caption, la.source, la.page, la.added_at FROM lesson_assets la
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
    indexAssetCaption(store.db, lessonId, hash, page);
  });
}

export function updateLessonAsset(store: Store, lessonId: string, hash: string, page: number, { name, caption }: { name?: string; caption?: string }) {
  store.db.write(() => {
    const result = store.db.conn.prepare(`
      UPDATE lesson_assets SET name = COALESCE(?, name), caption = COALESCE(?, caption)
      WHERE lesson_id = ? AND asset_hash = ? AND page = ? AND removed_at IS NULL`)
      .run(name ?? null, caption ?? null, lessonId, hash, page);
    if (!result.changes) throw new CommandRejected("not_found", "Asset not found in this lesson.", 404);
    indexAssetCaption(store.db, lessonId, hash, page);
  });
}
