CREATE TABLE notebook_pages (
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  deleted INTEGER NOT NULL CHECK (deleted IN (0, 1)),
  PRIMARY KEY (lesson_id, id)
);

CREATE INDEX notebook_outline ON notebook_pages (lesson_id, deleted, position);

CREATE TABLE notebook_revisions (
  lesson_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  page_json TEXT,
  PRIMARY KEY (lesson_id, page_id, revision),
  FOREIGN KEY (lesson_id, page_id) REFERENCES notebook_pages(lesson_id, id) ON DELETE CASCADE
);

CREATE TABLE notebook_positions (
  lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  scroll_top INTEGER NOT NULL CHECK (scroll_top >= 0),
  PRIMARY KEY (lesson_id, client_id),
  FOREIGN KEY (lesson_id, page_id) REFERENCES notebook_pages(lesson_id, id) ON DELETE CASCADE
);
