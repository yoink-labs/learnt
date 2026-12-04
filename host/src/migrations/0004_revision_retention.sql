-- Preserve history for retained lessons, including soft-deleted objects.
CREATE TRIGGER object_revisions_retain BEFORE DELETE ON object_revisions
WHEN EXISTS (SELECT 1 FROM lessons WHERE id = OLD.lesson_id)
BEGIN
  SELECT RAISE(ABORT, 'object revisions are append-only');
END;
