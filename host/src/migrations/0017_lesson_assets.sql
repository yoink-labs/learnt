-- S44: lesson membership and attachment metadata are independent of the shared image bytes.
ALTER TABLE messages ADD COLUMN attachments_json TEXT;

CREATE TABLE lesson_assets (
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  asset_hash TEXT NOT NULL REFERENCES assets(hash),
  name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('web', 'phone', 'mac', 'unknown')),
  page INTEGER NOT NULL DEFAULT 0 CHECK (page >= 0),
  added_at TEXT NOT NULL,
  removed_at TEXT,
  PRIMARY KEY (lesson_id, asset_hash, page)
) WITHOUT ROWID;

CREATE INDEX lesson_assets_hash ON lesson_assets(asset_hash);

INSERT INTO lesson_assets (lesson_id, asset_hash, name, source, added_at)
SELECT lesson_id, asset_hash, 'Photo', 'unknown', MIN(created_at)
FROM object_revisions WHERE asset_hash IS NOT NULL GROUP BY lesson_id, asset_hash;
