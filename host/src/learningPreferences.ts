import { DEFAULT_LEARNING_PREFERENCES, studyDate, type InstructionPart, type LearningPreferences } from "@learnt/protocol";
import type { Database } from "./db.ts";

export function learningPreferences(db: Database) {
  const saved = Object.fromEntries(db.all("SELECT key, value_json FROM learning_preferences")
    .map((row) => [String(row.key), JSON.parse(String(row.value_json))]));
  return { values: { ...DEFAULT_LEARNING_PREFERENCES, studyDate, ...saved } as LearningPreferences, saved };
}

export function teachingPreferences(db: Database): InstructionPart[] {
  const { values, saved } = learningPreferences(db);
  const lines = [
    "explanation" in saved ? `Explanation length: ${values.explanation}.` : "",
    "examples" in saved ? `Introduce an example ${{ early: "early", "when-useful": "when useful", "after-explanation": "after the explanation" }[values.examples]}.` : "",
    "strategy" in saved ? `Default teaching strategy: ${values.strategy.replaceAll("-", " ")}.` : "",
    values.tutorEdits === "ask-first" ? "Ask for permission before changing the learner’s canvas." : "",
  ].filter(Boolean);
  return lines.length ? [{ source: "learning preferences", title: "Learning preferences", text: lines.join("\n"), setBy: "learner" }] : [];
}

export function studyTargetProgress(db: Database, values: LearningPreferences) {
  const today = localStudyDate(db);
  const monday = new Date(`${today}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const totals = db.get(
    `SELECT sum(CASE WHEN day = ? THEN active_ms ELSE 0 END) AS daily,
       sum(active_ms) AS weekly FROM study_time_days WHERE day BETWEEN ? AND ?`,
    today, monday.toISOString().slice(0, 10), today,
  );
  return {
    daily: { activeMs: Number(totals?.daily ?? 0), targetMinutes: values.dailyMinutes },
    weekly: { activeMs: Number(totals?.weekly ?? 0), targetMinutes: values.weeklyMinutes },
  };
}

export function localStudyDate(db: Database, instant = new Date()) {
  const zone = db.get("SELECT value_json FROM settings_profile WHERE key = 'timezone'")?.value_json;
  return studyDate(zone ? JSON.parse(String(zone)) as string : "UTC", instant);
}
