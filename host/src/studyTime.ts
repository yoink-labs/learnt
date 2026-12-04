import { STUDY_PULSE_MS, type StudyTime, type StudyTimeUpdate } from "@learnt/protocol";
import { utcnow } from "./db.ts";
import { CommandRejected, type Store } from "./store.ts";

// Allow ordinary scheduling/network jitter. A gap beyond the lease is unobserved time.
const LEASE_MS = 2 * STUDY_PULSE_MS + 500;
type Lease = { lessonId: string; client: string; at: number };

export class StudyTimeStore {
  private lease: Lease | null = null;
  private get db() { return this.store.db; }

  constructor(private readonly store: Store, private readonly now = () => performance.now()) {}

  private read(lessonId: string, client: string, lease: Lease | null): StudyTime {
    const row = this.db.get("SELECT * FROM study_time WHERE lesson_id = ?", lessonId);
    const manualPaused = !!row?.paused;
    const goal = this.db.get(
      `SELECT lesson_id AS goal_id FROM study_goals WHERE lesson_id = ?
       UNION ALL SELECT goal_id FROM study_sessions WHERE lesson_id = ?
       UNION ALL SELECT goal_id FROM study_reviews WHERE lesson_id = ? LIMIT 1`, lessonId, lessonId, lessonId,
    );
    return {
      activeMs: Number(row?.active_ms ?? 0),
      goalId: goal ? String(goal.goal_id) : null,
      manualPaused,
      revision: Number(row?.correction_revision ?? 0),
      recording: !manualPaused && lease !== null && lease.lessonId === lessonId && lease.client === client,
    };
  }

  private liveLease(now: number): Lease | null {
    return this.lease && now - this.lease.at <= LEASE_MS ? this.lease : null;
  }

  get(lessonId: string, client: string): StudyTime {
    this.store.lessonRow(lessonId);
    return this.read(lessonId, client, this.liveLease(this.now()));
  }

  update(lessonId: string, update: StudyTimeUpdate): StudyTime {
    const now = Math.floor(this.now());
    let lease = this.liveLease(now);
    const state = this.db.write(() => {
      this.store.lessonRow(lessonId);
      const current = this.read(lessonId, update.client, lease);
      const controlsLease = current.recording || ((update.kind === "pause" || update.kind === "correct") && lease?.lessonId === lessonId);

      if (controlsLease && lease) {
        const elapsed = Math.max(0, now - lease.at);
        this.db.run("UPDATE study_time SET active_ms = active_ms + ? WHERE lesson_id = ?", elapsed, lessonId);
        lease = { ...lease, at: now };
      }

      if (update.kind === "correct") {
        if (current.revision !== update.expectedRevision) {
          throw new CommandRejected("study_time_changed", "Study time was corrected elsewhere. Reopen the editor to use the current total.", 409);
        }
        const corrected = update.minutes * 60_000;
        const previous = this.read(lessonId, update.client, lease).activeMs;
        const revision = current.revision + 1;
        this.db.run(
          `INSERT INTO study_time (lesson_id, active_ms, correction_revision) VALUES (?, ?, ?)
           ON CONFLICT (lesson_id) DO UPDATE SET active_ms = excluded.active_ms, correction_revision = excluded.correction_revision`,
          lessonId, corrected, revision,
        );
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
      if (!lease && (update.kind === "resume" || (update.kind === "pulse" && !current.manualPaused))) {
        this.db.run("INSERT OR IGNORE INTO study_time (lesson_id) VALUES (?)", lessonId);
        lease = { lessonId, client: update.client, at: now };
      }
      return this.read(lessonId, update.client, lease);
    });
    this.lease = lease;
    return state;
  }
}
