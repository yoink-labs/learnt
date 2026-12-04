-- 0008: GPS distance rings, candidate marks, questions and attempts (S10).
--  * canvas_objects: ring and mark kinds (same table rebuild as 0006: SQLite
--    can't alter a CHECK constraint).
--  * questions: one row per question version (prompt + answer criteria).
--  * attempts: an explicit submission, pinned to the question version and the
--    exact canvas version (lesson sequence + object revisions) it was made on.

CREATE TABLE canvas_objects_v8 (
  id          TEXT PRIMARY KEY,
  lesson_id   TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('text', 'rect', 'ellipse', 'arrow', 'pen', 'ring', 'mark')),
  state_json  TEXT NOT NULL,
  revision    INTEGER NOT NULL CHECK (revision >= 1),
  deleted     INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1)),
  author      TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  created_by  TEXT NOT NULL CHECK (created_by IN ('learner', 'tutor')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
INSERT INTO canvas_objects_v8 (id, lesson_id, kind, state_json, revision, deleted, author, created_by, created_at, updated_at)
SELECT id, lesson_id, kind, state_json, revision, deleted, author, created_by, created_at, updated_at FROM canvas_objects;

CREATE TABLE object_revisions_v8 (
  object_id         TEXT NOT NULL REFERENCES canvas_objects_v8(id) ON DELETE CASCADE,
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
INSERT INTO object_revisions_v8 SELECT * FROM object_revisions;

DROP TRIGGER object_revisions_immutable;
DROP TRIGGER object_revisions_retain;
DROP TABLE object_revisions;
DROP TABLE canvas_objects;
ALTER TABLE canvas_objects_v8 RENAME TO canvas_objects;
ALTER TABLE object_revisions_v8 RENAME TO object_revisions;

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

CREATE TABLE questions (
  id            TEXT NOT NULL,
  version       INTEGER NOT NULL CHECK (version >= 1),
  lesson_id     TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('diagram_selection')),
  prompt        TEXT NOT NULL,
  criteria_json TEXT NOT NULL,
  author        TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  turn_id       TEXT REFERENCES turns(id),
  command_id    TEXT,
  sequence      INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  PRIMARY KEY (id, version)
) WITHOUT ROWID;
CREATE INDEX questions_lesson ON questions(lesson_id, sequence);

CREATE TABLE attempts (
  id                    TEXT PRIMARY KEY,
  lesson_id             TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  question_id           TEXT NOT NULL,
  question_version      INTEGER NOT NULL,
  number                INTEGER NOT NULL CHECK (number >= 1),
  -- The canvas version graded: objects as of this lesson sequence.
  canvas_sequence       INTEGER NOT NULL CHECK (canvas_sequence >= 0),
  object_revisions_json TEXT NOT NULL,
  selected_json         TEXT NOT NULL,
  assistance_json       TEXT NOT NULL,
  result_json           TEXT NOT NULL,
  command_id            TEXT NOT NULL UNIQUE,
  sequence              INTEGER NOT NULL,
  submitted_at          TEXT NOT NULL,
  FOREIGN KEY (question_id, question_version) REFERENCES questions(id, version),
  UNIQUE (question_id, number)
);
CREATE INDEX attempts_question ON attempts(question_id, number);

-- Attempts are evidence: append-only while their lesson exists.
CREATE TRIGGER attempts_immutable BEFORE UPDATE ON attempts
BEGIN
  SELECT RAISE(ABORT, 'attempts are append-only');
END;
CREATE TRIGGER attempts_retain BEFORE DELETE ON attempts
WHEN EXISTS (SELECT 1 FROM lessons WHERE id = OLD.lesson_id)
BEGIN
  SELECT RAISE(ABORT, 'attempts are append-only');
END;
CREATE TRIGGER questions_immutable BEFORE UPDATE ON questions
BEGIN
  SELECT RAISE(ABORT, 'question versions are immutable');
END;
