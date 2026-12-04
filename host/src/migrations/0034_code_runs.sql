CREATE TABLE code_runs (
  sequence INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  command_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  object_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  source TEXT NOT NULL,
  tests TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'passed', 'failed', 'timed_out', 'cancelled', 'interrupted')),
  updates_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE (lesson_id, command_id)
);

CREATE INDEX code_runs_history ON code_runs (lesson_id, sequence DESC);
CREATE UNIQUE INDEX code_runs_active ON code_runs (lesson_id) WHERE status = 'running';
