-- 0015: the question bank (S13).
--  * bank_cards: one saved card per question, saved by the learner or by a
--    tutor turn. Append-only: the prompt version, first answer and frozen
--    diagram are read from the question, its attempts and the canvas history,
--    which are themselves never edited.
--  * card_practice: the tutor turn a Practice request started, so the turn
--    knows which card the learner wants a fresh question for.
--  * questions.practice_of: a practice question names the card it practises.
--    It is a new question with its own attempts; the original is untouched.

CREATE TABLE bank_cards (
  id               TEXT PRIMARY KEY,
  lesson_id        TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  question_id      TEXT NOT NULL UNIQUE,
  question_version INTEGER NOT NULL,
  saved_by         TEXT NOT NULL CHECK (saved_by IN ('learner', 'tutor')),
  turn_id          TEXT REFERENCES turns(id),
  message_id       TEXT REFERENCES messages(id),
  reason           TEXT,
  note             TEXT,
  command_id       TEXT NOT NULL UNIQUE,
  sequence         INTEGER NOT NULL,
  created_at       TEXT NOT NULL,
  FOREIGN KEY (question_id, question_version) REFERENCES questions(id, version),
  CHECK ((saved_by = 'tutor') = (turn_id IS NOT NULL))
);
CREATE INDEX bank_cards_lesson ON bank_cards(lesson_id, sequence);

CREATE TRIGGER bank_cards_immutable BEFORE UPDATE ON bank_cards
BEGIN
  SELECT RAISE(ABORT, 'saved cards are append-only');
END;

CREATE TABLE card_practice (
  turn_id    TEXT PRIMARY KEY REFERENCES turns(id) ON DELETE CASCADE,
  card_id    TEXT NOT NULL REFERENCES bank_cards(id) ON DELETE CASCADE,
  lesson_id  TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE INDEX card_practice_card ON card_practice(card_id);

-- A new nullable column is not an update of existing rows, so the immutable-version trigger is unaffected.
ALTER TABLE questions ADD COLUMN practice_of TEXT REFERENCES bank_cards(id);
CREATE INDEX questions_practice ON questions(practice_of) WHERE practice_of IS NOT NULL;
