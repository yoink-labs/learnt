CREATE TABLE pack_lessons (
  package_id TEXT NOT NULL,
  version TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL UNIQUE REFERENCES lessons(id) ON DELETE CASCADE,
  material_json TEXT NOT NULL,
  PRIMARY KEY (package_id, version, activity_id)
);
