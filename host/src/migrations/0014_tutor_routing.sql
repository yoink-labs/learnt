ALTER TABLE turns ADD COLUMN route_json TEXT;

CREATE TABLE tutor_routing (
  adapter TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  config_json TEXT NOT NULL
);

CREATE TABLE lesson_tutors (
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  adapter TEXT NOT NULL,
  config_version TEXT NOT NULL,
  context_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  PRIMARY KEY (lesson_id, adapter)
);

CREATE TABLE tutor_limits (
  adapter TEXT NOT NULL,
  model_id TEXT NOT NULL,
  reset_at TEXT NOT NULL,
  PRIMARY KEY (adapter, model_id)
);
