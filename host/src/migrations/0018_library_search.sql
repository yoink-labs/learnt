-- 0018: library search (S14).
--  * search_entries: one row per searchable item (a lesson title, a message, a
--    question prompt, a saved card or a canvas object), keyed by its stable ID.
--    `revision` is the object revision or question version that was indexed,
--    so a result can name exactly what was found.
--  * search_text: FTS5 over the entry's title, its own text and its context
--    (labels attached to a shape, photo transcriptions, words for the shape
--    itself such as "circle" for a ring). rowid = search_entries.id.
--  * search_latex: the entry's equations, LaTeX with whitespace removed, in a
--    case-sensitive trigram index so an equation is found by any part of it.
-- The host keeps both indexes current from each sequenced lesson event, in
-- the event's own transaction. This migration's TypeScript step rebuilds them
-- for an existing library (see search.ts, rebuildSearchIndex).

CREATE TABLE search_entries (
  id        INTEGER PRIMARY KEY,
  kind      TEXT NOT NULL CHECK (kind IN ('lesson', 'message', 'question', 'diagram', 'card')),
  ref_id    TEXT NOT NULL,
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  revision  INTEGER NOT NULL CHECK (revision >= 0),
  label     TEXT NOT NULL,
  UNIQUE (kind, ref_id)
);
CREATE INDEX search_entries_lesson ON search_entries(lesson_id);

CREATE VIRTUAL TABLE search_text USING fts5(title, body, context, tokenize = 'porter unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE search_latex USING fts5(latex, tokenize = 'trigram case_sensitive 1');

CREATE TRIGGER search_entries_forget AFTER DELETE ON search_entries
BEGIN
  DELETE FROM search_text WHERE rowid = OLD.id;
  DELETE FROM search_latex WHERE rowid = OLD.id;
END;
