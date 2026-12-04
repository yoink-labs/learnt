-- Plan commands and tutor proposals are sequenced on a goal's research lesson.
CREATE TABLE study_goals (
  lesson_id           TEXT PRIMARY KEY REFERENCES lessons(id),
  target_json         TEXT NOT NULL,
  revision            INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  research_message_id TEXT NOT NULL REFERENCES messages(id),
  proposal_json       TEXT,
  dates_json          TEXT,
  archived_at         TEXT
);

CREATE TABLE study_sessions (
  goal_id          TEXT NOT NULL REFERENCES study_goals(lesson_id),
  activity_id      TEXT NOT NULL,
  lesson_id        TEXT NOT NULL UNIQUE REFERENCES lessons(id),
  first_message_id TEXT NOT NULL REFERENCES messages(id),
  PRIMARY KEY (goal_id, activity_id)
);
