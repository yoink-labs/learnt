-- Search rows are derived data. Expand S14's entry kinds and rebuild from the library.
DROP TRIGGER search_entries_forget;
DROP TABLE search_entries;
DELETE FROM search_text;
DELETE FROM search_latex;

CREATE TABLE search_entries (
  id        INTEGER PRIMARY KEY,
  kind      TEXT NOT NULL CHECK (kind IN ('lesson', 'message', 'question', 'diagram', 'card', 'notebook')),
  ref_id    TEXT NOT NULL,
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  revision  INTEGER NOT NULL CHECK (revision >= 0),
  label     TEXT NOT NULL,
  UNIQUE (kind, ref_id)
);
CREATE INDEX search_entries_lesson ON search_entries(lesson_id);

CREATE TRIGGER search_entries_forget AFTER DELETE ON search_entries
BEGIN
  DELETE FROM search_text WHERE rowid = OLD.id;
  DELETE FROM search_latex WHERE rowid = OLD.id;
END;
