ALTER TABLE observations ADD COLUMN pace TEXT CHECK (pace IN ('step-by-step', 'steady', 'faster'));
ALTER TABLE observations ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;

CREATE TABLE learning_topics (
  topic TEXT PRIMARY KEY,
  generation INTEGER NOT NULL DEFAULT 0,
  pace TEXT CHECK (pace IN ('step-by-step', 'steady', 'faster'))
);

CREATE TABLE learning_observation_edits (
  observation_id TEXT PRIMARY KEY REFERENCES observations(id) ON DELETE CASCADE,
  interpretation TEXT,
  dismissed INTEGER NOT NULL DEFAULT 0 CHECK (dismissed IN (0, 1)),
  pace_dismissed INTEGER NOT NULL DEFAULT 0 CHECK (pace_dismissed IN (0, 1))
);

CREATE TABLE learning_preferences (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);

CREATE TABLE study_time_days (
  lesson_id TEXT NOT NULL REFERENCES study_time(lesson_id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  active_ms INTEGER NOT NULL CHECK (active_ms >= 0),
  PRIMARY KEY (lesson_id, day)
);

-- 0030 recorded lesson totals without dates. Keep their time in an undated bucket.
INSERT INTO study_time_days SELECT lesson_id, '', active_ms FROM study_time WHERE active_ms > 0;

ALTER TABLE study_goals ADD COLUMN deleted_at TEXT;
