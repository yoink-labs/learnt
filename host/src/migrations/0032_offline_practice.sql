-- Preserve the exact card and diagram revisions issued to a device.
CREATE TABLE practice_downloads (
  id TEXT PRIMARY KEY,
  items_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

ALTER TABLE attempts ADD COLUMN offline_json TEXT;
