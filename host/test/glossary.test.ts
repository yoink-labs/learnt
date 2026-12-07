import { DemoAdapter } from "@learnt/bridge";
import { glossaryExchanges } from "@learnt/protocol";
import { describe, expect, it } from "vitest";
import { dbPath } from "../src/config.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { Store } from "../src/store.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, startHost, tempDir } from "./harness.ts";

describe("lesson glossary", () => {
  it("upgrades a populated library and preserves its glossary through archive, restart, and restore", async () => {
    const dataDir = tempDir();
    const db = new Database(dbPath({ dataDir }));
    db.migrate(MIGRATIONS.filter(([name]) => name < "0047"));
    expect(db.schemaVersion()).toBeGreaterThanOrEqual(43);
    const store = new Store(db);
    const { lessonId } = store.createLesson(cid(), "Reliable operations").receipt;
    const { result } = store.sendMessage(lessonId, { commandId: cid(), kind: "message.send", text: "Can I retry?" }).receipt;
    store.completeTurn(String(result.turnId), "Check the result before trying again.", "demo");
    const older = store.snapshot(lessonId);
    expect(older.turns[0]?.status).toBe("completed");
    db.close();

    const upgraded = await startHost(dataDir, { tutor: new DemoAdapter(0) });
    expect(await upgraded.snapshot(lessonId)).toEqual(older);
    await upgraded.send(lessonId, "What is idempotency?");
    const saved = await upgraded.waitSettled(lessonId);
    const source = saved.messages.at(-1)!;
    expect(glossaryExchanges(saved.messages)).toEqual([{
      lessonId, messageId: source.id,
      terms: [{ term: "Idempotency", definition: "Repeating an operation has the same effect as doing it once.",
        example: "Setting a light switch to off twice leaves the light off." }],
    }]);
    const ws = await upgraded.connect();
    const frames = await ws.subscribe(lessonId, older.latestSequence);
    expect(frames).toContainEqual(expect.objectContaining({
      kind: "event", event: expect.objectContaining({ type: "turn.completed", result: expect.objectContaining({ message: source }) }),
    }));
    await ws.close();

    const otherLesson = await upgraded.createLesson("Separate glossary");
    await upgraded.send(otherLesson, "What is idempotency?");
    const other = await upgraded.waitSettled(otherLesson);
    expect(glossaryExchanges(other.messages)).not.toHaveLength(0);
    const archive = await upgraded.post("/api/v1/settings/commands", {
      kind: "learning.lesson_archive", commandId: cid(), expectedSequence: 0, id: lessonId, archived: true,
    });
    expect(archive.status, archive.text).toBe(200);
    await upgraded.stop();

    const restarted = await startHost(dataDir);
    expect(await restarted.snapshot(lessonId)).toEqual(saved);
    const restore = await restarted.post("/api/v1/settings/commands", {
      kind: "learning.lesson_archive", commandId: cid(), expectedSequence: 1, id: lessonId, archived: false,
    });
    expect(restore.status, restore.text).toBe(200);
    expect(await restarted.snapshot(lessonId)).toEqual(saved);

    const path = `/api/v1/library/data/lessons/${lessonId}`;
    const preview = await restarted.get(path);
    expect(preview.status, preview.text).toBe(200);
    const deleted = await restarted.request("DELETE", path, {
      headers: { origin: restarted.origin, "if-match": `"${preview.json().confirmation}"` },
    });
    expect(deleted.status, deleted.text).toBe(200);
    expect(restarted.host.db.get("SELECT 1 FROM messages WHERE id = ?", source.id)).toBeUndefined();
    const remaining = await restarted.snapshot(otherLesson);
    expect(glossaryExchanges(remaining.messages)).toEqual(glossaryExchanges(other.messages));
  });

  it("keeps only explained terms from the completed attempt and discards staged terms on Stop", async () => {
    const tutor = new FakeAdapter({ auto: false, reply: "A retry repeats an operation. For example, send the same request again." });
    const host = await startHost(tempDir(), { tutor });
    const lessonId = await host.createLesson();
    const stage = async () => {
      const { turnId } = (await host.send(lessonId, "What is a retry?")).json().result;
      await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);
      const sink = tutor.sinks.get(turnId)!;
      const entry = { term: "Retry", definition: "A retry repeats an operation.", example: "send the same request again." };
      expect(sink.tool!({ name: "save_glossary_term", actionId: "invalid", args: { ...entry, example: " " } })).toMatchObject({ ok: false });
      expect(sink.tool!({ name: "save_glossary_term", actionId: "unexplained", args: { ...entry, term: "Idempotency" } }).ok).toBe(true);
      for (const actionId of ["save", "retry-tool-call"]) {
        expect(sink.tool!({ name: "save_glossary_term", actionId, args: entry }).ok).toBe(true);
      }
      return { turnId, entry };
    };
    const stopped = await stage();
    expect(glossaryExchanges((await host.snapshot(lessonId)).messages)).toEqual([]);
    const cancel = await host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), kind: "turn.cancel", turnId: stopped.turnId });
    expect(cancel.status).toBe(200);
    tutor.release(stopped.turnId);
    expect(glossaryExchanges((await host.waitSettled(lessonId)).messages)).toEqual([]);

    const completed = await stage();
    tutor.release(completed.turnId);
    expect(glossaryExchanges((await host.waitSettled(lessonId)).messages)).toEqual([
      expect.objectContaining({ lessonId, terms: [completed.entry] }),
    ]);
  });
});
