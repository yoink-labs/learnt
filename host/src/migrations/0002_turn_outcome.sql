-- 0002: keep why a turn stopped on the turn itself, so a snapshot (not only the
-- event log) can show "you stopped this" versus "learnt restarted", and a failed
-- turn's recovery hint (retry, choose_model, sign_in, …) after a reload.

ALTER TABLE turns ADD COLUMN stop_reason TEXT;
ALTER TABLE turns ADD COLUMN error_json TEXT;

UPDATE turns SET stop_reason = (
  SELECT json_extract(e.result_json, '$.reason') FROM events e
  WHERE e.lesson_id = turns.lesson_id AND e.type = 'turn.interrupted' AND json_extract(e.result_json, '$.turn.id') = turns.id
) WHERE status = 'interrupted';

UPDATE turns SET error_json = (
  SELECT json_extract(e.result_json, '$.error') FROM events e
  WHERE e.lesson_id = turns.lesson_id AND e.type = 'turn.failed' AND json_extract(e.result_json, '$.turn.id') = turns.id
) WHERE status = 'failed';
