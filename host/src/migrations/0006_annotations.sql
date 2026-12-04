-- 0006: annotations and history (S08).
--  * canvas_objects: arrow and pen kinds; created_by (author of revision 1).
--  * object_revisions: gesture_key groups revisions into one history step;
--    history_action / target_gesture_id mark revisions written by Undo/Redo.
-- SQLite can't alter a CHECK constraint, so both tables are rebuilt. Children
-- are dropped before parents so no ON DELETE CASCADE fires; renaming the new
-- parent rewrites the new child's foreign key to point at it.

CREATE TABLE canvas_objects_v6 (
  id          TEXT PRIMARY KEY,
  lesson_id   TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('text', 'rect', 'ellipse', 'arrow', 'pen')),
  state_json  TEXT NOT NULL,
  revision    INTEGER NOT NULL CHECK (revision >= 1),
  deleted     INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  author      TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  created_by  TEXT NOT NULL CHECK (created_by IN ('learner', 'tutor')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
INSERT INTO canvas_objects_v6 (id, lesson_id, kind, state_json, revision, deleted, author, created_by, created_at, updated_at)
SELECT o.id, o.lesson_id, o.kind, o.state_json, o.revision, o.deleted, o.author,
       COALESCE((SELECT r.author FROM object_revisions r WHERE r.object_id = o.id AND r.revision = 1), o.author),
       o.created_at, o.updated_at
  FROM canvas_objects o;

CREATE TABLE object_revisions_v6 (
  object_id         TEXT NOT NULL REFERENCES canvas_objects_v6(id) ON DELETE CASCADE,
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
  PRIMARY KEY (object_id, revision),
  CHECK ((revision = 1) = (parent_revision IS NULL)),
  CHECK ((author = 'tutor') = (turn_id IS NOT NULL)),
  CHECK ((history_action IS NULL) = (target_gesture_id IS NULL))
) WITHOUT ROWID;
INSERT INTO object_revisions_v6
  (object_id, revision, lesson_id, parent_revision, op, author, turn_id, gesture_id, gesture_key,
   history_action, target_gesture_id, command_id, sequence, payload_json, state_json, created_at)
SELECT object_id, revision, lesson_id, parent_revision, op, author, turn_id, gesture_id,
       CASE WHEN turn_id IS NOT NULL THEN 'turn:' || turn_id
            WHEN gesture_id GLOB 'cmd:*' OR gesture_id GLOB 'turn:*' OR gesture_id GLOB 'rev:*' OR gesture_id GLOB 'gst:*' THEN 'gst:' || gesture_id
            ELSE COALESCE(gesture_id, 'cmd:' || command_id, 'rev:' || object_id || ':' || revision) END,
       NULL, NULL, command_id, sequence, payload_json, state_json, created_at
  FROM object_revisions;

DROP TRIGGER object_revisions_immutable;
DROP TRIGGER object_revisions_retain;
DROP TABLE object_revisions;
DROP TABLE canvas_objects;
ALTER TABLE canvas_objects_v6 RENAME TO canvas_objects;
ALTER TABLE object_revisions_v6 RENAME TO object_revisions;

CREATE INDEX canvas_objects_lesson ON canvas_objects(lesson_id, created_at, id);
CREATE INDEX object_revisions_lesson_sequence ON object_revisions(lesson_id, sequence);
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

-- Replay and idempotent retries also return serialized S07 canvas objects.
UPDATE events AS e
   SET result_json = json_set(e.result_json, '$.object.createdBy', o.created_by)
  FROM canvas_objects AS o
 WHERE e.type GLOB 'object.*' AND json_extract(e.result_json, '$.object.id') = o.id;

UPDATE command_receipts AS c
   SET receipt_json = json_set(c.receipt_json, '$.result.object.createdBy', o.created_by)
  FROM canvas_objects AS o
 WHERE c.kind GLOB 'object.*' AND json_extract(c.receipt_json, '$.result.object.id') = o.id;
