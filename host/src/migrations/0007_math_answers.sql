ALTER TABLE messages ADD COLUMN purpose TEXT
  CHECK (purpose IS NULL OR (purpose = 'math_answer' AND author = 'learner'));
