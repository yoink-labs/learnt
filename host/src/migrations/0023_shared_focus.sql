-- learnt:foreign-keys-off
-- An imported goal starts with material and a schedule, with no research conversation.
CREATE TABLE study_goals_new (
  lesson_id           TEXT PRIMARY KEY REFERENCES lessons(id),
  target_json         TEXT NOT NULL,
  revision            INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  research_message_id TEXT REFERENCES messages(id),
  proposal_json       TEXT,
  dates_json          TEXT,
  archived_at         TEXT,
  shared_schedule     TEXT CHECK (shared_schedule IN ('flexible', 'fixed'))
);
INSERT INTO study_goals_new (lesson_id, target_json, revision, research_message_id, proposal_json, dates_json, archived_at)
SELECT lesson_id, target_json, revision, research_message_id, proposal_json, dates_json, archived_at
FROM study_goals ORDER BY rowid;
DROP TABLE study_goals;
ALTER TABLE study_goals_new RENAME TO study_goals;

CREATE TABLE learner_guidance (
  message_id       TEXT PRIMARY KEY REFERENCES messages(id),
  lesson_id        TEXT NOT NULL REFERENCES lessons(id),
  question_id      TEXT,
  question_version INTEGER,
  scope            TEXT NOT NULL CHECK (scope IN ('focus', 'exercise')),
  body             TEXT NOT NULL
);
CREATE INDEX learner_guidance_question ON learner_guidance(lesson_id, question_id, question_version) WHERE scope = 'exercise';
