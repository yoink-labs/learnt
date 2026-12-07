import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BridgeErrorBody } from "@learnt/protocol";
import { AdapterError, makeAdapter, type TurnSink } from "../src/adapters/index.ts";
import { DemoAdapter, chunk, demoReply } from "../src/adapters/demo/index.ts";

type Out =
  | { type: "delta"; index: number; text: string }
  | { type: "completed"; text: string; model: string }
  | { type: "cancelled" }
  | { type: "error"; error: BridgeErrorBody };

function recorder() {
  const out: Out[] = [];
  const sink: TurnSink = {
    delta: (index, text) => out.push({ type: "delta", index, text }),
    completed: (text, model) => out.push({ type: "completed", text, model }),
    cancelled: () => out.push({ type: "cancelled" }),
    error: (error) => out.push({ type: "error", error }),
  };
  const waitFor = (pred: (m: Out) => boolean) =>
    new Promise<Out>((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        const hit = out.find(pred);
        if (hit) return resolve(hit);
        if (Date.now() - started > 2000) return reject(new Error("timeout"));
        setTimeout(tick, 2);
      };
      tick();
    });
  return { out, sink, waitFor };
}

describe("demo adapter (in-process TutorAdapter contract)", () => {
  it("announces readiness and catalog", async () => {
    const adapter = new DemoAdapter(0);
    expect(await adapter.catalog()).toMatchObject([{ id: "demo-tutor", demo: true }]);
    expect(await adapter.readiness()).toEqual({ ready: true, adapter: "demo", provider: "demo", detail: null, model: { id: "demo-tutor", label: "Demo tutor" } });
  });

  it("streams deterministic deltas that join to the completed text", async () => {
    const adapter = new DemoAdapter(0);
    const { threadId } = await adapter.openThread({ lessonId: "l1", model: null, history: [] });
    const r = recorder();
    adapter.send({ threadId, turnId: "t1", text: "Why is the sky blue?" }, r.sink);
    const done = await r.waitFor((m) => m.type === "completed");
    const deltas = r.out.filter((m) => m.type === "delta");
    expect(deltas.map((d) => d.index)).toEqual(deltas.map((_, i) => i));
    const joined = deltas.map((d) => d.text).join("");
    expect(done.type === "completed" && done.text).toBe(joined);
    expect(done.type === "completed" && done.model).toBe("demo-tutor");
    expect(joined).toBe(demoReply("Why is the sky blue?", 1));
  });

  it("discusses the saved run when the learner also attaches a photo", async () => {
    const adapter = new DemoAdapter(0);
    const { threadId } = await adapter.openThread({ lessonId: "lesson", model: null, history: [] });
    const r = recorder();
    adapter.send({
      threadId, turnId: "turn", text: "Why did this fail?", context: {
        selection: { kind: "code_run", runId: "run", preview: "Failed run" },
        selectedObject: null, changes: [], attachments: [{ name: "notes.png" }],
        codeRun: {
          id: "run", revision: { objectId: "draft", revision: 2 }, status: "failed",
          source: "const sum = -1;", tests: "test('sum', () => assert.equal(sum, 5));",
          prediction: null, updates: [{ type: "test", result: { name: "sum", passed: false } }],
          startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:00:01Z",
        },
      },
    }, { ...r.sink, tool: () => { throw new Error("Unexpected tool call"); } });
    const done = await r.waitFor((m) => m.type === "completed");
    expect(done).toMatchObject({ text: expect.stringContaining("Revision 2 · Failed") });
    expect(done).toMatchObject({ text: expect.stringContaining("attachment here in chat") });
  });

  it("a follow-up on a thread reopened from saved history builds on the earlier question", async () => {
    const adapter = new DemoAdapter(0);
    const history = [
      { author: "learner" as const, text: "Why does a spinning wheel resist tilting?" },
      { author: "tutor" as const, text: "Angular momentum." },
      { author: "learner" as const, text: "Unanswered (interrupted)" },
    ];
    const { threadId } = await adapter.openThread({ lessonId: "l1", model: null, history });
    const r = recorder();
    adapter.send({ threadId, turnId: "t2", text: "And if it spins faster?" }, r.sink);
    const done = await r.waitFor((m) => m.type === "completed");
    expect(done.type === "completed" && done.text).toBe(demoReply("And if it spins faster?", 2, "Why does a spinning wheel resist tilting?"));
    expect(done.type === "completed" && done.text).toContain("Earlier you asked “Why does a spinning wheel resist tilting?”");
  });

  it("cancels an in-flight turn with no completion", async () => {
    const adapter = new DemoAdapter(20);
    const { threadId } = await adapter.openThread({ lessonId: "l1", model: null, history: [] });
    const r = recorder();
    adapter.send({ threadId, turnId: "t1", text: "hello" }, r.sink);
    await r.waitFor((m) => m.type === "delta");
    expect(adapter.cancel({ threadId: "wrong-thread", turnId: "t1" })).toBe(false);
    expect(adapter.cancel({ threadId, turnId: "t1" })).toBe(true);
    await r.waitFor((m) => m.type === "cancelled");
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(r.out.some((m) => m.type === "completed")).toBe(false);
  });

  it("a retried turn after Stop reads as the same question, not a follow-up", async () => {
    const adapter = new DemoAdapter(20);
    const { threadId } = await adapter.openThread({ lessonId: "l1", model: null, history: [] });
    const stopped = recorder();
    adapter.send({ threadId, turnId: "t1", text: "Why?" }, stopped.sink);
    await stopped.waitFor((m) => m.type === "delta");
    adapter.cancel({ threadId, turnId: "t1" });
    const retried = recorder();
    adapter.send({ threadId, turnId: "t2", text: "Why?" }, retried.sink);
    const done = await retried.waitFor((m) => m.type === "completed");
    expect(done.type === "completed" && done.text).toBe(demoReply("Why?", 1));
  });

  it("uses history for follow-ups and rejects unknown threads", async () => {
    const adapter = new DemoAdapter(0);
    const { threadId } = await adapter.openThread({
      lessonId: "l1",
      model: null,
      history: [
        { author: "learner", text: "first" },
        { author: "tutor", text: "reply" },
      ],
    });
    const r = recorder();
    adapter.send({ threadId, turnId: "t2", text: "next" }, r.sink);
    const done = await r.waitFor((m) => m.type === "completed");
    expect(done.type === "completed" && done.text).toContain("message 2");
    expect(() => adapter.send({ threadId: "nope", turnId: "t3", text: "x" }, recorder().sink)).toThrow(AdapterError);
    try {
      adapter.send({ threadId: "nope", turnId: "t3", text: "x" }, recorder().sink);
    } catch (err) {
      expect((err as AdapterError).code).toBe("unknown_thread");
    }
  });

  it("chunks without losing text", () => {
    const text = "a  b c\n\nd e f g";
    expect(chunk(text).join("")).toBe(text);
  });

  it("registry builds demo and refuses unknown adapters", () => {
    expect(makeAdapter("demo", {}).name).toBe("demo");
    expect(() => makeAdapter("nope", {})).toThrow(/Unknown adapter/);
  });

  it("registry builds daex; a missing runtime reports not-ready instead of crashing", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learnt-daex-"));
    const adapter = makeAdapter("daex", { LEARNT_DATA_DIR: dataDir, LEARNT_DAEX_RUNTIME: join(dataDir, "no-such-daex") });
    expect(adapter.name).toBe("daex");
    const readiness = await adapter.readiness();
    expect(readiness).toMatchObject({ ready: false, adapter: "daex", provider: null });
    expect(readiness.detail).toBeTruthy();
    await expect(adapter.catalog()).rejects.toMatchObject({ code: "runtime_unavailable", recoverable: false, recovery: "install" });
  });
});
