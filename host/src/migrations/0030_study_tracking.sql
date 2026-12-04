CREATE TABLE study_time (
  lesson_id TEXT PRIMARY KEY REFERENCES lessons(id) ON DELETE CASCADE,
  active_ms INTEGER NOT NULL DEFAULT 0 CHECK (active_ms >= 0),
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  correction_revision INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE study_time_corrections (
  lesson_id TEXT NOT NULL REFERENCES study_time(lesson_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  previous_ms INTEGER NOT NULL,
  corrected_ms INTEGER NOT NULL,
  corrected_at TEXT NOT NULL,
  PRIMARY KEY (lesson_id, revision)
);

ALTER TABLE study_goals ADD COLUMN review_intervals_json TEXT;

CREATE TABLE study_reviews (
  goal_id TEXT NOT NULL REFERENCES study_goals(lesson_id) ON DELETE CASCADE,
  skill_id TEXT NOT NULL,
  step INTEGER NOT NULL,
  lesson_id TEXT NOT NULL UNIQUE REFERENCES lessons(id) ON DELETE CASCADE,
  due_date TEXT NOT NULL,
  PRIMARY KEY (goal_id, skill_id, step)
);

CREATE TABLE study_review_turns (
  lesson_id TEXT NOT NULL REFERENCES study_reviews(lesson_id) ON DELETE CASCADE,
  message_id TEXT PRIMARY KEY REFERENCES messages(id),
  exercise INTEGER NOT NULL,
  UNIQUE (lesson_id, exercise)
);
