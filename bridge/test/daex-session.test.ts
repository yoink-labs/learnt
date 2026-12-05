import { describe, expect, it } from "vitest";
import { TutorError, DaexSession, type TurnEvent, type TurnStream } from "../src/adapters/daex/index.ts";
import { homedir } from "node:os";
import { sanitizeText, classifyMessage, fromRuntimeErrorEvent, fromSdkError } from "../src/adapters/daex/errors.ts";
import { FakeClient, FakeThread } from "./fake-daex.ts";

const MODEL = "anthropic/claude-haiku-5-5";

function setup(opts: { cancelGraceMs?: number; doneGraceMs?: number } = {}) {
  const client = new FakeClient();
  const adapter = new DaexSession(client, { cwd: "/tmp/learnt-test-work", ...opts });
  return { client, adapter };
}

async function collect(stream: TurnStream, onEvent?: (e: TurnEvent) => void): Promise<TurnEvent[]> {
  const events: TurnEvent[] = [];
  for await (const e of stream) {
    events.push(e);
    onEvent?.(e);
  }
  return events;
}

describe("catalog and readiness", () => {
  it("flattens the SDK catalog; unconnected models are not available", async () => {
    const { adapter } = setup();
    const catalog = await adapter.catalog();
    expect(catalog.map((m) => [m.id, m.available])).toEqual([
      ["anthropic/claude-haiku-5-5", true],
      ["anthropic/claude-opus-5-5", true],
      ["openai/gpt-locked", false],
    ]);
  });

  it("reports ready when a provider is signed in, with versions and capabilities", async () => {
    const { adapter } = setup();
    const r = await adapter.readiness();
    expect(r.ready).toBe(true);
    expect(r.sdkVersion).toBe("0.8.2");
    expect(r.runtime).toMatchObject({ version: "1.2.138-beta.45", supported: true, tested: true });
    expect(r.providers.find((p) => p.provider === "claude")?.capabilities?.mcp).toBe("full");
    expect(r.providers.find((p) => p.provider === "codex")).toMatchObject({ authenticated: false, capabilities: null });
  });
});

describe("openThread", () => {
  it("opens deny-by-default threads on the catalog's provider", async () => {
    const { adapter, client } = setup();
    const info = await adapter.openThread({ key: "k", model: MODEL, instructions: "Be brief." });
    expect(info).toMatchObject({ key: "k", provider: "claude", model: MODEL, displayName: MODEL.toUpperCase() });
    expect(client.openCalls[0]?.opts).toMatchObject({
      provider: "claude",
      permissions: { fallback: "deny" },
      instructions: { mode: "append", text: "Be brief." },
    });
  });

  it("rejects an unknown model with a typed, retryable error before touching the runtime", async () => {
    const { adapter, client } = setup();
    const err = await adapter.openThread({ key: "k", model: "anthropic/claude-nope-9" }).catch((e) => e);
    expect(err).toBeInstanceOf(TutorError);
    expect(err.toJSON()).toMatchObject({ code: "model_unavailable", retryable: true, recovery: "choose_model", upstream: "catalog" });
    expect(client.openCalls).toHaveLength(0);
  });

  it("rejects a catalog model that is not signed in", async () => {
    const { adapter } = setup();
    await expect(adapter.openThread({ key: "k", model: "openai/gpt-locked" })).rejects.toMatchObject({
      code: "model_unavailable",
    });
  });
});

describe("streaming", () => {
  it("yields started, ordered deltas and a completed message, ignoring the duplicate status channel", async () => {
    const { adapter } = setup();
    await adapter.openThread({ key: "k", model: MODEL });
    const events = await collect(await adapter.send("k", "hi"));
    expect(events).toEqual([
      { type: "turn.started", turnId: "turn-1" },
      { type: "turn.delta", turnId: "turn-1", messageId: "m1", text: "Hello" },
      { type: "turn.delta", turnId: "turn-1", messageId: "m1", text: " world" },
      { type: "turn.completed", turnId: "turn-1", text: "Hello world", model: MODEL, usage: { inputTokens: 3, outputTokens: 2 } },
    ]);
  });

  it("ignores events from another turn on the same thread", async () => {
    const { adapter, client } = setup();
    await adapter.openThread({ key: "k", model: MODEL });
    const thread = client.threadsByKey.get("k")!;
    thread.script = (turnId) => [
      { type: "text", text: "stale", turnId: "old-turn" },
      { type: "text", text: "fresh", turnId },
      { type: "done", turnId, status: "completed" },
    ];
    const stream = await adapter.send("k", "hi");
    await collect(stream);
    expect(await stream.outcome).toMatchObject({ type: "turn.completed", text: "fresh" });
  });

  it("refuses a second send while a turn runs, then allows one after it ends", async () => {
    const { adapter, client } = setup();
    await adapter.openThread({ key: "k", model: MODEL });
    client.threadsByKey.get("k")!.script = () => "hold";
    const first = await adapter.send("k", "one");
    await expect(adapter.send("k", "two")).rejects.toMatchObject({ code: "turn_in_flight", retryable: true });
    await first.cancel();
    await first.outcome;
    await Promise.resolve();
    client.threadsByKey.get("k")!.script = (turnId) => [{ type: "done", turnId, status: "completed" }];
    await expect((await adapter.send("k", "three")).outcome).resolves.toMatchObject({ type: "turn.completed" });
  });
});

describe("cancel", () => {
  it("interrupts mid-stream and ends the turn as cancelled with the partial text", async () => {
    const { adapter, client } = setup();
    await adapter.openThread({ key: "k", model: MODEL });
    const thread = client.threadsByKey.get("k")!;
    thread.script = () => "hold";
    const stream = await adapter.send("k", "long essay");
    const events = await collect(stream, (e) => {
      if (e.type === "turn.started") {
        thread.emit({ type: "text", text: "Once upon", turnId: e.turnId });
        void adapter.cancel("k");
      }
    });
    expect(thread.interrupts).toBe(1);
    expect(events.at(-1)).toEqual({ type: "turn.cancelled", turnId: "turn-1", partialText: "Once upon late" });
  });

  it("still ends as cancelled when the runtime never confirms the interrupt", async () => {
    const { adapter, client } = setup({ cancelGraceMs: 20 });
    await adapter.openThread({ key: "k", model: MODEL });
    const thread = client.threadsByKey.get("k")!;
    thread.script = () => "hold";
    thread.interruptBehaviour = "silent";
    const stream = await adapter.send("k", "x");
    await stream.cancel();
    await expect(stream.outcome).resolves.toMatchObject({ type: "turn.cancelled" });
  });

  it("surfaces a failing interrupt as a typed error, and is a no-op with no running turn", async () => {
    const { adapter, client } = setup({ cancelGraceMs: 20 });
    await adapter.openThread({ key: "k", model: MODEL });
    await expect(adapter.cancel("k")).resolves.toBeUndefined();
    const thread = client.threadsByKey.get("k")!;
    thread.script = () => "hold";
    thread.interruptBehaviour = "throw";
    const stream = await adapter.send("k", "x");
    await expect(stream.cancel()).rejects.toMatchObject({ code: "provider_error", retryable: true });
    thread.interruptBehaviour = "done";
    await stream.cancel();
    expect(thread.interrupts).toBe(2);
    await expect(stream.outcome).resolves.toMatchObject({ type: "turn.cancelled" });
  });
});

describe("overlapping operations", () => {
  it("deletes a transient SDK thread whose open completes after abort", async () => {
    const { adapter, client } = setup();
    const open = client.threads.open;
    const controller = new AbortController();
    client.threads.open = async (...args) => {
      const thread = await open(...args);
      controller.abort();
      return thread;
    };
    await expect(adapter.openThread({ key: "one-off", model: MODEL, transient: true, signal: controller.signal })).rejects.toThrow();
    expect(client.threadsByKey.size).toBe(0);
  });

  it("finishes an in-progress thread release before disposing the SDK client", async () => {
    const { adapter, client } = setup();
    await adapter.openThread({ key: "one-off", model: MODEL, transient: true });
    const remove = client.threads.delete;
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    client.threads.delete = async (key) => {
      await gate;
      await remove(key);
    };
    const release = adapter.releaseThread("one-off");
    const dispose = adapter.dispose();
    expect(client.disposed).toBe(false);
    finish();
    await Promise.all([release, dispose]);
    expect(client.threadsByKey.size).toBe(0);
    expect(client.disposed).toBe(true);
  });

  it("cleans up a transient SDK open that finishes during disposal", async () => {
    const { adapter, client } = setup();
    const open = client.threads.open;
    const remove = client.threads.delete;
    let markEntered!: () => void;
    let finish!: () => void;
    const entered = new Promise<void>((resolve) => { markEntered = resolve; });
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    client.threads.open = async (...args) => {
      const thread = await open(...args);
      markEntered();
      await gate;
      return thread;
    };
    client.threads.delete = async (key) => {
      if (client.disposed) throw new Error("The SDK client was already disposed.");
      await remove(key);
    };
    const opening = expect(adapter.openThread({ key: "one-off", model: MODEL, transient: true })).rejects.toThrow();
    await entered;
    const dispose = adapter.dispose();
    expect(client.disposed).toBe(false);
    finish();
    await Promise.all([opening, dispose]);
    expect(client.threadsByKey.size).toBe(0);
    expect(client.disposed).toBe(true);
  });

  it("releases a stalled open on abort and ignores its late result", async () => {
    const { adapter, client } = setup();
    const open = client.threads.open;
    let release!: () => void;
    let markEntered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { markEntered = resolve; });
    client.threads.open = async (...args) => {
      const thread = await open(...args);
      markEntered();
      await gate;
      return thread;
    };
    const controller = new AbortController();
    const stalled = adapter.openThread({ key: "k", model: MODEL, signal: controller.signal });
    await entered;
    controller.abort();
    client.threads.open = open;
    await adapter.openThread({ key: "k", model: MODEL });
    const retry = client.threadsByKey.get("k")!;
    release();
    await expect(stalled).rejects.toThrow();
    await (await adapter.send("k", "again")).outcome;
    expect(retry.sent).toEqual(["again"]);
  });

  it("keeps a send from starting on the entry being replaced", async () => {
    const { adapter } = setup();
    await adapter.openThread({ key: "k", model: MODEL });
    const reopening = adapter.openThread({ key: "k", model: MODEL });
    await expect(adapter.send("k", "race")).rejects.toMatchObject({ code: "turn_in_flight" });
    await reopening;
    await expect((await adapter.send("k", "retry")).outcome).resolves.toMatchObject({ type: "turn.completed" });
  });
});

describe("provider errors", () => {
  it("finishes a successful status even when done is lost and releases its listener", async () => {
    const { adapter, client } = setup({ doneGraceMs: 5 });
    await adapter.openThread({ key: "k", model: MODEL });
    const thread = client.threadsByKey.get("k")!;
    thread.script = turnId => [{ type: "text", text: "ok", turnId }, { type: "status", turnStatus: "completed", turnId }];
    await expect((await adapter.send("k", "hi")).outcome).resolves.toMatchObject({ type: "turn.completed", text: "ok" });
    expect(thread.listeners.event.size).toBe(0);
  });

  it("maps a failed turn whose reason is only transcript text (unknown model on Claude)", async () => {
    const { adapter, client } = setup();
    await adapter.openThread({ key: "k", model: "anthropic/claude-nope-9", provider: "claude", skipCatalogCheck: true });
    client.threadsByKey.get("k")!.script = (turnId) => [
      { type: "text", text: "There's an issue with the selected model (anthropic/claude-nope-9). It may not exist or you may not have access to it.", turnId },
      { type: "status", turnStatus: "failed", turnId },
      { type: "done", turnId, status: "failed" },
    ];
    const outcome = await (await adapter.send("k", "hi")).outcome;
    expect(outcome.type).toBe("turn.failed");
    if (outcome.type !== "turn.failed") return;
    expect(outcome.error).toMatchObject({
      code: "model_unavailable",
      retryable: true,
      recovery: "choose_model",
      provider: "claude",
      model: "anthropic/claude-nope-9",
      upstream: "turn_failed",
    });
  });

  it("prefers the runtime error event's category", async () => {
    const { adapter, client } = setup();
    await adapter.openThread({ key: "k", model: MODEL });
    client.threadsByKey.get("k")!.script = (turnId) => [
      { type: "error", message: "You hit your limit", errorInfo: { category: "rate_limit" }, turnId },
      { type: "done", turnId, status: "failed" },
    ];
    const outcome = await (await adapter.send("k", "hi")).outcome;
    expect(outcome).toMatchObject({ type: "turn.failed", error: { code: "rate_limited", retryable: true, upstream: "rate_limit" } });
  });

  it("finishes a failed turn even if `done` never arrives", async () => {
    const { adapter, client } = setup({ doneGraceMs: 10 });
    await adapter.openThread({ key: "k", model: MODEL });
    client.threadsByKey.get("k")!.script = (turnId) => [{ type: "status", turnStatus: "failed", turnId }];
    await expect((await adapter.send("k", "hi")).outcome).resolves.toMatchObject({
      type: "turn.failed",
      error: { code: "provider_error" },
    });
  });

  it("turns a lost runtime into a retryable runtime_disconnected failure", async () => {
    const { adapter, client } = setup();
    await adapter.openThread({ key: "k", model: MODEL });
    const thread = client.threadsByKey.get("k")!;
    thread.script = () => "hold";
    const stream = await adapter.send("k", "hi");
    await Promise.resolve();
    thread.emit({ type: "status", turnStatus: "failed", message: "The DAEX runtime exited (SIGKILL)", synthetic: true });
    await expect(stream.outcome).resolves.toMatchObject({
      type: "turn.failed",
      error: { code: "runtime_disconnected", retryable: true, recovery: "retry" },
    });
  });

  it("throws a typed error when the send itself is refused, and frees the thread", async () => {
    const { adapter, client } = setup();
    await adapter.openThread({ key: "k", model: MODEL });
    const thread = client.threadsByKey.get("k")!;
    thread.sendError = Object.assign(new Error("socket closed"), { code: "transport_closed" });
    await expect(adapter.send("k", "hi")).rejects.toMatchObject({ payload: { code: "runtime_disconnected", upstream: "transport_closed" } });
    thread.sendError = null;
    await Promise.resolve();
    await expect((await adapter.send("k", "again")).outcome).resolves.toMatchObject({ type: "turn.completed" });
  });

  it("recovers on the same thread by switching model", async () => {
    const { adapter, client } = setup();
    await adapter.openThread({ key: "k", model: "anthropic/claude-nope-9", provider: "claude", skipCatalogCheck: true });
    const info = await adapter.switchModel("k", MODEL);
    expect(info.model).toBe(MODEL);
    await expect(adapter.switchModel("k", "anthropic/claude-nope-9")).rejects.toMatchObject({ code: "model_unavailable" });
    const outcome = await (await adapter.send("k", "hi")).outcome;
    expect(outcome).toMatchObject({ type: "turn.completed", model: MODEL });
    expect(client.threadsByKey.get("k")).toBeInstanceOf(FakeThread);
  });
});

describe("error mapping", () => {
  it("removes quoted credentials and authorization schemes without swallowing adjacent fields", () => {
    expect(sanitizeText('{"api_key":"secret words","status":"offline"}')).toBe('{"api_key":"[REDACTED]","status":"offline"}');
    expect(sanitizeText("Authorization: Basic Zm9vOmJhcg==")).toBe("Authorization: [REDACTED]");
    const normal = `model=claude, credential lookup in ${homedir()}-backup; no secret found`;
    expect(sanitizeText(normal)).toBe(normal);
  });

  it.each([
    ["binary_not_found", "runtime_unavailable", false],
    ["runtime_incompatible", "runtime_unavailable", false],
    ["transport_closed", "runtime_disconnected", true],
    ["rpc_timeout", "runtime_disconnected", true],
    ["turn_in_flight", "turn_in_flight", true],
    ["invalid_option", "invalid_request", false],
    ["disposed", "disposed", false],
    ["rpc_error", "provider_error", true],
  ])("SDK %s -> %s (retryable %s)", (sdk, code, retryable) => {
    const e = fromSdkError(Object.assign(new Error("x"), { code: sdk }));
    expect(e.payload).toMatchObject({ code, retryable, upstream: sdk });
  });

  it.each([
    ["auth", "provider_auth", "sign_in"],
    ["agent_cli_missing", "provider_missing", "install"],
    ["busy", "provider_busy", "retry"],
    ["budget", "budget_exceeded", "choose_model"],
    ["mystery", "provider_error", "retry"],
  ])("runtime category %s -> %s", (category, code, recovery) => {
    const e = fromRuntimeErrorEvent({ type: "error", message: "m", errorInfo: { category } });
    expect(e.payload).toMatchObject({ code, recovery });
  });

  it("classifies common provider messages", () => {
    expect(classifyMessage("Error: 429 Too Many Requests")).toBe("rate_limited");
    expect(classifyMessage("Invalid API key provided")).toBe("provider_auth");
    expect(classifyMessage("model claude-x not found")).toBe("model_unavailable");
    expect(classifyMessage("The essay was fine")).toBeNull();
  });

  it("serializes to plain JSON for storage and clients", () => {
    const e = fromSdkError(Object.assign(new Error("gone"), { code: "transport_closed" }), { provider: "claude", model: MODEL });
    expect(JSON.parse(JSON.stringify(e))).toEqual({
      code: "runtime_disconnected",
      message: "gone",
      retryable: true,
      recovery: "retry",
      provider: "claude",
      model: MODEL,
      upstream: "transport_closed",
    });
  });

  it("refuses calls after dispose", async () => {
    const { adapter, client } = setup();
    await adapter.dispose();
    expect(client.disposed).toBe(true);
    await expect(adapter.catalog()).rejects.toMatchObject({ code: "disposed" });
  });
});
