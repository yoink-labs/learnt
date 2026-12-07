import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AdapterError } from "@learnt/bridge";
import type { LessonEvent } from "@learnt/protocol";
import { Database, MIGRATIONS } from "../src/db.ts";
import { REPLY, FakeAdapter } from "./fakes.ts";
import { cid, startHost, tempDir } from "./harness.ts";

const flush = () => new Promise((r) => setImmediate(r));

describe("commands", () => {
  it("create lesson is idempotent", async () => {
    const host = await startHost(tempDir());
    const commandId = cid();
    const first = await host.post("/api/v1/lessons", { commandId, title: "Clock drift" });
    const again = await host.post("/api/v1/lessons", { commandId, title: "Clock drift" });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.json()).toEqual(first.json());
    const lessons = (await host.get("/api/v1/lessons")).json().lessons;
    expect(lessons.map((l: { title: string }) => l.title)).toEqual(["Clock drift"]);
    const other = await host.post("/api/v1/lessons", { commandId, title: "Different" });
    expect(other.status).toBe(409);
    expect(other.json().error.code).toBe("command_id_reused");
  });

  it("message.send commits the learner message and the tutor reply", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const r = await host.send(lesson, "Why does the chair turn?");
    expect(r.status).toBe(200);
    const receipt = r.json();
    expect(Object.keys(receipt).sort()).toEqual(["commandId", "lessonId", "result", "sequence"]);
    expect(receipt.sequence).toBe(3); // lesson.created, message.committed, turn.started
    const snap = await host.waitSettled(lesson);
    expect(snap.messages.map((m) => [m.author, m.text])).toEqual([
      ["learner", "Why does the chair turn?"],
      ["tutor", REPLY],
    ]);
    expect(snap.turns[0]!.status).toBe("completed");
    expect(snap.latestSequence).toBe(4);
  });

  it("a retry with the same ID and payload happens once", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const commandId = cid();
    const first = await host.send(lesson, "Explain torque", commandId);
    await host.waitSettled(lesson);
    const retry = await host.send(lesson, "Explain torque", commandId);
    expect(retry.status).toBe(200);
    expect(retry.json()).toEqual(first.json()); // the original receipt, even though the turn has since completed
    const snap = await host.snapshot(lesson);
    expect(snap.messages.map((m) => m.author)).toEqual(["learner", "tutor"]);
    expect(snap.turns).toHaveLength(1);
    expect(host.fake.count("thread.send")).toBe(1);
  });

  it("rejects the same ID with a different payload", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const otherLesson = await host.createLesson("Other");
    const commandId = cid();
    await host.send(lesson, "First wording", commandId);
    await host.waitSettled(lesson);
    const changed = await host.send(lesson, "Second wording", commandId);
    expect(changed.status).toBe(409);
    expect(changed.json().error.code).toBe("command_id_reused");
    expect((await host.send(otherLesson, "First wording", commandId)).status).toBe(409);
    expect((await host.snapshot(lesson)).messages).toHaveLength(2);
    expect((await host.snapshot(otherLesson)).messages).toEqual([]);
  });

  it("validates bodies and reports unknown lessons", async () => {
    const host = await startHost(tempDir());
    expect((await host.post("/api/v1/lessons", { commandId: cid(), title: "   " })).status).toBe(400);
    expect((await host.post("/api/v1/lessons", { commandId: cid(), title: "x", extra: 1 })).status).toBe(400);
    expect((await host.request("POST", "/api/v1/lessons", { headers: { origin: host.origin } })).status).toBe(400);
    const lesson = await host.createLesson();
    const commands = `/api/v1/lessons/${lesson}/commands`;
    expect((await host.post(commands, { commandId: cid(), kind: "message.send", text: "" })).status).toBe(400);
    const blank = await host.post(commands, { commandId: cid(), kind: "message.send", text: "  \n\t " });
    expect(blank.status).toBe(400);
    expect(blank.json().error.code).toBe("bad_request");
    expect((await host.post(commands, { commandId: cid(), kind: "nope" })).status).toBe(400);
    expect((await host.send("lsn_missing", "hi")).status).toBe(404);
    expect((await host.get("/api/v1/lessons/lsn_missing/snapshot")).status).toBe(404);
  });

  it("turn.cancel is idempotent", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const turnId = (await host.send(lesson, "q")).json().result.turnId;
    const cancelId = cid();
    const commands = `/api/v1/lessons/${lesson}/commands`;
    const first = await host.post(commands, { commandId: cancelId, kind: "turn.cancel", turnId });
    const again = await host.post(commands, { commandId: cancelId, kind: "turn.cancel", turnId });
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.json()).toEqual(first.json());
    const reused = await host.post(commands, { commandId: cancelId, kind: "turn.cancel", turnId: "turn_other" });
    expect(reused.status).toBe(409);
    expect(reused.json().error.code).toBe("command_id_reused");
  });

  it("an adapter bug fails the turn and the lesson stays usable", async () => {
    // Replaces the old "bridge process exited" case: the adapter now runs in-process, so the
    // failure to contain is an unexpected throw from it rather than a dead subprocess.
    const fake = new FakeAdapter({ failSend: new TypeError("adapter bug") });
    const host = await startHost(tempDir(), { tutor: fake });
    const lesson = await host.createLesson();
    await host.send(lesson, "q1");
    const snap = await host.waitSettled(lesson);
    expect(snap.turns[0]!.status).toBe("failed");
    const last = host.host.store.eventsAfter(lesson, 0).at(-1)!;
    expect(last.type).toBe("turn.failed");
    expect(last.type === "turn.failed" && last.result.error).toEqual({
      code: "internal",
      message: "adapter bug",
      recoverable: true,
    });
    fake.opts.failSend = undefined;
    expect((await host.send(lesson, "q2")).status).toBe(200);
    expect((await host.waitSettled(lesson)).turns.map((t) => t.status)).toEqual(["failed", "completed"]);
    expect(fake.count("thread.open")).toBe(1); // the thread survives a failed send
  });

  it("allows one streaming turn per lesson", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    expect((await host.send(lesson, "one")).status).toBe(200);
    const busy = await host.send(lesson, "two");
    expect(busy.status).toBe(409);
    expect(busy.json().error.code).toBe("turn_in_progress");
  });

  it("cancel interrupts the turn and ignores late output", async () => {
    const fake = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor: fake });
    const lesson = await host.createLesson();
    const turnId = (await host.send(lesson, "long question")).json().result.turnId;
    const cancel = await host.post(`/api/v1/lessons/${lesson}/commands`, { commandId: cid(), kind: "turn.cancel", turnId });
    expect(cancel.status).toBe(200);
    expect(cancel.json().result).toEqual({ turnId, status: "interrupted" });
    expect(fake.count("thread.cancel")).toBe(1);
    fake.release(turnId); // provider output after Stop
    await flush();
    const snap = await host.snapshot(lesson);
    expect(snap.messages.map((m) => m.author)).toEqual(["learner"]); // learner message kept
    expect(snap.turns[0]!.status).toBe("interrupted");
    expect((await host.send(lesson, "follow-up")).status).toBe(200); // the learner can send again
  });

  it("an adapter failure marks the turn failed", async () => {
    const fake = new FakeAdapter({ failSend: new AdapterError("provider_unavailable", "Signed out", true) });
    const host = await startHost(tempDir(), { tutor: fake });
    const lesson = await host.createLesson();
    await host.send(lesson, "hello");
    const snap = await host.waitSettled(lesson);
    expect(snap.turns[0]!.status).toBe("failed");
    const last = host.host.store.eventsAfter(lesson, 0).at(-1)!;
    expect(last.type).toBe("turn.failed");
    expect(last.type === "turn.failed" && last.result.error).toEqual({
      code: "provider_unavailable",
      message: "Signed out",
      recoverable: true,
    });
  });

  it("receipt, domain rows and events commit together", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const { store, bus } = host.host;
    const original = store.appendEvent;
    let n = 0;
    store.appendEvent = function (...args) {
      n += 1;
      if (n === 2) throw new Error("disk I/O error"); // fail on turn.started, after message.committed was written
      return original.apply(this, args);
    };
    const published: LessonEvent[] = [];
    const originalPublish = bus.publish.bind(bus);
    bus.publish = (events) => {
      published.push(...events);
      originalPublish(events);
    };
    const commandId = cid();
    const failed = await host.send(lesson, "hello", commandId);
    expect(failed.status).toBe(500);
    store.appendEvent = original;
    expect(published).toEqual([]); // events are never published when the transaction rolls back
    const snap = await host.snapshot(lesson);
    expect(snap.messages).toEqual([]);
    expect(snap.turns).toEqual([]);
    expect(snap.latestSequence).toBe(1);
    // Nothing was receipted, so the same command can be retried.
    expect((await host.send(lesson, "hello", commandId)).status).toBe(200);
  });

  it("adds reading state to an S07 library while preserving its saved split and viewport", () => {
    const db = new Database(join(tempDir(), "upgrade.sqlite3"));
    try {
      db.migrate(MIGRATIONS.slice(0, 4));
      db.run("INSERT INTO lessons (id, title, created_at, updated_at) VALUES ('lesson', 'Lesson', 'then', 'then')");
      db.run("INSERT INTO view_states VALUES ('web', 'lesson', 50, 25, 2, NULL, 0.48, 'then')");
      expect(db.migrate(MIGRATIONS.slice(0, 5))).toEqual(["0005_reading_state.sql"]);
      db.run("INSERT INTO reading_state (client_id, lesson_id, draft, updated_at) VALUES ('web', 'lesson', 'follow-up', 'now')");
      expect(db.get("SELECT viewport_x, viewport_y, viewport_zoom, split, draft FROM view_states JOIN reading_state USING (client_id, lesson_id)"))
        .toMatchObject({ viewport_x: 50, viewport_y: 25, viewport_zoom: 2, split: 0.48, draft: "follow-up" });
    } finally {
      db.close();
    }
  });

  const chessMigration = "0043_chess_analysis.sql";
  const lifecycleMigration = "0045_learning_lifecycle.sql";
  const draftMigration = "0046_draft_selection.sql";
  const laterMigrations = MIGRATIONS.filter(([name]) => name > draftMigration).map(([name]) => name);
  it.each([
    { prior: "0036", alreadyApplied: [], expected: [chessMigration, lifecycleMigration, draftMigration] },
    { prior: "0043", alreadyApplied: [chessMigration], expected: [lifecycleMigration, draftMigration] },
    { prior: "0045 with 0043", alreadyApplied: [chessMigration, lifecycleMigration], expected: [draftMigration] },
    { prior: "0046 without 0043 or 0045", alreadyApplied: [draftMigration], expected: [chessMigration, lifecycleMigration] },
    { prior: "0046 with 0043", alreadyApplied: [chessMigration, draftMigration], expected: [lifecycleMigration] },
  ])("upgrades a library from $prior while preserving a board revision and draft", ({ alreadyApplied, expected }) => {
    const db = new Database(join(tempDir(), "upgrade.sqlite3"));
    try {
      db.migrate(MIGRATIONS.filter(([name]) => name < chessMigration || alreadyApplied.includes(name)));
      db.run("INSERT INTO lessons (id, title, created_at, updated_at) VALUES ('lesson', 'Lesson', 'then', 'then')");
      db.run("INSERT INTO reading_state (client_id, lesson_id, draft, draft_at, updated_at) VALUES ('web', 'lesson', 'follow-up', 42, 'now')");
      const selection = alreadyApplied.includes(draftMigration) ? '{"start":0,"end":6}' : null;
      const archivedAt = alreadyApplied.includes(lifecycleMigration) ? "2026-01-01T00:00:00.000Z" : null;
      if (selection) db.run("UPDATE reading_state SET draft_selection_json = ?", selection);
      if (archivedAt) db.run("UPDATE lessons SET archived_at = ?", archivedAt);
      db.run(`INSERT INTO canvas_objects (id, lesson_id, kind, state_json, revision, author, created_by, created_at, updated_at)
              VALUES ('board', 'lesson', 'chess', '{}', 1, 'learner', 'learner', 'then', 'then')`);
      db.run(`INSERT INTO object_revisions (object_id, revision, lesson_id, op, author, gesture_key, sequence, payload_json, state_json, created_at)
              VALUES ('board', 1, 'lesson', 'create', 'learner', 'board-create', 2, '{}', '{}', 'then')`);
      const saveAnalysis = () => db.run("INSERT INTO chess_analyses VALUES ('board', 1, '{}')");
      if (alreadyApplied.includes(chessMigration)) saveAnalysis();

      expect(db.migrate()).toEqual([...expected, ...laterMigrations]);
      expect(db.schemaVersion()).toBe(Number(MIGRATIONS.at(-1)![0].slice(0, 4)));
      expect(db.migrate()).toEqual([]);
      if (!alreadyApplied.includes(chessMigration)) saveAnalysis();
      expect(db.get("SELECT archived_at FROM lessons WHERE id = 'lesson'")).toEqual({ archived_at: archivedAt });
      expect(db.get("SELECT draft, draft_at, draft_selection_json FROM reading_state"))
        .toMatchObject({ draft: "follow-up", draft_at: 42, draft_selection_json: selection });
      expect(db.get("SELECT lesson_id, search_json FROM chess_analyses JOIN object_revisions USING (object_id, revision)"))
        .toMatchObject({ lesson_id: "lesson", search_json: "{}" });
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("enforces foreign keys and applies migrations once", () => {
    const db = new Database(join(tempDir(), "x.sqlite3"));
    try {
      expect(db.migrate()).toEqual(MIGRATIONS.map(([name]) => name));
      expect(db.migrate()).toEqual([]);
      expect(db.schemaVersion()).toBe(Number(MIGRATIONS.at(-1)![0].slice(0, 4)));
      expect(db.get("PRAGMA foreign_keys")?.foreign_keys).toBe(1);
      expect(() =>
        db.write(() =>
          db.run(
            "INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES ('t', 'nope', 'streaming', 'm', 'demo', 'now')",
          ),
        ),
      ).toThrow(/FOREIGN KEY/);
      expect(() => db.migrate([["0002_gap.sql", "SELECT 1"]])).toThrow(/start at 0001/);
      expect(() => db.migrate([MIGRATIONS[0]!, ["0001_duplicate.sql", "SELECT 1"]])).toThrow(/unique numbers/);
    } finally {
      db.close();
    }
  });

  it("upgrades a populated library for freeform practice without changing earlier messages", () => {
    const db = new Database(join(tempDir(), "freeform-upgrade.sqlite3"));
    try {
      db.migrate(MIGRATIONS.filter(([name]) => !name.startsWith("0051_")));
      db.run("INSERT INTO lessons (id, title, created_at, updated_at) VALUES ('lesson', 'Lesson', 'then', 'then')");
      db.run("INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES ('turn', 'lesson', 'completed', 'learner', 'demo', 'then')");
      db.run("INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position, purpose) VALUES ('learner', 'lesson', 'turn', 'learner', '$3/4$', 'then', 0, 'math_answer')");
      db.run("INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position) VALUES ('tutor', 'lesson', 'turn', 'tutor', 'Correct.', 'then', 1)");
      expect(db.migrate()).toEqual(["0051_freeform_practice.sql"]);
      expect(db.all("SELECT text, purpose, freeform_question_json FROM messages ORDER BY position")).toEqual([
        { text: "$3/4$", purpose: "math_answer", freeform_question_json: null },
        { text: "Correct.", purpose: null, freeform_question_json: null },
      ]);
    } finally {
      db.close();
    }
  });
});
