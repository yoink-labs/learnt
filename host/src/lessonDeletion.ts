import type { Database } from "./db.ts";
import type { LessonDeletionPreview } from "@learnt/protocol";
import { CommandRejected, payloadHash, type Store } from "./store.ts";

export function lessonDeletionPreview(store: Store, lessonId: string): LessonDeletionPreview {
  return store.db.read(() => deletionDetails(store.db, lessonId));
}

function deletionDetails(db: Database, id: string): LessonDeletionPreview {
  const row = db.get(`SELECT title, last_sequence,
    (SELECT COUNT(*) FROM messages WHERE lesson_id = l.id) AS messages,
    (SELECT COUNT(*) FROM canvas_objects WHERE lesson_id = l.id AND deleted = 0) AS canvas_objects,
    (SELECT COUNT(*) FROM notebook_pages WHERE lesson_id = l.id AND deleted = 0) AS notebook_pages,
    (SELECT COUNT(*) FROM chess_analyses a JOIN object_revisions r USING (object_id, revision)
      WHERE r.lesson_id = l.id) AS chess_analyses,
    (SELECT COUNT(*) FROM attempts WHERE lesson_id = l.id) AS attempts,
    EXISTS (SELECT 1 FROM turns WHERE lesson_id = l.id AND status = 'streaming') AS busy,
    (SELECT COUNT(*) FROM bank_cards WHERE lesson_id = l.id) AS cards,
    (SELECT COUNT(*) FROM question_evidence WHERE lesson_id = l.id) +
      (SELECT COUNT(*) FROM observations WHERE lesson_id = l.id) AS evidence,
    (SELECT COUNT(*) FROM concept_connections WHERE source_lesson = l.id OR target_lesson = l.id) AS concept_links,
    EXISTS (SELECT 1 FROM study_goals WHERE lesson_id = l.id)
      OR EXISTS (SELECT 1 FROM study_sessions WHERE lesson_id = l.id)
      OR EXISTS (SELECT 1 FROM study_reviews WHERE lesson_id = l.id)
      OR EXISTS (SELECT 1 FROM study_objective_links WHERE lesson_id = l.id) AS study,
    EXISTS (SELECT 1 FROM events WHERE type = 'exploration.origin'
      AND (lesson_id = l.id OR json_extract(result_json, '$.parentId') = l.id)) AS explorations,
    EXISTS (SELECT 1 FROM questions q JOIN observations o ON o.id = q.target_observation_id
      WHERE o.lesson_id = l.id AND q.lesson_id <> l.id)
      OR EXISTS (SELECT 1 FROM questions q JOIN questions original ON original.id = q.fresh_for
        WHERE original.lesson_id = l.id AND q.lesson_id <> l.id)
      OR EXISTS (SELECT 1 FROM observations correction JOIN observations original ON original.id = correction.supersedes_id
        WHERE original.lesson_id = l.id AND correction.lesson_id <> l.id) AS linked_work
    FROM lessons l WHERE id = ?`, id);
  if (!row) throw new CommandRejected("not_found", "Lesson not found.", 404);
  const blocked = row.busy ? "Wait for the tutor to finish this lesson’s active turn." :
    row.cards ? "This lesson contains saved question cards. Keep the lesson to preserve their frozen evidence." :
      row.study ? "This lesson belongs to a study plan. Archive it to keep the planning history." :
        row.explorations ? "This lesson is linked to an exploration. Keep it to preserve its return point." :
          row.linked_work ? "Another lesson uses this lesson’s work. Archive it to preserve the linked evidence." : null;
  // A draft save can change what deletion removes without creating a lesson event.
  // Cursor and reading-position changes leave the saved material unchanged.
  const savedDrafts = db.all(
    "SELECT client_id, draft FROM reading_state WHERE lesson_id = ? AND draft <> '' ORDER BY client_id",
    id,
  );
  const answerDrafts = db.all(
    `SELECT question_id, question_version, answer_json FROM question_answer_drafts
     WHERE lesson_id = ? AND (json_extract(answer_json, '$.answer') <> '' OR json_array_length(answer_json, '$.choices') > 0)
     ORDER BY question_id, question_version`,
    id,
  );
  const result = {
    id, title: String(row.title), messages: Number(row.messages), canvasObjects: Number(row.canvas_objects),
    notebookPages: Number(row.notebook_pages), attempts: Number(row.attempts), cards: Number(row.cards),
    drafts: savedDrafts.length + answerDrafts.length,
    evidence: Number(row.evidence), conceptLinks: Number(row.concept_links), chessAnalyses: Number(row.chess_analyses), blocked,
  };
  return { ...result, confirmation: payloadHash(id, { ...result, sequence: Number(row.last_sequence), savedDrafts, answerDrafts }) };
}

export function deleteLibraryLesson(store: Store, id: string, confirmation: unknown) {
  store.db.write(() => {
    const preview = deletionDetails(store.db, id);
    if (preview.blocked) throw new CommandRejected("lesson_in_use", preview.blocked, 409);
    if (confirmation !== preview.confirmation) {
      throw new CommandRejected("lesson_changed", "Review the current deletion preview before deleting this lesson.", 409);
    }
    try {
      store.db.run("DELETE FROM learner_guidance WHERE lesson_id = ?", id);
      store.db.run("DELETE FROM settings_focus WHERE focus_id = ?", `lesson:${id}`);
      store.db.run("DELETE FROM lessons WHERE id = ?", id);
    } catch (failure) {
      if ((failure as { errcode?: number }).errcode === 787) {
        throw new CommandRejected("lesson_in_use", "Other saved work still references this lesson.", 409);
      }
      throw failure;
    }
  });
}
