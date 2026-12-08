ALTER TABLE lessons ADD COLUMN archived_at TEXT;

-- Topic focuses are derived from lesson material. Keep a deletion marker so
-- that preserved questions and evidence do not recreate a deleted focus.
CREATE TABLE topic_focus_lifecycle (
  topic TEXT PRIMARY KEY,
  archived_at TEXT NOT NULL,
  deleted_at TEXT
);
