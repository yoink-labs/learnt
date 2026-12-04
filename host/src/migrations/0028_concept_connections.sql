CREATE TABLE concepts (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL UNIQUE
);

CREATE TABLE concept_connections (
  id TEXT PRIMARY KEY,
  from_concept INTEGER NOT NULL REFERENCES concepts(id),
  to_concept INTEGER NOT NULL REFERENCES concepts(id),
  relation TEXT NOT NULL,
  explanation TEXT NOT NULL,
  model TEXT NOT NULL,
  source_lesson TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  target_lesson TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  source_key TEXT NOT NULL,
  target_key TEXT NOT NULL,
  source_json TEXT NOT NULL,
  target_json TEXT NOT NULL,
  source_quote TEXT NOT NULL,
  target_quote TEXT NOT NULL,
  CHECK (from_concept <> to_concept),
  UNIQUE (from_concept, to_concept, relation, source_key, target_key)
);

CREATE INDEX concept_connections_to ON concept_connections(to_concept);
CREATE INDEX concept_connections_source_lesson ON concept_connections(source_lesson);
CREATE INDEX concept_connections_target_lesson ON concept_connections(target_lesson);
