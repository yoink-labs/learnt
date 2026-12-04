-- learnt:foreign-keys-off
-- Extend the canvas kind constraint while preserving all object IDs and revisions.
CREATE TABLE canvas_objects_v22 (
  id          TEXT PRIMARY KEY,
  lesson_id   TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('text', 'rect', 'ellipse', 'arrow', 'pen', 'ring', 'mark', 'image', 'chess')),
  state_json  TEXT NOT NULL,
  revision    INTEGER NOT NULL CHECK (revision >= 1),
  deleted     INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  author      TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  created_by  TEXT NOT NULL CHECK (created_by IN ('learner', 'tutor')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
INSERT INTO canvas_objects_v22 (id, lesson_id, kind, state_json, revision, deleted, author, created_by, created_at, updated_at)
SELECT id, lesson_id, kind, state_json, revision, deleted, author, created_by, created_at, updated_at FROM canvas_objects;

DROP TABLE canvas_objects;
ALTER TABLE canvas_objects_v22 RENAME TO canvas_objects;
CREATE INDEX canvas_objects_lesson ON canvas_objects(lesson_id, created_at, id);
