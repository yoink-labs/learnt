CREATE TABLE settings_events (
  sequence INTEGER PRIMARY KEY,
  command_id TEXT UNIQUE NOT NULL,
  changed_at TEXT NOT NULL,
  edit_json TEXT NOT NULL
);

CREATE TABLE settings_profile (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);

CREATE TABLE settings_prompt_versions (
  prompt_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  PRIMARY KEY (prompt_id, version)
);

CREATE TABLE settings_default_prompt (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  prompt_id TEXT NOT NULL
);

CREATE TABLE settings_focus (
  focus_id TEXT PRIMARY KEY,
  prompt_id TEXT,
  override TEXT NOT NULL
);

CREATE INDEX settings_recent_routes ON turns (created_at DESC, id DESC) WHERE route_json IS NOT NULL;
