CREATE TABLE study_objective_links (
  goal_id TEXT NOT NULL REFERENCES study_goals(lesson_id) DEFERRABLE INITIALLY DEFERRED,
  activity_id TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES study_goals(lesson_id),
  owner_activity_id TEXT NOT NULL,
  lesson_id TEXT REFERENCES lessons(id),
  PRIMARY KEY (goal_id, activity_id)
);
