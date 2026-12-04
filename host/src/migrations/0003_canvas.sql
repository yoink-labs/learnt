-- 0003: canvas objects with stable IDs, append-only revisions, per-client view state.

-- Current state of each object. `revision` is the latest revision number;
-- deleted objects keep their row (and history) so they can be restored and
-- so historical references keep resolving.
CREATE TABLE canvas_objects (
  id          TEXT PRIMARY KEY,
  lesson_id   TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('text', 'rect', 'ellipse')),
  state_json  TEXT NOT NULL,
  revision    INTEGER NOT NULL CHECK (revision >= 1),
  deleted     INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  author      TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX canvas_objects_lesson ON canvas_objects(lesson_id, created_at, id);

-- One immutable row per accepted edit. parent_revision is the revision the
-- edit was based on (NULL for create). `sequence` is the lesson event that
-- committed it, so a canvas version at any sequence can be resolved.
CREATE TABLE object_revisions (
  object_id       TEXT NOT NULL REFERENCES canvas_objects(id) ON DELETE CASCADE,
  revision        INTEGER NOT NULL CHECK (revision >= 1),
  lesson_id       TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  parent_revision INTEGER CHECK (parent_revision IS NULL OR parent_revision = revision - 1),
  op              TEXT NOT NULL CHECK (op IN ('create', 'update', 'delete', 'restore')),
  author          TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  turn_id         TEXT REFERENCES turns(id),
  gesture_id      TEXT,
  command_id      TEXT,
  sequence        INTEGER NOT NULL,
  payload_json    TEXT NOT NULL,
  state_json      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  PRIMARY KEY (object_id, revision),
  CHECK ((revision = 1) = (parent_revision IS NULL)),
  -- A tutor edit names its turn; a learner edit never does.
  CHECK ((author = 'tutor') = (turn_id IS NOT NULL))
) WITHOUT ROWID;
CREATE INDEX object_revisions_lesson_sequence ON object_revisions(lesson_id, sequence);

CREATE TRIGGER object_revisions_immutable BEFORE UPDATE ON object_revisions
BEGIN
  SELECT RAISE(ABORT, 'object revisions are append-only');
END;

-- View state per client and lesson: viewport, selection and pane split.
CREATE TABLE view_states (
  client_id          TEXT NOT NULL,
  lesson_id          TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  viewport_x         REAL NOT NULL,
  viewport_y         REAL NOT NULL,
  viewport_zoom      REAL NOT NULL CHECK (viewport_zoom > 0),
  selected_object_id TEXT,
  split              REAL CHECK (split IS NULL OR (split > 0 AND split < 1)),
  updated_at         TEXT NOT NULL,
  PRIMARY KEY (client_id, lesson_id)
) WITHOUT ROWID;
