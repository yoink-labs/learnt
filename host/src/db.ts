/** SQLite access: one connection, foreign keys on, versioned migrations, serialized writes. */
import { join } from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType, SQLInputValue } from "node:sqlite";
import init0001 from "./migrations/0001_init.sql";
import turnOutcome0002 from "./migrations/0002_turn_outcome.sql";
import revisionRetention0004 from "./migrations/0004_revision_retention.sql";
import canvas0003 from "./migrations/0003_canvas.sql";
import readingState0005 from "./migrations/0005_reading_state.sql";
import mathAnswers0007 from "./migrations/0007_math_answers.sql";
import imageAssets0011 from "./migrations/0011_image_assets.sql";
import discussion0009 from "./migrations/0009_discussion.sql";
import annotations0006 from "./migrations/0006_annotations.sql";
import ringsQuestions0008 from "./migrations/0008_rings_questions.sql";
import learnerEvidence0010 from "./migrations/0010_learner_evidence.sql";
import observations0012 from "./migrations/0012_observations.sql";
import studyPlans0013 from "./migrations/0013_study_plans.sql";
import tutorRouting0014 from "./migrations/0014_tutor_routing.sql";
import studyTracking0030 from "./migrations/0030_study_tracking.sql";
import learningSettings0033 from "./migrations/0033_learning_settings.sql";
import assessments0025 from "./migrations/0025_assessments.sql";
import questionBank0015 from "./migrations/0015_question_bank.sql";
import notebook0016 from "./migrations/0016_notebook.sql";
import lessonAssets0017 from "./migrations/0017_lesson_assets.sql";
import librarySearch0018 from "./migrations/0018_library_search.sql";
import conceptConnections0028 from "./migrations/0028_concept_connections.sql";
import notebookSearch0029 from "./migrations/0029_notebook_search.sql";
import codeRuns0034 from "./migrations/0034_code_runs.sql";
import classroomAnswerFormats0048 from "./migrations/0048_classroom_answer_formats.sql";
import studyObjectives0036 from "./migrations/0036_study_objectives.sql";
import chessAnalysis0043 from "./migrations/0043_chess_analysis.sql";
import learningLifecycle0045 from "./migrations/0045_learning_lifecycle.sql";
import draftSelection0046 from "./migrations/0046_draft_selection.sql";
import lessonGlossary0047 from "./migrations/0047_lesson_glossary.sql";
import freeformPractice0051 from "./migrations/0051_freeform_practice.sql";
import codeRunPrediction0035 from "./migrations/0035_code_run_prediction.sql";
import { rebuildSearchIndex } from "./search.ts";
import sharedFocus0023 from "./migrations/0023_shared_focus.sql";
import settings0019 from "./migrations/0019_settings.sql";
import coaching0020 from "./migrations/0020_coaching.sql";
import chess0022 from "./migrations/0022_chess.sql";
import packages0021 from "./migrations/0021_packages.sql";
import packLessons0026 from "./migrations/0026_pack_lessons.sql";
import packageUninstall0053 from "./migrations/0053_package_uninstall.sql";
import selectedQuestion0058 from "./migrations/0058_selected_question.sql";
import assetCaptions0059 from "./migrations/0059_asset_captions.sql";
import bankObjectiveLesson0060 from "./migrations/0060_bank_objective_lesson.sql";
import remoteDevices0061 from "./migrations/0061_remote_devices.sql";
import offlinePractice0032 from "./migrations/0032_offline_practice.sql";
import devices0024 from "./migrations/0024_devices.sql";

/**
 * A migration: its file name and SQL, and optionally a step that runs after
 * the SQL in the same transaction (for work SQL alone can't do, such as
 * parsing math to rebuild the search index).
 */
export type Migration = readonly [name: string, sql: string, after?: (db: Database) => void];

/**
 * Migrations in order. Add new files here; names are `NNNN_snake_case.sql`
 * with unique, ascending numbers. Numbers may be reserved by work in flight,
 * so a gap is allowed; a missing migration is applied when it arrives.
 */
export const MIGRATIONS: ReadonlyArray<Migration> = [
  ["0001_init.sql", init0001],
  ["0002_turn_outcome.sql", turnOutcome0002],
  ["0003_canvas.sql", canvas0003],
  ["0004_revision_retention.sql", revisionRetention0004],
  ["0005_reading_state.sql", readingState0005],
  ["0006_annotations.sql", annotations0006],
  ["0007_math_answers.sql", mathAnswers0007],
  ["0008_rings_questions.sql", ringsQuestions0008],
  ["0009_discussion.sql", discussion0009],
  ["0010_learner_evidence.sql", learnerEvidence0010],
  ["0011_image_assets.sql", imageAssets0011],
  ["0012_observations.sql", observations0012],
  ["0013_study_plans.sql", studyPlans0013],
  ["0014_tutor_routing.sql", tutorRouting0014],
  ["0015_question_bank.sql", questionBank0015],
  ["0016_notebook.sql", notebook0016],
  ["0017_lesson_assets.sql", lessonAssets0017],
  ["0018_library_search.sql", librarySearch0018, (db) => rebuildSearchIndex(db, { includeNotebook: false, includeAssetCaptions: false })],
  ["0019_settings.sql", settings0019],
  ["0020_coaching.sql", coaching0020],
  ["0021_packages.sql", packages0021],
  ["0022_chess.sql", chess0022],
  ["0023_shared_focus.sql", sharedFocus0023],
  ["0024_devices.sql", devices0024],
  ["0025_assessments.sql", assessments0025],
  ["0026_pack_lessons.sql", packLessons0026],
  ["0028_concept_connections.sql", conceptConnections0028],
  ["0029_notebook_search.sql", notebookSearch0029, (db) => rebuildSearchIndex(db, { includeAssetCaptions: false })],
  ["0030_study_tracking.sql", studyTracking0030],
  ["0032_offline_practice.sql", offlinePractice0032],
  ["0033_learning_settings.sql", learningSettings0033],
  ["0034_code_runs.sql", codeRuns0034],
  ["0035_code_run_prediction.sql", codeRunPrediction0035],
  ["0036_study_objectives.sql", studyObjectives0036],
  ["0043_chess_analysis.sql", chessAnalysis0043],
  ["0045_learning_lifecycle.sql", learningLifecycle0045],
  ["0046_draft_selection.sql", draftSelection0046],
  ["0047_lesson_glossary.sql", lessonGlossary0047],
  ["0048_classroom_answer_formats.sql", classroomAnswerFormats0048],
  ["0051_freeform_practice.sql", freeformPractice0051],
  ["0053_package_uninstall.sql", packageUninstall0053],
  ["0058_selected_question.sql", selectedQuestion0058],
  ["0059_asset_captions.sql", assetCaptions0059],
  ["0060_bank_objective_lesson.sql", bankObjectiveLesson0060],
  ["0061_remote_devices.sql", remoteDevices0061],
];

/**
 * A migration that rebuilds a table other tables reference starts with this
 * line. Foreign keys are switched off around its transaction (SQLite ignores
 * the pragma inside one) and the whole library is checked before continuing.
 */
const FOREIGN_KEYS_OFF = "-- learnt:foreign-keys-off";

// Loaded with require: Vite 5 (vitest) predates node:sqlite and can't resolve a static import of it.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

/** A separate SQLite writer lock identifies the live host, even across ports.
 * The OS releases it after a crash, allowing the next host to recover turns. */
export class LibraryInUse extends Error {}

export function lockLibrary(dir: string): DatabaseSyncType {
  const lock = new DatabaseSync(join(dir, "host-lock.sqlite3"), { timeout: 0 });
  try {
    lock.exec("BEGIN IMMEDIATE");
    return lock;
  } catch (cause) {
    lock.close();
    if ((cause as { errcode?: number }).errcode === 5) {
      throw new LibraryInUse("Could not lock library for this host: learnt is already running", { cause });
    }
    throw new Error("Could not lock library for this host", { cause });
  }
}

const MIGRATION_NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;

export function utcnow(): string {
  return new Date().toISOString();
}

export type Row = Record<string, SQLInputValue>;
export type Params = SQLInputValue[];

type Numbered = [version: number, name: string, sql: string, after: ((db: Database) => void) | undefined];

function numbered(migrations: ReadonlyArray<Migration>): Numbered[] {
  const found = migrations.map(([name, sql, after]): Numbered => {
    const m = MIGRATION_NAME.exec(name);
    if (!m) throw new Error(`Bad migration name ${name}`);
    return [Number(m[1]), name, sql, after];
  });
  found.sort((a, b) => a[0] - b[0]);
  const versions = found.map(([v]) => v);
  if (versions[0] !== 1 || versions.some((version, index) => index > 0 && version === versions[index - 1])) {
    throw new Error(`Migrations must start at 0001 with unique numbers, found ${versions.join(",")}`);
  }
  return found;
}

/**
 * The single connection. node:sqlite is synchronous and the host runs on one
 * thread, so each transaction below runs to completion before any other
 * request is handled: writes are serialized by construction.
 */
export class Database {
  readonly conn: DatabaseSyncType;

  constructor(readonly path: string) {
    this.conn = new DatabaseSync(path, { enableForeignKeyConstraints: true, timeout: 5000 });
    this.conn.exec("PRAGMA foreign_keys = ON");
    this.conn.exec("PRAGMA busy_timeout = 5000");
    if (path !== ":memory:") {
      this.conn.exec("PRAGMA journal_mode = WAL");
      this.conn.exec("PRAGMA synchronous = NORMAL");
    }
  }

  close(): void {
    if (this.conn.isOpen) this.conn.close();
  }

  /** Read the library file without using the writer's page cache or waiting for locks. */
  checkReadability(): void {
    const reader = new DatabaseSync(this.path, { readOnly: true, timeout: 0 });
    try {
      reader.prepare("SELECT 1 FROM main.lessons NOT INDEXED LIMIT 1").get();
    } finally {
      reader.close();
    }
  }

  get(sql: string, ...params: Params): Row | undefined {
    return this.conn.prepare(sql).get(...params) as Row | undefined;
  }

  all(sql: string, ...params: Params): Row[] {
    return this.conn.prepare(sql).all(...params) as Row[];
  }

  run(sql: string, ...params: Params): void {
    this.conn.prepare(sql).run(...params);
  }

  private migrationRows(): Row[] {
    this.conn.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    return this.all("SELECT version, name FROM schema_migrations ORDER BY version");
  }

  schemaVersion(): number {
    return Number(this.migrationRows().at(-1)?.version ?? 0);
  }

  /** Apply pending migrations, each in its own transaction. Returns applied names. */
  migrate(migrations: ReadonlyArray<Migration> = MIGRATIONS): string[] {
    const applied: string[] = [];
    const recorded = new Map(this.migrationRows().map((row) => [Number(row.version), row.name]));
    const ordered = numbered(migrations);
    if (ordered.some(([, name]) => name === "0024_devices.sql")) {
      for (const [version, legacyName] of [[13, "0013_devices.sql"], [14, "0014_devices.sql"]] as const) {
        if (recorded.get(version) !== legacyName) continue;
        this.run("UPDATE schema_migrations SET version = 24, name = '0024_devices.sql' WHERE version = ? AND name = ?", version, legacyName);
        recorded.delete(version);
        recorded.set(24, "0024_devices.sql");
      }
    }
    if (ordered.some(([, name]) => name === "0034_code_runs.sql") && recorded.get(30) === "0030_code_runs.sql") {
      this.run("UPDATE schema_migrations SET version = 34, name = '0034_code_runs.sql' WHERE version = 30 AND name = '0030_code_runs.sql'");
      recorded.delete(30);
      recorded.set(34, "0034_code_runs.sql");
    }
    for (const [version, name, sql, after] of ordered) {
      const previous = recorded.get(version);
      if (previous === name) continue;
      if (previous !== undefined) throw new Error(`Migration ${version} is recorded as ${previous}, expected ${name}`);
      const rebuild = sql.startsWith(FOREIGN_KEYS_OFF);
      if (rebuild) this.conn.exec("PRAGMA foreign_keys = OFF");
      try {
        this.transaction("BEGIN IMMEDIATE", () => {
          this.conn.exec(sql);
          after?.(this);
          if (rebuild) {
            const fk = this.all("PRAGMA foreign_key_check");
            if (fk.length) throw new Error(`Foreign key check failed in ${name}: ${JSON.stringify(fk.slice(0, 3))}`);
          }
          this.run("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)", version, name, utcnow());
        });
      } finally {
        if (rebuild) this.conn.exec("PRAGMA foreign_keys = ON");
      }
      applied.push(name);
    }
    const fk = this.all("PRAGMA foreign_key_check");
    if (fk.length) throw new Error(`Foreign key check failed after migration: ${JSON.stringify(fk.slice(0, 3))}`);
    return applied;
  }

  /** One serialized write transaction. Commit on success, roll back on error. */
  write<T>(fn: () => T): T {
    return this.transaction("BEGIN IMMEDIATE", fn);
  }

  /** A consistent read (one deferred transaction). */
  read<T>(fn: () => T): T {
    return this.transaction("BEGIN", fn);
  }

  private transaction<T>(begin: string, fn: () => T): T {
    this.conn.exec(begin);
    try {
      const result = fn();
      if (this.conn.isTransaction) this.conn.exec("COMMIT");
      return result;
    } catch (err) {
      // Also covers a failed COMMIT (e.g. a deferred constraint), which leaves the transaction open.
      if (this.conn.isTransaction) this.conn.exec("ROLLBACK");
      throw err;
    }
  }
}
