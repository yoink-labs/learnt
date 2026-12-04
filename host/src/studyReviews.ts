import { studyDate, type ReviewInterval, type StudyActivity, type StudyReview } from "@learnt/protocol";
import type { Database } from "./db.ts";
import { nextReviewDate } from "./scheduleStudy.ts";

type TimelineGoal = { id: string; today: string; timezone: string; intervals: readonly ReviewInterval[]; activities: readonly StudyActivity[] };

/** A review needs a correct first submission on a new problem, with no answer help or grading feedback. */
export function reviewTimeline(db: Database, goal: TimelineGoal, assessmentAnchors: ReadonlyMap<string, string>): StudyReview[] {
  const anchors = new Map(assessmentAnchors);
  for (const row of db.all(
    `SELECT COALESCE(q.skill_id, q.id) AS skill_id, MIN(a.submitted_at) AS submitted_at
       FROM study_sessions s JOIN attempts a USING (lesson_id)
       JOIN questions q ON q.id = a.question_id AND q.version = a.question_version
       WHERE s.goal_id = ? AND json_extract(a.result_json, '$.status') <> 'ungraded'
       GROUP BY COALESCE(q.skill_id, q.id)`, goal.id,
  )) {
    const skillId = String(row.skill_id);
    const submitted = String(row.submitted_at);
    const previous = anchors.get(skillId);
    if (!previous || submitted < previous) anchors.set(skillId, submitted);
  }

  const saved = db.all("SELECT * FROM study_reviews WHERE goal_id = ? ORDER BY step", goal.id);
  const timeline: StudyReview[] = [];
  const seen = new Set<string>();
  for (const activity of goal.activities) {
    const { skillId } = activity;
    if (seen.has(skillId)) continue;
    seen.add(skillId);
    let anchor = anchors.get(skillId);
    if (!anchor) continue;
    const started = new Map(saved.filter((row) => row.skill_id === skillId).map((row) => [Number(row.step), row]));
    for (let step = 0; step < goal.intervals.length || started.has(step); step++) {
      const row = started.get(step);
      const lessonId = row ? String(row.lesson_id) : null;
      const due = row ? String(row.due_date) : nextReviewDate(studyDate(goal.timezone, new Date(anchor)), goal.intervals[step]!);
      const submitted = lessonId ? db.get(
        `SELECT a.id, a.submitted_at FROM attempts a
           JOIN questions q ON q.id = a.question_id AND q.version = a.question_version
           JOIN turns t ON t.id = q.turn_id
           JOIN study_review_turns r ON r.message_id = t.learner_message_id AND r.lesson_id = a.lesson_id
           WHERE a.lesson_id = ? AND q.skill_id = ? AND json_extract(a.result_json, '$.correct') = 1
             AND NOT EXISTS (SELECT 1 FROM attempts prior
               WHERE prior.question_id = a.question_id AND prior.number < a.number
                 AND json_extract(prior.result_json, '$.status') <> 'ungraded')
             AND NOT EXISTS (SELECT 1 FROM json_each(a.assistance_json) WHERE json_extract(value, '$.kind') <> 'clarification')
           ORDER BY a.sequence LIMIT 1`, lessonId, skillId,
      ) : undefined;
      timeline.push({
        activityId: activity.id, title: activity.title, step, due, lessonId,
        needsFresh: !!lessonId && !submitted && reviewNeedsFresh(db, lessonId),
        attemptId: submitted ? String(submitted.id) : null,
        status: submitted ? "completed" : due < goal.today ? "overdue" : due === goal.today ? "due" : "upcoming",
      });
      if (!submitted) break;
      anchor = String(submitted.submitted_at);
    }
  }
  return timeline.sort((a, b) => Number(a.status === "completed") - Number(b.status === "completed") || a.due.localeCompare(b.due));
}

function reviewNeedsFresh(db: Database, lessonId: string): boolean {
  const turn = db.get(
    `SELECT t.id, t.status FROM study_review_turns r JOIN turns t ON t.learner_message_id = r.message_id
       WHERE r.lesson_id = ? ORDER BY r.exercise DESC, t.rowid DESC LIMIT 1`, lessonId,
  );
  if (turn?.status !== "completed") return false;
  const question = db.get(
    "SELECT id, version FROM questions WHERE turn_id = ? ORDER BY sequence DESC LIMIT 1", turn.id!,
  );
  if (!question) return true;
  return !!db.get(`SELECT 1 FROM attempts WHERE question_id = ? AND question_version = ?
    AND json_extract(result_json, '$.status') <> 'ungraded'`, question.id!, question.version!) ||
    !!db.get("SELECT 1 FROM question_evidence WHERE question_id = ? AND question_version = ? AND kind = 'skip'", question.id!, question.version!);
}

export function reviewPrompts(db: Database, goalId: string, skillId: string, lessonId: string, exercise: number, limit = -1): string[] {
  const classroom = db.all(
    `SELECT DISTINCT q.prompt FROM questions q
       WHERE q.skill_id = ? AND (
         q.lesson_id IN (SELECT lesson_id FROM study_sessions WHERE goal_id = ?)
         OR q.lesson_id IN (SELECT lesson_id FROM study_reviews WHERE goal_id = ?)
       ) AND NOT EXISTS (
         SELECT 1 FROM study_review_turns r JOIN turns t ON t.learner_message_id = r.message_id
           WHERE r.lesson_id = ? AND r.exercise >= ? AND t.id = q.turn_id
       ) ORDER BY q.created_at DESC LIMIT ?`, skillId, goalId, goalId, lessonId, exercise, limit,
  );
  const assessments = db.all(
    `SELECT DISTINCT json_extract(item.value, '$.question.prompt') AS prompt
       FROM assessment_versions v, json_each(v.definition_json, '$.items') item
       WHERE v.goal_id = ? AND json_extract(item.value, '$.question.skill.id') = ?
         AND EXISTS (SELECT 1 FROM assessment_runs r WHERE r.assessment_id = v.assessment_id
           AND r.version = v.version AND r.state = 'finished') LIMIT ?`, goalId, skillId, limit,
  );
  return [...classroom, ...assessments].map(({ prompt }) => String(prompt));
}
