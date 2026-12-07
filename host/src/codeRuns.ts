import { Worker } from "node:worker_threads";
import {
  CODE_PREDICTION_MAX, CODE_TESTS_MAX, CODE_TIMEOUT_MS, type CodeRun, type CodeRunHistory, type CodeRunStatus,
  type CodeRunUpdate, type CoachingState, type StartCodeRun,
} from "@learnt/protocol";
import type { CanvasStore } from "./canvas.ts";
import { type Row, utcnow } from "./db.ts";
import { int, obj, objectIdCheck, optional, parse, str } from "./protocol.ts";
import { CommandRejected, newId, payloadHash, type Store } from "./store.ts";

const MAX_ACTIVE = 2;
const PAGE_SIZE = 10;
const workerUrl = new URL(import.meta.url.endsWith(".ts") ? "./codeWorker.ts" : "./codeWorker.mjs", import.meta.url);

type TerminalStatus = Exclude<CodeRunStatus, "running">;
type StopStatus = "timed_out" | "cancelled" | "interrupted";
type WorkerMessage = CodeRunUpdate | { type: "finished"; passed: boolean };

interface ActiveRun {
  stop(status: StopStatus): Promise<void>;
}

export const parseStartCodeRun = (body: unknown) => parse<StartCodeRun>(obj({
  commandId: str({ min: 1, max: 128 }),
  revision: obj({ objectId: objectIdCheck, revision: int({ min: 1 }) }),
  tests: str({ max: CODE_TESTS_MAX }),
  prediction: optional(str({ max: CODE_PREDICTION_MAX, nonBlank: "Enter your predicted output" })),
}), body, "body");

export function parseCodeRunCursor(before: string | null): number | null {
  return before === null ? null : parse<number>(int({ min: 1 }), Number(before), "before");
}

function fromRow(row: Row): CodeRun {
  return {
    id: String(row.id),
    revision: { objectId: String(row.object_id), revision: Number(row.revision) },
    source: String(row.source),
    tests: String(row.tests),
    prediction: row.prediction === null ? null : String(row.prediction),
    status: row.status as CodeRunStatus,
    updates: JSON.parse(String(row.updates_json)) as CodeRunUpdate[],
    startedAt: String(row.started_at),
    finishedAt: row.finished_at === null ? null : String(row.finished_at),
  };
}

export function getCodeRun(store: Store, lessonId: string, id: string): CodeRun {
  const row = store.db.get("SELECT * FROM code_runs WHERE lesson_id = ? AND id = ?", lessonId, id);
  if (!row) throw new CommandRejected("not_found", "Code attempt not found in this lesson.", 404);
  return fromRow(row);
}

export class CodeRuns {
  private readonly active = new Map<string, ActiveRun>();

  constructor(private readonly store: Store, private readonly canvas: CanvasStore, private readonly timeoutMs = CODE_TIMEOUT_MS) {
    store.db.run("UPDATE code_runs SET status = 'interrupted', finished_at = ? WHERE status = 'running'", utcnow());
  }

  history(lessonId: string, before: number | null): CodeRunHistory {
    this.store.lessonRow(lessonId);
    const rows = this.store.db.all(
      "SELECT * FROM code_runs WHERE lesson_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?",
      lessonId, before ?? Number.MAX_SAFE_INTEGER, PAGE_SIZE + 1,
    );
    const page = rows.slice(0, PAGE_SIZE);
    return { runs: page.map(fromRow), before: rows.length > PAGE_SIZE ? Number(page.at(-1)!.sequence) : null };
  }

  start(lessonId: string, { commandId, revision, tests, prediction }: StartCodeRun): CodeRun {
    const { db } = this.store;
    const hash = payloadHash("code.run", { revision, tests, prediction });
    const attempt = db.write(() => {
      const existing = db.get("SELECT * FROM code_runs WHERE lesson_id = ? AND command_id = ?", lessonId, commandId);
      if (existing) {
        if (existing.payload_hash !== hash) throw new CommandRejected("command_id_reused", "This run ID was already used with different inputs.", 409);
        return { run: fromRow(existing), fresh: false };
      }

      this.store.lessonRow(lessonId);
      const work = db.get("SELECT state_json FROM coaching_sessions WHERE lesson_id = ?", lessonId);
      const coaching = work && JSON.parse(String(work.state_json)) as CoachingState;
      if (coaching?.mode !== "code" || coaching.objectId !== revision.objectId) {
        throw new CommandRejected("code_draft_not_found", "Choose the code draft for this lesson.", 404);
      }
      if (coaching.note?.kind === "pause") throw new CommandRejected("work_paused", "Reply to the tutor to resume your draft.", 409);
      if (coaching.requiresPrediction && !prediction) {
        throw new CommandRejected("prediction_required", "Enter your predicted output before running this exercise.", 400);
      }
      const draft = this.canvas.atCurrentRevision(lessonId, revision.objectId, revision.revision);
      if (draft.deleted || !draft.text.trim()) throw new CommandRejected("empty_code", "Save some JavaScript in the code draft first.", 400);
      if (this.active.size >= MAX_ACTIVE || db.get("SELECT 1 FROM code_runs WHERE lesson_id = ? AND status = 'running'", lessonId)) {
        throw new CommandRejected("run_busy", "Wait for a current code run to finish or cancel it.", 409);
      }

      const row = db.get(
        `INSERT INTO code_runs (id, lesson_id, command_id, payload_hash, object_id, revision, source, tests, prediction, status, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?) RETURNING *`,
        newId("run"), lessonId, commandId, hash, revision.objectId, revision.revision, draft.text, tests, prediction ?? null, utcnow(),
      )!;
      return { run: fromRow(row), fresh: true };
    });
    if (attempt.fresh) this.launch(attempt.run);
    return attempt.fresh ? getCodeRun(this.store, lessonId, attempt.run.id) : attempt.run;
  }

  async cancel(lessonId: string, id: string): Promise<CodeRun> {
    const run = getCodeRun(this.store, lessonId, id);
    const active = this.active.get(run.id);
    if (!active) return run;
    await active.stop("cancelled");
    return getCodeRun(this.store, lessonId, id);
  }

  async close(): Promise<void> {
    await Promise.all([...this.active.values()].map((run) => run.stop("interrupted")));
  }

  private append(id: string, update: CodeRunUpdate): void {
    this.store.db.run("UPDATE code_runs SET updates_json = json_insert(updates_json, '$[#]', json(?)) WHERE id = ?",
      JSON.stringify(update), id);
  }

  private finish(id: string, status: TerminalStatus): void {
    this.store.db.run("UPDATE code_runs SET status = ?, finished_at = ? WHERE id = ?", status, utcnow(), id);
  }

  private launch({ id, source, tests }: CodeRun): void {
    const deadline = Date.now() + this.timeoutMs;
    const interrupted = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
    let worker: Worker;
    try {
      worker = new Worker(workerUrl, {
        workerData: { source, tests, deadline, interrupted },
        execArgv: [],
        env: {},
        stdout: true,
        stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8, stackSizeMb: 4 },
      });
    } catch {
      this.append(id, { type: "output", stream: "stderr", text: "The code sandbox could not start." });
      this.finish(id, "failed");
      return;
    }

    // Guest output travels only through the sandbox's bounded messages.
    worker.stdout.resume();
    worker.stderr.resume();
    let stopStatus: StopStatus | undefined;
    let result: TerminalStatus | undefined;
    const done = new Promise<void>((resolve) => {
      worker.on("message", (message: WorkerMessage) => {
        if (message.type === "finished") {
          result = Date.now() >= deadline ? "timed_out" : message.passed ? "passed" : "failed";
        } else if (!stopStatus) {
          this.append(id, message);
        }
      });
      worker.once("error", () => {
        if (!stopStatus) this.append(id, { type: "output", stream: "stderr", text: "The code sandbox stopped unexpectedly." });
      });
      worker.once("exit", (exitCode) => {
        clearTimeout(timer);
        this.active.delete(id);
        this.finish(id, stopStatus ?? (exitCode === 0 ? result : undefined) ?? "failed");
        resolve();
      });
    });
    const stop = (status: StopStatus) => {
      if (!stopStatus && !result) {
        stopStatus = status;
        Atomics.store(interrupted, 0, 1);
        void worker.terminate();
      }
      return done;
    };
    const timer = setTimeout(() => void stop("timed_out"), Math.max(0, deadline - Date.now()));
    this.active.set(id, { stop });
  }
}
