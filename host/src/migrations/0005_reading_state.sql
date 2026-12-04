-- 0005 (S05 leave and resume): per-client, per-lesson reading state — the
-- composer draft, the transcript anchor and when the client last opened the
-- lesson. Canvas view state (viewport, selection, split) lives in its own
-- table; both are keyed by (client_id, lesson_id).
--
-- draft_at / anchor_at are the writing client's clock (ms since epoch): a
-- write older than the stored part is ignored, so a delayed save never
-- overwrites a newer one.

CREATE TABLE reading_state (
  client_id   TEXT NOT NULL,
  lesson_id   TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  draft       TEXT NOT NULL DEFAULT '',
  draft_at    INTEGER NOT NULL DEFAULT 0,
  anchor_json TEXT,
  anchor_at   INTEGER NOT NULL DEFAULT 0,
  opened_at   TEXT,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (client_id, lesson_id)
) WITHOUT ROWID;
CREATE INDEX reading_state_lesson ON reading_state(lesson_id, anchor_at);
CREATE INDEX reading_state_opened ON reading_state(client_id, opened_at);
