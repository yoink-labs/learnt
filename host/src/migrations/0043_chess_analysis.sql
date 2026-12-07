CREATE TABLE chess_analyses (
  object_id   TEXT NOT NULL,
  revision    INTEGER NOT NULL,
  search_json TEXT NOT NULL,
  PRIMARY KEY (object_id, revision),
  FOREIGN KEY (object_id, revision) REFERENCES object_revisions(object_id, revision) ON DELETE CASCADE
) WITHOUT ROWID;
