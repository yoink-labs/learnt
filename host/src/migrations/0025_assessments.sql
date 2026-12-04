CREATE TABLE assessment_versions (
  assessment_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  goal_id TEXT REFERENCES study_goals(lesson_id),
  definition_json TEXT NOT NULL,
  PRIMARY KEY (assessment_id, version)
) STRICT;

CREATE TABLE assessment_runs (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'finished')),
  state_json TEXT NOT NULL,
  FOREIGN KEY (assessment_id, version) REFERENCES assessment_versions(assessment_id, version)
) STRICT;

CREATE INDEX assessment_versions_goal ON assessment_versions(goal_id);
CREATE INDEX assessment_runs_version ON assessment_runs(assessment_id, version);

CREATE TABLE assessment_receipts (
  command_id TEXT PRIMARY KEY,
  payload_hash TEXT NOT NULL,
  result_json TEXT NOT NULL
) STRICT;

CREATE TRIGGER assessment_versions_immutable BEFORE UPDATE ON assessment_versions
BEGIN
  SELECT RAISE(ABORT, 'questionnaire versions are append-only');
END;
