-- learnt:foreign-keys-off
-- Widen the versioned question kind while preserving IDs referenced by attempts,
-- evidence, and saved cards.
CREATE TABLE questions_v48 (
  id            TEXT NOT NULL,
  version       INTEGER NOT NULL CHECK (version >= 1),
  lesson_id     TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('diagram_selection', 'numeric', 'true_false', 'single_choice', 'multiple_choice', 'open_text', 'code')),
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
  practice_of   TEXT REFERENCES bank_cards(id),
  PRIMARY KEY (id, version),
  CHECK ((target_observation_id IS NULL) = (target_step IS NULL))
) WITHOUT ROWID;
INSERT INTO questions_v48 SELECT * FROM questions;
DROP TABLE questions;
ALTER TABLE questions_v48 RENAME TO questions;
CREATE INDEX questions_lesson ON questions(lesson_id, sequence);
CREATE INDEX questions_target ON questions(target_observation_id) WHERE target_observation_id IS NOT NULL;
CREATE INDEX questions_practice ON questions(practice_of) WHERE practice_of IS NOT NULL;
CREATE TRIGGER questions_immutable BEFORE UPDATE ON questions
BEGIN
  SELECT RAISE(ABORT, 'question versions are immutable');
END;

-- Old numeric answer keys remain in private criteria, including on upgraded hosts.
UPDATE events
SET result_json = json_remove(result_json, '$.question.criteria.value')
WHERE type = 'question.opened' AND json_extract(result_json, '$.question.criteria.kind') = 'numeric';
UPDATE command_receipts
SET receipt_json = json_remove(receipt_json, '$.result.question.criteria.value')
WHERE kind = 'question.open' AND json_extract(receipt_json, '$.result.question.criteria.kind') = 'numeric';

CREATE TABLE question_answer_drafts (
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  question_id TEXT NOT NULL,
  question_version INTEGER NOT NULL,
  answer_json TEXT NOT NULL,
  PRIMARY KEY (question_id, question_version),
  FOREIGN KEY (question_id, question_version) REFERENCES questions(id, version)
) WITHOUT ROWID;
