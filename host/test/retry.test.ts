/** S04: Stop, interruption (Stop, restart, adapter error) and retry that never duplicates the learner message. */
import { describe, expect, it } from "vitest";
import type { LessonSnapshot, ServerFrame } from "@learnt/protocol";
import { FakeAdapter, REPLY } from "./fakes.ts";
import { cid, type Running, startHost, tempDir } from "./harness.ts";

const flush = () => new Promise((r) => setImmediate(r));

const learnerTexts = (snap: LessonSnapshot) => snap.messages.filter((m) => m.author === "learner").map((m) => m.text);

function command(host: Running, lesson: string, body: Record<string, unknown>) {
  return host.post(`/api/v1/lessons/${lesson}/commands`, body);
}

const stop = (host: Running, lesson: string, turnId: string, commandId = cid()) =>
  command(host, lesson, { commandId, kind: "turn.cancel", turnId });
const retry = (host: Running, lesson: string, turnId: string, commandId = cid()) =>
  command(host, lesson, { commandId, kind: "turn.retry", turnId });

async function startedTurn(host: Running, lesson: string, text: string): Promise<string> {
  const r = await host.send(lesson, text);
  expect(r.status, r.text).toBe(200);
  await flush();
  return r.json().result.turnId;
}

describe("stop, interrupt and retry", () => {
  it("Stop interrupts the turn, keeps the learner message and ignores late output", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const turnId = await startedTurn(host, lesson, "Why does the chair turn?");
    const r = await stop(host, lesson, turnId);
    expect(r.json().result).toEqual({ turnId, status: "interrupted" });
    host.fake.release(turnId); // the provider keeps talking after Stop
    await flush();
    const snap = await host.snapshot(lesson);
    expect(snap.turns.map((t) => t.status)).toEqual(["interrupted"]);
    expect(snap.messages.map((m) => [m.author, m.text])).toEqual([["learner", "Why does the chair turn?"]]);
    const last = host.host.store.eventsAfter(lesson, 0).at(-1)!;
    expect(last.type === "turn.interrupted" && last.result.reason).toBe("cancelled");
  });

  it("retry after Stop adds one turn and no learner message; the same command ID is applied once", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const turnId = await startedTurn(host, lesson, "Explain torque");
    await stop(host, lesson, turnId);
    await flush();

    host.fake.auto = true;
    const commandId = cid();
    // A double-click or network retry sends the same command ID twice, concurrently.
    const [a, b] = await Promise.all([retry(host, lesson, turnId, commandId), retry(host, lesson, turnId, commandId)]);
    expect(a.status, a.text).toBe(200);
    expect(b.json()).toEqual(a.json());
    const result = a.json().result;
    expect(result.retryOf).toBe(turnId);
    expect(result.turnId).not.toBe(turnId);

    const snap = await host.waitSettled(lesson);
    expect(learnerTexts(snap)).toEqual(["Explain torque"]);
    expect(snap.turns.map((t) => [t.status, t.learnerMessageId])).toEqual([
      ["interrupted", result.messageId],
      ["completed", result.messageId],
    ]);
    expect(snap.messages.at(-1)).toMatchObject({ author: "tutor", turnId: result.turnId, text: REPLY });
    // The adapter got the original learner text for the retried turn.
    const sends = host.fake.calls.filter(([m]) => m === "thread.send").map(([, p]) => p);
    expect(sends.map((p) => p.text)).toEqual(["Explain torque", "Explain torque"]);

    // Replaying the receipt later is still a no-op.
    expect((await retry(host, lesson, turnId, commandId)).json()).toEqual(a.json());
    expect((await host.snapshot(lesson)).turns).toHaveLength(2);
  });

  it("a second retry with a new command ID, or of a completed or older turn, is refused", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const turnId = await startedTurn(host, lesson, "First");
    // Still streaming: nothing to retry yet.
    expect((await retry(host, lesson, turnId)).json().error.code).toBe("turn_in_progress");
    await stop(host, lesson, turnId);
    const first = await retry(host, lesson, turnId);
    expect(first.status).toBe(200);
    const again = await retry(host, lesson, turnId); // other client, other ID, while the retry streams
    expect(again.status).toBe(409);
    expect(again.json().error.code).toBe("turn_in_progress");
    host.fake.release(first.json().result.turnId);
    await host.waitSettled(lesson);
    const completedId = first.json().result.turnId;
    const beforeStop = await host.snapshot(lesson);
    expect((await stop(host, lesson, completedId)).json().result.status).toBe("completed");
    expect(await host.snapshot(lesson)).toEqual(beforeStop);
    const late = await retry(host, lesson, turnId);
    expect(late.json().error.code).toBe("turn_not_retryable");
    expect((await retry(host, lesson, first.json().result.turnId)).json().error.code).toBe("turn_not_retryable");
    expect((await retry(host, lesson, "turn_missing")).status).toBe(404);
    const snap = await host.snapshot(lesson);
    expect(learnerTexts(snap)).toEqual(["First"]);
    expect(snap.messages.filter((m) => m.author === "tutor")).toHaveLength(1);
  });

  it("an adapter error fails the turn with its recovery hint; retry then succeeds once", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const turnId = await startedTurn(host, lesson, "Why is the sky blue?");
    host.fake.sinks.get(turnId)!.delta(0, "Partial ");
    host.fake.sinks.get(turnId)!.error({ code: "rate_limited", message: "Usage limit reached.", recoverable: true, recovery: "choose_model" });
    await flush();
    let snap = await host.snapshot(lesson);
    expect(snap.messages.map(m => m.author)).toEqual(["learner"]);
    expect(snap.turns[0]!.status).toBe("failed");
    const failed = host.host.store.eventsAfter(lesson, 0).at(-1)!;
    expect(failed.type === "turn.failed" && failed.result.error).toEqual({
      code: "rate_limited",
      message: "Usage limit reached.",
      recoverable: true,
      recovery: "choose_model",
    });
    expect(learnerTexts(snap)).toEqual(["Why is the sky blue?"]);

    host.fake.auto = true;
    expect((await retry(host, lesson, turnId)).status).toBe(200);
    snap = await host.waitSettled(lesson);
    expect(learnerTexts(snap)).toEqual(["Why is the sky blue?"]);
    expect(snap.turns.map((t) => t.status)).toEqual(["failed", "completed"]);
  });

  it("a send that throws fails the turn instead of leaving it streaming", async () => {
    const host = await startHost(tempDir(), {
      tutor: new FakeAdapter({ failSend: new Error("boom") }),
    });
    const lesson = await host.createLesson();
    await host.send(lesson, "Hello");
    const snap = await host.waitSettled(lesson);
    expect(snap.turns[0]!.status).toBe("failed");
    expect(learnerTexts(snap)).toEqual(["Hello"]);
  });

  it("host restart mid-turn: interrupted, then retry reuses the message and keeps it out of the replayed history", async () => {
    const dir = tempDir();
    const first = await startHost(dir);
    const lesson = await first.createLesson();
    await first.send(lesson, "Earlier question");
    await first.waitSettled(lesson);
    first.fake.auto = false;
    const turnId = await startedTurn(first, lesson, "Cut off mid-reply");
    first.fake.sinks.get(turnId)!.delta(0, "Half an ");
    await first.stop();

    const host = await startHost(dir, { cookie: first.cookie });
    let snap = await host.snapshot(lesson);
    expect(snap.turns.at(-1)).toMatchObject({ id: turnId, status: "interrupted" });
    const r = await retry(host, lesson, turnId);
    expect(r.status, r.text).toBe(200);
    snap = await host.waitSettled(lesson);
    expect(learnerTexts(snap)).toEqual(["Earlier question", "Cut off mid-reply"]);
    expect(snap.messages.map((m) => m.author)).toEqual(["learner", "tutor", "learner", "tutor"]);

    // Model context: the new thread gets this lesson's conversation without the retried message,
    // which is sent once as the turn itself. Only message text: no library path.
    const open = host.fake.calls.find(([m]) => m === "thread.open")![1];
    expect(open.history).toEqual([
      { author: "learner", text: "Earlier question" },
      { author: "tutor", text: REPLY },
    ]);
    expect(JSON.stringify(open)).not.toContain(dir);
    expect(host.fake.calls.filter(([m]) => m === "thread.send").map(([, p]) => p.text)).toEqual(["Cut off mid-reply"]);
  });

  it("model context excludes other lessons", async () => {
    const host = await startHost(tempDir());
    const a = await host.createLesson("A");
    const b = await host.createLesson("B");
    await host.send(a, "Only in A");
    await host.waitSettled(a);
    await host.send(b, "Only in B");
    await host.waitSettled(b);
    const opens = host.fake.calls.filter(([m]) => m === "thread.open").map(([, p]) => p);
    expect(opens.map((p) => [p.lessonId, p.history])).toEqual([
      [a, []],
      [b, []],
    ]);
  });

  it("a client that reconnects mid-stream catches up from snapshot + replay without duplicate or lost text", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const turnId = await startedTurn(host, lesson, "Stream to me");
    const sink = host.fake.sinks.get(turnId)!;
    sink.delta(0, "One ");
    sink.delta(1, "two ");

    const before = await host.snapshot(lesson);
    const ws = await host.connect();
    const frames = await ws.subscribe(lesson, before.latestSequence);
    expect(frames.at(-1)).toMatchObject({ kind: "subscribed" });
    const preview = await ws.next();
    expect(preview).toEqual({ kind: "delta", lessonId: lesson, turnId, index: 1, text: "One two " });
    await ws.close(); // the socket drops

    sink.delta(2, "three.");
    sink.completed("One two three.", "fake");
    await flush();

    // Reconnect from the old sequence: replay delivers the commit, nothing else streams.
    const again = await host.connect();
    const replay = await again.subscribe(lesson, before.latestSequence);
    const events = replay.filter((f): f is Extract<ServerFrame, { kind: "event" }> => f.kind === "event");
    expect(events.map((f) => f.event.type)).toEqual(["turn.completed"]);
    expect(replay.some((f) => f.kind === "delta")).toBe(false);
    const done = events[0]!.event;
    expect(done.type === "turn.completed" && done.result.message.text).toBe("One two three.");
    await again.close();
  });
});

describe("turn outcome on the snapshot", () => {
  it("snapshots carry the stop reason and the failure with its recovery hint", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const stopped = await startedTurn(host, lesson, "One");
    await stop(host, lesson, stopped);
    const retried = (await retry(host, lesson, stopped)).json().result.turnId;
    host.fake.sinks.get(retried)!.error({ code: "auth_required", message: "Sign in to Claude.", recoverable: true, recovery: "sign_in" });
    await flush();
    const snap = await host.snapshot(lesson);
    expect(snap.turns.map((t) => [t.status, t.reason, t.error?.recovery])).toEqual([
      ["interrupted", "cancelled", undefined],
      ["failed", undefined, "sign_in"],
    ]);
  });

  it("migration 0002 backfills outcomes of turns settled before it", async () => {
    const { Database, MIGRATIONS } = await import("../src/db.ts");
    const { join } = await import("node:path");
    const db = new Database(join(tempDir(), "old.sqlite3"));
    try {
      db.migrate([MIGRATIONS[0]!]);
      db.write(() => {
        db.run("INSERT INTO lessons (id, title, created_at, updated_at, last_sequence) VALUES ('l', 't', 'x', 'x', 2)");
        for (const [id, status] of [["a", "interrupted"], ["b", "failed"]] as const) {
          db.run("INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES (?, 'l', ?, 'm', 'demo', 'x')", id, status);
        }
        db.run(
          "INSERT INTO events (lesson_id, sequence, type, command_id, result_json, created_at) VALUES ('l', 1, 'turn.interrupted', NULL, ?, 'x')",
          JSON.stringify({ turn: { id: "a" }, reason: "host_restart" }),
        );
        db.run(
          "INSERT INTO events (lesson_id, sequence, type, command_id, result_json, created_at) VALUES ('l', 2, 'turn.failed', NULL, ?, 'x')",
          JSON.stringify({ turn: { id: "b" }, error: { code: "x", message: "y", recoverable: true, recovery: "retry" } }),
        );
      });
      db.migrate();
      const rows = db.all("SELECT id, stop_reason, error_json FROM turns ORDER BY id");
      expect(rows.map((r) => [r.id, r.stop_reason, r.error_json && JSON.parse(String(r.error_json)).recovery])).toEqual([
        ["a", "host_restart", null],
        ["b", null, "retry"],
      ]);
    } finally {
      db.close();
    }
  });
});
