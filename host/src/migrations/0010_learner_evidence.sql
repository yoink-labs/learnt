-- 0010: learner evidence on questions (S11).
--  * questions: the skill a question tests, its progressive hints and the
--    reveal text (both kept on the host until asked for).
--  * attempts: a revision links to the attempt it follows; the original stays.
--  * question_evidence: append-only clarification, thought, hint, reveal, skip
--    and correction records. A correction names the attempt it re-reads and
--    the correction it supersedes; it never edits the attempt.
--  * question_drafts: the learner's unsent text, latest only, not evidence.

ALTER TABLE questions ADD COLUMN skill_id TEXT;
ALTER TABLE questions ADD COLUMN skill_label TEXT;
ALTER TABLE questions ADD COLUMN hints_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE questions ADD COLUMN solution TEXT;

ALTER TABLE attempts ADD COLUMN revision_of TEXT REFERENCES attempts(id);

-- Attempts made before S11: every later attempt on a question revises the one before it.
DROP TRIGGER attempts_immutable;
UPDATE attempts SET revision_of = (
  SELECT p.id FROM attempts p WHERE p.question_id = attempts.question_id AND p.number = attempts.number - 1
);
CREATE TRIGGER attempts_immutable BEFORE UPDATE ON attempts
BEGIN
  SELECT RAISE(ABORT, 'attempts are append-only');
END;

CREATE TABLE question_evidence (
  id               TEXT PRIMARY KEY,
  lesson_id        TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  question_id      TEXT NOT NULL,
  question_version INTEGER NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('clarification', 'thought', 'hint', 'reveal', 'skip', 'correction')),
  author           TEXT NOT NULL CHECK (author IN ('learner', 'tutor')),
  turn_id          TEXT REFERENCES turns(id),
  message_id       TEXT REFERENCES messages(id),
  -- Learner text (clarification, thought, correction), or the hint / reveal text that was shown.
  text             TEXT,
  hint_level       INTEGER CHECK (hint_level IS NULL OR hint_level >= 1),
  reason           TEXT,
  attempt_id       TEXT REFERENCES attempts(id),
  interpretation   TEXT CHECK (interpretation IS NULL OR interpretation IN ('unknown', 'difficulty', 'with_help', 'independent')),
  supersedes_id    TEXT REFERENCES question_evidence(id),
  command_id       TEXT NOT NULL UNIQUE,
  sequence         INTEGER NOT NULL,
  created_at       TEXT NOT NULL,
  FOREIGN KEY (question_id, question_version) REFERENCES questions(id, version),
  CHECK ((author = 'tutor') = (turn_id IS NOT NULL)),
  CHECK ((kind = 'hint') = (hint_level IS NOT NULL)),
  CHECK ((kind = 'correction') = (attempt_id IS NOT NULL AND interpretation IS NOT NULL)),
  CHECK (kind = 'skip' OR text IS NOT NULL)
);
CREATE INDEX question_evidence_question ON question_evidence(question_id, sequence);
CREATE INDEX question_evidence_lesson ON question_evidence(lesson_id, sequence);
-- One record per hint level: a hint is shown once and stays recorded.
CREATE UNIQUE INDEX question_evidence_hint_level ON question_evidence(question_id, hint_level) WHERE kind = 'hint';

CREATE TRIGGER question_evidence_immutable BEFORE UPDATE ON question_evidence
BEGIN
  SELECT RAISE(ABORT, 'question evidence is append-only');
END;
CREATE TRIGGER question_evidence_retain BEFORE DELETE ON question_evidence
WHEN EXISTS (SELECT 1 FROM lessons WHERE id = OLD.lesson_id)
BEGIN
  SELECT RAISE(ABORT, 'question evidence is append-only');
END;

CREATE TABLE question_drafts (
  question_id TEXT PRIMARY KEY,
  lesson_id   TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  text        TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
