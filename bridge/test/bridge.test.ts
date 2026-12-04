import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BridgeOutbound } from "@learnt/protocol";
import { makeAdapter, type TutorAdapter } from "../src/adapters/index.ts";
import { DemoAdapter, chunk, demoReply } from "../src/adapters/demo/index.ts";
import { BridgeServer } from "../src/server.ts";

function harness(adapter: TutorAdapter = new DemoAdapter(0)) {
  const out: BridgeOutbound[] = [];
  const server = new BridgeServer(adapter, (m) => out.push(m));
  let id = 0;
  const call = async (method: string, params: unknown) => {
    const reqId = ++id;
    await server.handleLine(JSON.stringify({ type: "request", id: reqId, method, params }));
    return out.find((m) => m.type === "response" && m.id === reqId);
  };
  const waitFor = (pred: (m: BridgeOutbound) => boolean) =>
    new Promise<BridgeOutbound>((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        const hit = out.find(pred);
        if (hit) return resolve(hit);
        if (Date.now() - started > 2000) return reject(new Error("timeout"));
        setTimeout(tick, 2);
      };
      tick();
    });
  return { out, server, call, waitFor };
}

describe("demo adapter over the bridge protocol", () => {
  it("announces readiness and catalog", async () => {
    const h = harness();
    h.server.start();
    expect(h.out[0]).toEqual({ type: "ready", protocolVersion: 1, adapter: "demo" });
    const cat = await h.call("catalog", {});
    expect(cat).toMatchObject({ ok: true, result: { models: [{ id: "demo-tutor", demo: true }] } });
    expect(await h.call("readiness", {})).toMatchObject({ ok: true, result: { ready: true } });
  });

  it("streams deterministic deltas that join to the completed text", async () => {
    const h = harness();
    const open = await h.call("thread.open", { lessonId: "l1", model: null, history: [] });
    const threadId = (open as { result: { threadId: string } }).result.threadId;
    await h.call("thread.send", { threadId, turnId: "t1", text: "Why is the sky blue?" });
    const done = await h.waitFor((m) => m.type === "turn.completed");
    const deltas = h.out.filter((m) => m.type === "turn.delta");
    expect(deltas.map((d) => (d.type === "turn.delta" ? d.index : -1))).toEqual(deltas.map((_, i) => i));
    const joined = deltas.map((d) => (d.type === "turn.delta" ? d.text : "")).join("");
    expect(done.type === "turn.completed" && done.text).toBe(joined);
    expect(joined).toBe(demoReply("Why is the sky blue?", 1));
  });

  it("cancels an in-flight turn with no completion", async () => {
    const h = harness(new DemoAdapter(20));
    const open = await h.call("thread.open", { lessonId: "l1", model: null, history: [] });
    const threadId = (open as { result: { threadId: string } }).result.threadId;
    await h.call("thread.send", { threadId, turnId: "t1", text: "hello" });
    await h.waitFor((m) => m.type === "turn.delta");
    expect(await h.call("thread.cancel", { threadId: "wrong-thread", turnId: "t1" })).toMatchObject({ ok: true, result: { cancelled: false } });
    expect(await h.call("thread.cancel", { threadId, turnId: "t1" })).toMatchObject({ ok: true, result: { cancelled: true } });
    await h.waitFor((m) => m.type === "turn.cancelled");
    await new Promise((r) => setTimeout(r, 80));
    expect(h.out.some((m) => m.type === "turn.completed")).toBe(false);
  });

  it("uses history for follow-ups and rejects unknown threads", async () => {
    const h = harness();
    const open = await h.call("thread.open", {
      lessonId: "l1",
      model: null,
      history: [{ author: "learner", text: "first" }, { author: "tutor", text: "reply" }],
    });
    const threadId = (open as { result: { threadId: string } }).result.threadId;
    await h.call("thread.send", { threadId, turnId: "t2", text: "next" });
    const done = await h.waitFor((m) => m.type === "turn.completed");
    expect(done.type === "turn.completed" && done.text).toContain("message 2");
    expect(await h.call("thread.send", { threadId: "nope", turnId: "t3", text: "x" })).toMatchObject({
      ok: false,
      error: { code: "unknown_thread" },
    });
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
