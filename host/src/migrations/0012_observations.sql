-- learnt:foreign-keys-off
-- 0012: observations and fresh exercises (S12).
--  * questions: a numeric kind (typed number or fraction), the topic its
--    evidence is filed under, and — for a fresh exercise — the observation and
--    unresolved step it targets. SQLite can't alter a CHECK constraint, so the
--    table is rebuilt (foreign keys are off for this migration only and are
--    checked again afterwards).
--  * attempts: the typed answer of a numeric question.
--  * observations: append-only. An observation cites specific evidence; a
--    correction is a new row that supersedes one, never an edit. Each
--    observation is superseded at most once, so the chain is linear.

CREATE TABLE questions_v12 (
  id            TEXT NOT NULL,
  version       INTEGER NOT NULL CHECK (version >= 1),
  lesson_id     TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('diagram_selection', 'numeric')),
  prompt        TEXT NOT NULL,
  criteria_json TEXT NOT NULL,
  author        TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  turn_id       TEXT REFERENCES turns(id),
  command_id    TEXT,
  sequence      INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  skill_id      TEXT,
  skill_label   TEXT,
  hints_json    TEXT NOT NULL DEFAULT '[]',
  solution      TEXT,
  topic         TEXT,
  target_observation_id TEXT,
  target_step   TEXT,
  fresh_for     TEXT,
  PRIMARY KEY (id, version),
  CHECK ((target_observation_id IS NULL) = (target_step IS NULL))
) WITHOUT ROWID;
INSERT INTO questions_v12 (id, version, lesson_id, kind, prompt, criteria_json, author, turn_id, command_id, sequence, created_at,
  skill_id, skill_label, hints_json, solution, topic)
SELECT id, version, lesson_id, kind, prompt, criteria_json, author, turn_id, command_id, sequence, created_at,
  skill_id, skill_label, hints_json, solution,
  CASE WHEN skill_id LIKE '%.%' THEN substr(skill_id, 1, instr(skill_id, '.') - 1) END
FROM questions;
DROP TRIGGER questions_immutable;
DROP TABLE questions;
ALTER TABLE questions_v12 RENAME TO questions;
CREATE INDEX questions_lesson ON questions(lesson_id, sequence);
CREATE INDEX questions_target ON questions(target_observation_id) WHERE target_observation_id IS NOT NULL;
CREATE TRIGGER questions_immutable BEFORE UPDATE ON questions
BEGIN
  SELECT RAISE(ABORT, 'question versions are immutable');
END;

-- A new nullable column is not an update of existing rows, so the append-only trigger is unaffected.
ALTER TABLE attempts ADD COLUMN answer TEXT;

CREATE TABLE observations (
  id              TEXT PRIMARY KEY,
  lesson_id       TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL CHECK (kind IN ('observation', 'correction')),
  topic           TEXT NOT NULL,
  skill_id        TEXT NOT NULL,
  skill_label     TEXT NOT NULL,
  question_id     TEXT,
  interpretation  TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('unknown', 'difficulty', 'with_help', 'independent')),
  unresolved_step TEXT,
  evidence_json   TEXT NOT NULL,
  said            TEXT,
  author          TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  turn_id         TEXT REFERENCES turns(id),
  message_id      TEXT REFERENCES messages(id),
  supersedes_id   TEXT REFERENCES observations(id),
  command_id      TEXT NOT NULL UNIQUE,
  sequence        INTEGER NOT NULL,
  created_at      TEXT NOT NULL,
  CHECK ((author = 'tutor') = (turn_id IS NOT NULL)),
  CHECK ((kind = 'correction') = (supersedes_id IS NOT NULL AND said IS NOT NULL))
);
CREATE INDEX observations_lesson ON observations(lesson_id, sequence);
CREATE INDEX observations_topic ON observations(topic, sequence);
CREATE INDEX observations_skill ON observations(skill_id, sequence);
CREATE UNIQUE INDEX observations_superseded_once ON observations(supersedes_id) WHERE supersedes_id IS NOT NULL;

CREATE TRIGGER observations_immutable BEFORE UPDATE ON observations
BEGIN
  SELECT RAISE(ABORT, 'observations are append-only');
END;
CREATE TRIGGER observations_retain BEFORE DELETE ON observations
WHEN EXISTS (SELECT 1 FROM lessons WHERE id = OLD.lesson_id)
BEGIN
  SELECT RAISE(ABORT, 'observations are append-only');
END;

-- Replay and command retries read their own serialized copies.
UPDATE events AS e SET result_json = json_set(e.result_json,
  '$.question.topic', q.topic, '$.question.target', NULL)
FROM questions q WHERE e.type = 'question.opened'
  AND q.id = json_extract(e.result_json, '$.question.id')
  AND q.version = json_extract(e.result_json, '$.question.version');

UPDATE command_receipts AS r SET receipt_json = json_set(r.receipt_json,
  '$.result.question.topic', q.topic, '$.result.question.target', NULL)
FROM questions q WHERE r.kind = 'question.open'
  AND q.id = json_extract(r.receipt_json, '$.result.question.id')
  AND q.version = json_extract(r.receipt_json, '$.result.question.version');

UPDATE events SET result_json = json_set(result_json, '$.attempt.answer', NULL)
WHERE type = 'attempt.submitted';

UPDATE command_receipts SET receipt_json = json_set(receipt_json, '$.result.attempt.answer', NULL)
WHERE kind = 'question.submit';
