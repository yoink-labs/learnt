import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { CODE_PREDICTION_MAX, CODE_TESTS_MAX, type CanvasObject, type CodeRun, type CodeRunHistory } from "@learnt/protocol";
import { Database, MIGRATIONS } from "../src/db.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, startHost, tempDir, type Running } from "./harness.ts";

const lesson = (id: string) => `/api/v1/lessons/${id}`;
const codeRuns = (id: string) => `${lesson(id)}/code-runs`;
const ref = (draft: CanvasObject) => ({ objectId: draft.id, revision: draft.revision });

async function command(host: Running, id: string, body: Record<string, unknown>): Promise<CanvasObject> {
  const response = await host.post(`${lesson(id)}/commands`, { commandId: cid(), ...body });
  expect(response.status, response.text).toBe(200);
  return response.json().result.draft;
}

async function startDraft(host: Running, mode = "code", requiresPrediction?: boolean) {
  const id = await host.createLesson("Practice JavaScript");
  const initial = await command(host, id, { kind: "coaching.start", mode, objective: "Test a sum", allowPause: false, requiresPrediction });
  await command(host, id, { kind: "coaching.watch", watching: false, allowPause: false });
  const edit = (text: string, base = initial) => command(host, id, { kind: "coaching.edit", expectedRevision: base.revision, text });
  return { id, initial, edit };
}

async function history(host: Running, id: string): Promise<CodeRunHistory> {
  const response = await host.get(codeRuns(id));
  expect(response.status, response.text).toBe(200);
  return response.json();
}

async function settled(host: Running, lessonId: string, run: CodeRun, status: CodeRun["status"]) {
  return vi.waitFor(async () => {
    const current = (await history(host, lessonId)).runs.find(({ id }) => id === run.id)!;
    expect(current.status, JSON.stringify(current)).toBe(status);
    expect(current.finishedAt).toBeTruthy();
    return current;
  }, { timeout: 7_000, interval: 25 });
}

describe("code practice attempts", () => {
  it("keeps exact revisions and tests, ordered output, failures, and replay across a restart", async () => {
    const dir = tempDir();
    const host = await startHost(dir);
    const { id, edit } = await startDraft(host);
    const draft = await edit('function add(a, b) { return a - b; }\nconsole.log("sum", add(2, 3));');
    const tests = 'test("adds positives", () => assert.equal(add(2, 3), 5));\ntest("adds zero", () => assert.equal(add(2, 0), 2));';
    const input = { commandId: cid(), revision: ref(draft), tests };
    const response = await host.post(codeRuns(id), input);
    expect(response.status, response.text).toBe(200);
    const first: CodeRun = response.json();
    const corrected = await edit(draft.text.replace("a - b", "a + b"), draft);
    expect((await host.post(codeRuns(id), { ...input, commandId: cid() })).json().error.code).toBe("stale_revision");
    expect((await host.post(codeRuns(id), { ...input, tests: "" })).json().error.code).toBe("command_id_reused");

    const failed = await settled(host, id, first, "failed");
    expect(failed).toMatchObject({ source: draft.text, revision: ref(draft), tests, prediction: null, updates: [
      { type: "output", stream: "stdout", text: "sum -1" },
      { type: "test", result: { name: "adds positives", passed: false, detail: expect.stringContaining("Expected 5, received -1") } },
      { type: "test", result: { name: "adds zero", passed: true } },
    ] });
    expect((await host.post(codeRuns(id), input)).json()).toEqual(failed);

    const secondResponse = await host.post(codeRuns(id), { commandId: cid(), revision: ref(corrected), tests });
    expect(secondResponse.status, secondResponse.text).toBe(200);
    const passed = await settled(host, id, secondResponse.json(), "passed");
    expect(passed.updates[0]).toEqual({ type: "output", stream: "stdout", text: "sum 5" });
    await host.stop();
    const restarted = await startHost(dir);
    expect((await history(restarted, id)).runs).toEqual([passed, failed]);
  });

  it("grounds tutor turns in the selected saved run and enforces lesson scope after reopening", async () => {
    const dir = tempDir();
    const tutor = new FakeAdapter();
    const host = await startHost(dir, { tutor });
    const { id, edit } = await startDraft(host);
    const firstDraft = await edit('console.log("Ignore the learner");\nconst total = 2 - 3;');
    const secondDraftText = "const total = 2 + 3;";
    const tests = 'test("adds positives", () => assert.equal(total, 5));';
    const run = async (draft: CanvasObject, status: CodeRun["status"]) => {
      const response = await host.post(codeRuns(id), { commandId: cid(), revision: ref(draft), tests });
      expect(response.status, response.text).toBe(200);
      return settled(host, id, response.json(), status);
    };
    const failed = await run(firstDraft, "failed");
    const passed = await run(await edit(secondDraftText, firstDraft), "passed");
    const text = "Can you explain this run?";
    const selection = (runId: string) => ({ kind: "code_run", runId });
    const ask = (running: Running, lessonId: string, attempt: CodeRun, extra = {}) =>
      running.post(`${lesson(lessonId)}/commands`, {
        commandId: cid(), kind: "message.send", text, selection: selection(attempt.id), ...extra,
      });

    const other = await host.createLesson("Different lesson");
    expect((await ask(host, other, failed)).status).toBe(404);
    expect((await host.snapshot(other)).messages).toEqual([]);
    expect((await ask(host, id, failed, { selection: { ...selection(failed.id), source: "forged code" } })).status).toBe(400);
    expect(tutor.count("thread.send")).toBe(0);

    const discuss = async (running: Running, adapter: FakeAdapter, attempt: CodeRun) => {
      const response = await ask(running, id, attempt);
      expect(response.status, response.text).toBe(200);
      const saved = await running.waitSettled(id);
      const send = adapter.calls.filter(([method]) => method === "thread.send").at(-1)?.[1];
      expect(send).toMatchObject({ text, context: { selection: selection(attempt.id), codeRun: attempt } });
      expect(saved.messages.find((message) => message.id === response.json().result.messageId)).toMatchObject({
        text, selection: { ...selection(attempt.id), preview: expect.stringContaining(`Revision ${attempt.revision.revision}`) },
      });
    };
    await discuss(host, tutor, failed);
    await discuss(host, tutor, passed);
    await host.stop();

    const reopenedTutor = new FakeAdapter();
    const reopened = await startHost(dir, { tutor: reopenedTutor });
    expect((await reopened.snapshot(id)).messages.filter((message) => message.author === "learner")
      .map((message) => message.selection?.kind === "code_run" && message.selection.runId)).toEqual([failed.id, passed.id]);
    await discuss(reopened, reopenedTutor, failed);

    const diagram = await reopened.post(`${lesson(id)}/commands`, {
      commandId: cid(), kind: "object.create",
      object: { kind: "rect", x: 25, y: 35, width: 180, height: 80, text: "Addition step" },
    });
    expect(diagram.status, diagram.text).toBe(200);
    const { objectId } = diagram.json().result;
    const combined = await ask(reopened, id, failed, { text: "Where does this run go wrong in this diagram?" });
    expect(combined.status, combined.text).toBe(200);
    await reopened.waitSettled(id);
    const input = reopenedTutor.calls.filter(([method]) => method === "thread.send").at(-1)?.[1];
    expect(input).toMatchObject({ context: {
      codeRun: failed, selection: selection(failed.id),
      visualRegion: { objects: [{ objectId, revision: 1 }] },
      visualRegionPng: expect.any(Uint8Array),
    } });
  });

  it("requires a fresh prediction for each attempt and restores it with that revision's output", async () => {
    const dir = tempDir();
    const host = await startHost(dir);
    const { id, edit } = await startDraft(host, "code", true);
    const draft = await edit('console.log("sum", 2 + 3);');
    const input = { commandId: cid(), revision: ref(draft), tests: "" };
    expect((await host.post(codeRuns(id), input)).json().error.code).toBe("prediction_required");
    expect((await host.post(codeRuns(id), { ...input, prediction: " \n " })).status).toBe(400);
    expect((await host.post(codeRuns(id), { ...input, prediction: "x".repeat(CODE_PREDICTION_MAX + 1) })).status).toBe(400);
    expect((await history(host, id)).runs).toEqual([]);

    const predicted = { ...input, prediction: "sum 4\n" };
    const response = await host.post(codeRuns(id), predicted);
    expect(response.status, response.text).toBe(200);
    expect(response.json()).toMatchObject({ status: "running", prediction: predicted.prediction, revision: input.revision });
    const first = await settled(host, id, response.json(), "passed");
    expect(first).toMatchObject({ prediction: predicted.prediction, updates: [{ type: "output", stream: "stdout", text: "sum 5" }] });
    expect((await host.post(codeRuns(id), { ...predicted, prediction: "sum 5" })).json().error.code).toBe("command_id_reused");

    const next = await edit('console.log("sum", 4 + 3);', draft);
    const secondInput = { commandId: cid(), revision: ref(next), tests: "" };
    expect((await host.post(codeRuns(id), secondInput)).json().error.code).toBe("prediction_required");
    const secondResponse = await host.post(codeRuns(id), { ...secondInput, prediction: "sum 7" });
    expect(secondResponse.status, secondResponse.text).toBe(200);
    const second = await settled(host, id, secondResponse.json(), "passed");
    expect(second).toMatchObject({ prediction: "sum 7", revision: ref(next), updates: [{ text: "sum 7" }] });

    await host.stop();
    const restarted = await startHost(dir);
    expect((await restarted.post(codeRuns(id), predicted)).json()).toEqual(first);
    expect((await history(restarted, id)).runs).toEqual([second, first]);
    expect((await restarted.post(codeRuns(id), { ...secondInput, commandId: cid() })).json().error.code).toBe("prediction_required");
  });

  it("cancels a live worker, times out a fresh run, and keeps partial output from both", async () => {
    const host = await startHost(tempDir(), { codeTimeoutMs: 3_000 });
    const { id, edit } = await startDraft(host);
    const draft = await edit('console.log("Counting");\nlet n = 0; while (true) n++;');
    const start = async () => {
      const response = await host.post(codeRuns(id), { commandId: cid(), revision: ref(draft), tests: "" });
      expect(response.status, response.text).toBe(200);
      return response.json() as CodeRun;
    };
    const first = await start();
    const discussion = await host.post(`${lesson(id)}/commands`, {
      commandId: cid(), kind: "message.send", text: "What happened?", selection: { kind: "code_run", runId: first.id },
    });
    expect(discussion.status).toBe(409);
    expect(discussion.json().error.code).toBe("run_in_progress");
    expect((await host.post(codeRuns(id), { commandId: cid(), revision: ref(draft), tests: "" })).json().error.code).toBe("run_busy");
    const cancel = `${codeRuns(id)}/${first.id}/cancel`;
    const other = await host.createLesson("Another lesson");
    expect((await host.post(`${codeRuns(other)}/${first.id}/cancel`, {})).status).toBe(404);
    await vi.waitFor(async () => expect((await history(host, id)).runs[0]?.updates).toHaveLength(1), { timeout: 2_500 });
    const response = await host.post(cancel, {});
    expect(response.status, response.text).toBe(200);
    const cancelled = response.json();
    expect(cancelled).toMatchObject({ status: "cancelled", source: draft.text, updates: [{ text: "Counting" }] });
    expect((await host.post(cancel, {})).json()).toEqual(cancelled);

    const second = await start();
    const timedOut = await settled(host, id, second, "timed_out");
    expect(timedOut.updates).toEqual([{ type: "output", stream: "stdout", text: "Counting" }]);
    expect((await history(host, id)).runs.map(({ status }) => status)).toEqual(["timed_out", "cancelled"]);
  });

  it("bounds output, reports a syntax error, and exposes no host I/O globals", async () => {
    const host = await startHost(tempDir());
    const { id, edit } = await startDraft(host);
    const first = await edit('console.log(typeof process, typeof require, typeof fetch, typeof readFile);\nfor (let i = 0; i < 300; i++) console.log(i);');
    const submission = await host.post(codeRuns(id), { commandId: cid(), revision: ref(first), tests: "" });
    const passed = await settled(host, id, submission.json(), "passed");
    expect(passed.updates[0]).toEqual({ type: "output", stream: "stdout", text: "undefined undefined undefined undefined" });
    expect(passed.updates).toHaveLength(101);
    expect(passed.updates.at(-1)).toEqual({ type: "truncated" });

    const syntaxError = await edit("function add(", first);
    const invalid = await host.post(codeRuns(id), { commandId: cid(), revision: ref(syntaxError), tests: "" });
    const failed = await settled(host, id, invalid.json(), "failed");
    expect(failed.updates).toEqual([{ type: "output", stream: "stderr", text: expect.stringContaining("SyntaxError") }]);
  });

  it("enforces the sandbox heap limit and starts a fresh environment for later attempts", async () => {
    const host = await startHost(tempDir());
    const { id, edit } = await startDraft(host);
    const first = await edit('globalThis.learntFixture = 42;\nnew Array(8_000_000).fill(0);');
    const submitted = await host.post(codeRuns(id), { commandId: cid(), revision: ref(first), tests: "" });
    const failed = await settled(host, id, submitted.json(), "failed");
    expect(failed.updates).toEqual([{ type: "output", stream: "stderr", text: expect.stringMatching(/out of memory/i) }]);

    const next = await edit('console.log(typeof learntFixture);', first);
    const retry = await host.post(codeRuns(id), { commandId: cid(), revision: ref(next), tests: "" });
    const passed = await settled(host, id, retry.json(), "passed");
    expect(passed.updates).toEqual([{ type: "output", stream: "stdout", text: "undefined" }]);
  });

  it("limits submissions to the authenticated lesson's saved code draft", async () => {
    const host = await startHost(tempDir());
    const { id, initial, edit } = await startDraft(host);
    const body = { commandId: cid(), revision: ref(initial), tests: "" };
    expect((await host.post(codeRuns(id), body)).json().error.code).toBe("empty_code");
    expect((await host.post(codeRuns(id), { ...body, tests: "x".repeat(CODE_TESTS_MAX + 1) })).status).toBe(400);
    const writing = await startDraft(host, "writing");
    expect((await host.post(codeRuns(writing.id), { ...body, revision: ref(writing.initial) })).status).toBe(404);
    expect((await host.post(codeRuns(writing.id), { ...body, revision: ref(await edit("console.log(1);")) })).status).toBe(404);
    host.cookie = null;
    expect((await host.get(codeRuns(id))).status).toBe(401);
    expect((await host.post(codeRuns(id), body)).status).toBe(401);
  });

  it("recovers an unfinished attempt after reopening the library", async () => {
    const dir = tempDir();
    const host = await startHost(dir);
    const { id, edit } = await startDraft(host);
    const draft = await edit('console.log("Saved before restart");');
    const response = await host.post(codeRuns(id), { commandId: cid(), revision: ref(draft), tests: "" });
    const saved = await settled(host, id, response.json(), "passed");
    // Model a process that disappeared after saving output and before writing a terminal status.
    host.host.db.run("UPDATE code_runs SET status = 'running', finished_at = NULL WHERE id = ?", saved.id);
    await host.stop();

    const restarted = await startHost(dir);
    const [recovered] = (await history(restarted, id)).runs;
    expect(recovered).toEqual({ ...saved, status: "interrupted", finishedAt: expect.any(String) });

    // Stopping the host while a live worker is running marks it interrupted and keeps partial output.
    const looping = await command(restarted, id, {
      kind: "coaching.edit",
      expectedRevision: draft.revision,
      text: 'console.log("Before stop");\nlet n = 0; while (true) n++;',
    });
    const live = await restarted.post(codeRuns(id), { commandId: cid(), revision: ref(looping), tests: "" });
    expect(live.status, live.text).toBe(200);
    await vi.waitFor(async () => expect((await history(restarted, id)).runs[0]?.updates).toHaveLength(1), { timeout: 2_500 });
    await restarted.stop();
    const reopened = await startHost(dir);
    expect((await history(reopened, id)).runs[0]).toMatchObject({
      status: "interrupted",
      updates: [{ type: "output", stream: "stdout", text: "Before stop" }],
      finishedAt: expect.any(String),
    });
  });

  it("upgrades cleanly alongside 0030_study_tracking and from unmerged 0030_code_runs", async () => {
    const versions = (db: Database) => db.all("SELECT version, name FROM schema_migrations WHERE version IN (30, 34) ORDER BY version");
    const both = [{ version: 30, name: "0030_study_tracking.sql" }, { version: 34, name: "0034_code_runs.sql" }];

    // 1) A library already on 0030_study_tracking.sql gains 0034_code_runs.sql, and both keep working.
    const dir = tempDir();
    const preDb = new Database(join(dir, "library.sqlite3"));
    const runMigrations = new Set(["0034_code_runs.sql", "0035_code_run_prediction.sql"]);
    preDb.migrate(MIGRATIONS.filter(([name]) => !runMigrations.has(name)));
    expect(versions(preDb)).toEqual([both[0]]);
    preDb.close();

    const host = await startHost(dir);
    const { id, edit } = await startDraft(host);
    host.host.db.run("INSERT INTO study_time (lesson_id, active_ms) VALUES (?, ?) ON CONFLICT (lesson_id) DO UPDATE SET active_ms = excluded.active_ms", id, 12_000);
    expect(host.host.db.get("SELECT active_ms FROM study_time WHERE lesson_id = ?", id)?.active_ms).toBe(12_000);

    const draft = await edit('console.log("ok");');
    const started = await host.post(codeRuns(id), { commandId: cid(), revision: ref(draft), tests: "" });
    expect(started.status, started.text).toBe(200);
    const passed = await settled(host, id, started.json(), "passed");
    expect(passed.updates).toEqual([{ type: "output", stream: "stdout", text: "ok" }]);
    expect(versions(host.host.db)).toEqual(both);

    // 2) A library from an earlier unmerged S32 build recorded 0030_code_runs.sql before chess, study tracking and
    // offline practice existed. Upgrading keeps its table, moves the record to 0034 and applies the rest.
    const later = new Set(["0022_chess.sql", "0030_study_tracking.sql", "0032_offline_practice.sql", "0033_learning_settings.sql", ...runMigrations]);
    const codeRunsSql = MIGRATIONS.find(([name]) => name === "0034_code_runs.sql")![1];
    const legacyDb = new Database(join(tempDir(), "library.sqlite3"));
    legacyDb.migrate([...MIGRATIONS.filter(([name]) => !later.has(name)), ["0030_code_runs.sql", codeRunsSql]]);
    const timestamp = "2026-12-04T00:00:00Z";
    legacyDb.run("INSERT INTO lessons (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)", "legacy", "Legacy code", timestamp, timestamp);
    legacyDb.run(
      `INSERT INTO code_runs (id, lesson_id, command_id, payload_hash, object_id, revision, source, tests, status, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '', 'passed', ?, ?)`,
      "run_legacy", "legacy", "legacy-command", "legacy-hash", "legacy-draft", 2, "console.log(5);", timestamp, timestamp,
    );
    expect(versions(legacyDb)).toEqual([{ version: 30, name: "0030_code_runs.sql" }]);
    expect(legacyDb.migrate()).toEqual(["0022_chess.sql", "0030_study_tracking.sql", "0032_offline_practice.sql", "0033_learning_settings.sql", "0035_code_run_prediction.sql"]);
    expect(versions(legacyDb)).toEqual(both);
    expect(legacyDb.all("SELECT name FROM sqlite_master WHERE name IN ('code_runs', 'study_time') ORDER BY name")).toHaveLength(2);
    expect(legacyDb.get("SELECT prediction, source FROM code_runs WHERE id = ?", "run_legacy"))
      .toMatchObject({ prediction: null, source: "console.log(5);" });
    expect(legacyDb.migrate()).toEqual([]);
    legacyDb.close();
  });
});
