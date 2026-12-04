-- S42: content-addressed photo assets and revision references.
CREATE TABLE assets (
  hash TEXT PRIMARY KEY CHECK (length(hash) = 64 AND hash NOT GLOB '*[^a-f0-9]*'),
  mime TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
  size INTEGER NOT NULL CHECK (size > 0),
  width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0),
  created_at TEXT NOT NULL
) WITHOUT ROWID;

-- SQLite requires rebuilding these tables to extend the object kind CHECK.
CREATE TABLE canvas_objects_v11 (
  id          TEXT PRIMARY KEY,
  lesson_id   TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('text', 'rect', 'ellipse', 'arrow', 'pen', 'ring', 'mark', 'image')),
  state_json  TEXT NOT NULL,
  revision    INTEGER NOT NULL CHECK (revision >= 1),
  deleted     INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  author      TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  created_by  TEXT NOT NULL CHECK (created_by IN ('learner', 'tutor')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
INSERT INTO canvas_objects_v11 (id, lesson_id, kind, state_json, revision, deleted, author, created_by, created_at, updated_at)
SELECT id, lesson_id, kind, state_json, revision, deleted, author, created_by, created_at, updated_at FROM canvas_objects;

CREATE TABLE object_revisions_v11 (
  object_id         TEXT NOT NULL REFERENCES canvas_objects_v11(id) ON DELETE CASCADE,
  revision          INTEGER NOT NULL CHECK (revision >= 1),
  lesson_id         TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  parent_revision   INTEGER CHECK (parent_revision IS NULL OR parent_revision = revision - 1),
  op                TEXT NOT NULL CHECK (op IN ('create', 'update', 'delete', 'restore')),
  author            TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  turn_id           TEXT REFERENCES turns(id),
  gesture_id        TEXT,
  -- The history step this revision belongs to (never NULL).
  gesture_key       TEXT NOT NULL,
  history_action    TEXT CHECK (history_action IS NULL OR history_action IN ('undo', 'redo')),
  target_gesture_id TEXT,
  command_id        TEXT,
  sequence          INTEGER NOT NULL,
  payload_json      TEXT NOT NULL,
  state_json        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  asset_hash TEXT GENERATED ALWAYS AS (json_extract(state_json, '$.assetHash')) VIRTUAL REFERENCES assets(hash),
  PRIMARY KEY (object_id, revision),
  CHECK ((revision = 1) = (parent_revision IS NULL)),
  CHECK ((author = 'tutor') = (turn_id IS NOT NULL)),
  CHECK ((history_action IS NULL) = (target_gesture_id IS NULL))
) WITHOUT ROWID;
INSERT INTO object_revisions_v11 SELECT * FROM object_revisions;

DROP TRIGGER object_revisions_immutable;
DROP TRIGGER object_revisions_retain;
DROP TABLE object_revisions;
DROP TABLE canvas_objects;
ALTER TABLE canvas_objects_v11 RENAME TO canvas_objects;
ALTER TABLE object_revisions_v11 RENAME TO object_revisions;

CREATE INDEX canvas_objects_lesson ON canvas_objects(lesson_id, created_at, id);
CREATE INDEX object_revisions_lesson_sequence ON object_revisions(lesson_id, sequence);
CREATE INDEX object_revisions_asset ON object_revisions(asset_hash) WHERE asset_hash IS NOT NULL;
CREATE INDEX object_revisions_gesture ON object_revisions(lesson_id, gesture_key);

CREATE TRIGGER object_revisions_immutable BEFORE UPDATE ON object_revisions
BEGIN
  SELECT RAISE(ABORT, 'object revisions are append-only');
END;

CREATE TRIGGER object_revisions_retain BEFORE DELETE ON object_revisions
WHEN EXISTS (SELECT 1 FROM lessons WHERE id = OLD.lesson_id)
BEGIN
  SELECT RAISE(ABORT, 'object revisions are append-only');
END;
