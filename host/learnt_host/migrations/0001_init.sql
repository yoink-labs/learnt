-- 0001: lessons, turns, messages, command receipts, sequenced events, sessions.

CREATE TABLE lessons (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  last_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence >= 0)
);

CREATE TABLE turns (
  id                 TEXT PRIMARY KEY,
  lesson_id          TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  status             TEXT NOT NULL CHECK (status IN ('streaming', 'completed', 'interrupted', 'failed')),
  learner_message_id TEXT NOT NULL,
  adapter            TEXT NOT NULL,
  model              TEXT,
  created_at         TEXT NOT NULL,
  completed_at       TEXT
);
CREATE INDEX turns_lesson ON turns(lesson_id, created_at);
-- At most one streaming turn per lesson.
CREATE UNIQUE INDEX turns_one_streaming ON turns(lesson_id) WHERE status = 'streaming';

CREATE TABLE messages (
  id         TEXT PRIMARY KEY,
  lesson_id  TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  turn_id    TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
  author     TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  position   INTEGER NOT NULL
);
CREATE UNIQUE INDEX messages_lesson_position ON messages(lesson_id, position);

CREATE TABLE command_receipts (
  command_id   TEXT PRIMARY KEY,
  lesson_id    TEXT REFERENCES lessons(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE events (
  lesson_id   TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  sequence    INTEGER NOT NULL CHECK (sequence > 0),
  type        TEXT NOT NULL,
  command_id  TEXT,
  result_json TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  PRIMARY KEY (lesson_id, sequence)
) WITHOUT ROWID;

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at REAL NOT NULL
);
