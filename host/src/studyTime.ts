import { STUDY_PULSE_MS, type LearningPreferences, type StudyTime, type StudyTimeUpdate } from "@learnt/protocol";
import { learningPreferences, localStudyDate, studyTargetProgress } from "./learningPreferences.ts";
import { utcnow } from "./db.ts";
import { CommandRejected, type Store } from "./store.ts";

// Allow ordinary scheduling/network jitter. A gap beyond the lease is unobserved time.
const LEASE_MS = 2 * STUDY_PULSE_MS + 500;
type Lease = { lessonId: string; client: string; at: number };

export class StudyTimeStore {
  private lease: Lease | null = null;
  private get db() { return this.store.db; }

  constructor(private readonly store: Store, private readonly now = () => performance.now()) {}

  private read(lessonId: string, client: string, lease: Lease | null, prefs: LearningPreferences): StudyTime {
    const row = this.db.get("SELECT * FROM study_time WHERE lesson_id = ?", lessonId);
    const manualPaused = !!row?.paused;
    const goal = this.db.get(
      `SELECT lesson_id AS goal_id FROM study_goals WHERE lesson_id = ? AND deleted_at IS NULL
       UNION ALL SELECT s.goal_id FROM study_sessions s JOIN study_goals g ON g.lesson_id = s.goal_id WHERE s.lesson_id = ? AND g.deleted_at IS NULL
       UNION ALL SELECT r.goal_id FROM study_reviews r JOIN study_goals g ON g.lesson_id = r.goal_id WHERE r.lesson_id = ? AND g.deleted_at IS NULL LIMIT 1`, lessonId, lessonId, lessonId,
    );
    const targetProgress = prefs.tracking && prefs.reminders && (prefs.dailyMinutes || prefs.weeklyMinutes)
      ? studyTargetProgress(this.db, prefs) : null;
    return {
      ...(targetProgress ? { targetProgress } : {}),
      activeMs: Number(row?.active_ms ?? 0),
      goalId: goal ? String(goal.goal_id) : null,
      manualPaused,
      revision: Number(row?.correction_revision ?? 0),
      tracking: prefs.tracking, idleSeconds: prefs.idleSeconds, focusLossSeconds: prefs.focusLossSeconds,
      recording: prefs.tracking && !manualPaused && lease !== null && lease.lessonId === lessonId && lease.client === client,
    };
  }

  private liveLease(now: number): Lease | null {
    return this.lease && now - this.lease.at <= LEASE_MS ? this.lease : null;
  }

  get(lessonId: string, client: string): StudyTime {
    this.store.lessonRow(lessonId);
    return this.read(lessonId, client, this.liveLease(this.now()), learningPreferences(this.db).values);
  }

  private credit(lessonId: string, ms: number) {
    if (ms === 0) return;
    const day = localStudyDate(this.db);
    this.db.run(`INSERT INTO study_time_days VALUES (?, ?, ?)
      ON CONFLICT (lesson_id, day) DO UPDATE SET active_ms = active_ms + excluded.active_ms`, lessonId, day, ms);
  }

  private adjustDays(lessonId: string, delta: number) {
    if (delta >= 0) {
      this.credit(lessonId, delta);
      return;
    }
    let remaining = -delta;
    for (const row of this.db.all("SELECT day, active_ms FROM study_time_days WHERE lesson_id = ? ORDER BY day DESC", lessonId)) {
      const debit = Math.min(remaining, Number(row.active_ms));
      this.db.run("UPDATE study_time_days SET active_ms = active_ms - ? WHERE lesson_id = ? AND day = ?", debit, lessonId, String(row.day));
      remaining -= debit;
      if (!remaining) break;
    }
  }

  trackingChanged() {
    if (!learningPreferences(this.db).values.tracking) this.lease = null;
  }

  update(lessonId: string, update: StudyTimeUpdate): StudyTime {
    const now = Math.floor(this.now());
    let lease = this.liveLease(now);
    const state = this.db.write(() => {
      this.store.lessonRow(lessonId);
      const prefs = learningPreferences(this.db).values;
      if (!prefs.tracking) lease = null;
      const current = this.read(lessonId, update.client, lease, prefs);
      const controlsLease = current.recording || ((update.kind === "pause" || update.kind === "correct") && lease?.lessonId === lessonId);

      if (controlsLease && lease) {
        const elapsed = Math.max(0, now - lease.at);
        this.db.run("UPDATE study_time SET active_ms = active_ms + ? WHERE lesson_id = ?", elapsed, lessonId);
        this.credit(lessonId, elapsed);
        lease = { ...lease, at: now };
      }

      if (update.kind === "correct") {
        if (current.revision !== update.expectedRevision) {
          throw new CommandRejected("study_time_changed", "Study time was corrected elsewhere. Reopen the editor to use the current total.", 409);
        }
        const corrected = update.minutes * 60_000;
        const previous = this.read(lessonId, update.client, lease, prefs).activeMs;
        const revision = current.revision + 1;
        this.db.run(
          `INSERT INTO study_time (lesson_id, active_ms, correction_revision) VALUES (?, ?, ?)
           ON CONFLICT (lesson_id) DO UPDATE SET active_ms = excluded.active_ms, correction_revision = excluded.correction_revision`,
          lessonId, corrected, revision,
        );
        this.adjustDays(lessonId, corrected - previous);
        this.db.run("INSERT INTO study_time_corrections VALUES (?, ?, ?, ?, ?)", lessonId, revision, previous, corrected, utcnow());
      }

      if (update.kind === "pause" || update.kind === "resume") {
        this.db.run(
          `INSERT INTO study_time (lesson_id, paused) VALUES (?, ?)
           ON CONFLICT (lesson_id) DO UPDATE SET paused = excluded.paused`,
          lessonId, Number(update.kind === "pause"),
        );
      }

      if (controlsLease && (update.kind === "stop" || update.kind === "pause")) lease = null;
      if (prefs.tracking && !lease && (update.kind === "resume" || (update.kind === "pulse" && !current.manualPaused))) {
        this.db.run("INSERT OR IGNORE INTO study_time (lesson_id) VALUES (?)", lessonId);
        lease = { lessonId, client: update.client, at: now };
      }
      return this.read(lessonId, update.client, lease, prefs);
    });
    this.lease = lease;
    return state;
  }
}
