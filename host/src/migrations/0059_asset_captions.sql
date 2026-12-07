-- A caption belongs to a lesson's use of a file or PDF page.
ALTER TABLE lesson_assets ADD COLUMN caption TEXT NOT NULL DEFAULT '';

-- Keep the existing index rows and extend the entry kind constraint.
DROP TRIGGER search_entries_forget;
DROP INDEX search_entries_lesson;
ALTER TABLE search_entries RENAME TO search_entries_before_captions;

CREATE TABLE search_entries (
  id        INTEGER PRIMARY KEY,
  kind      TEXT NOT NULL CHECK (kind IN ('lesson', 'message', 'question', 'diagram', 'card', 'notebook', 'asset')),
  ref_id    TEXT NOT NULL,
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  revision  INTEGER NOT NULL CHECK (revision >= 0),
  label     TEXT NOT NULL,
  UNIQUE (kind, ref_id)
);
INSERT INTO search_entries SELECT * FROM search_entries_before_captions;
DROP TABLE search_entries_before_captions;
CREATE INDEX search_entries_lesson ON search_entries(lesson_id);

CREATE TRIGGER search_entries_forget AFTER DELETE ON search_entries
BEGIN
  DELETE FROM search_text WHERE rowid = OLD.id;
  DELETE FROM search_latex WHERE rowid = OLD.id;
END;
