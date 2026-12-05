/**
 * A scripted stand-in for `@daex-dev/sdk`. It reproduces the event shapes the
 * real runtime emitted in the S01 probe: each event on both the `event` and
 * `status` channels, `text` deltas, then `status` + `done`.
 */
import type { SdkClientLike, SdkEnvelope, SdkThreadLike } from "../src/adapters/daex/sdk.ts";

type Listener = (e: SdkEnvelope) => void;
export type ScriptStep = Record<string, unknown> & { type: string };

export class FakeThread implements SdkThreadLike {
  readonly id: string;
  model: SdkThreadLike["model"];
  listeners: Record<"event" | "status" | "usage", Set<Listener>> = { event: new Set(), status: new Set(), usage: new Set() };
  sent: string[] = [];
  efforts: (string | null | undefined)[] = [];
  interrupts = 0;
  turnCount = 0;
  /** What the next `send` plays. `"hold"` leaves the turn running until interrupted. */
  script: (turnId: string, text: string) => ScriptStep[] | "hold" = (turnId) => [
    { type: "text", text: "Hello", turnId, messageId: "m1" },
    { type: "text", text: " world", turnId, messageId: "m1" },
    { type: "status", turnStatus: "completed", turnId },
    { type: "done", turnId, status: "completed", modelId: this.model?.modelId, usage: { inputTokens: 3, outputTokens: 2 } },
  ];
  sendError: Error | null = null;
  interruptBehaviour: "done" | "silent" | "throw" = "done";
  private running: string | null = null;

  constructor(readonly key: string, modelId: string, readonly provider: string) {
    this.id = `sess-${key}`;
    this.model = { modelId, provider, model: modelId, displayName: modelId.toUpperCase() };
  }

  on(channel: "event" | "status" | "usage", cb: Listener): () => void {
    this.listeners[channel].add(cb);
    return () => this.listeners[channel].delete(cb);
  }

  emit(event: ScriptStep): void {
    const env = { sessionId: this.id, timestamp: new Date().toISOString(), event } as SdkEnvelope;
    for (const ch of ["event", "status"] as const) for (const l of [...this.listeners[ch]]) l(env);
  }

  async send(text: string, options?: Parameters<SdkThreadLike["send"]>[1]): Promise<void> {
    if (this.sendError) throw this.sendError;
    this.sent.push(text);
    this.efforts.push(options?.reasoningEffort);
    const turnId = `turn-${++this.turnCount}`;
    this.running = turnId;
    const steps = this.script(turnId, text);
    // Like the runtime: send() resolves on acceptance, events follow.
    queueMicrotask(() => {
      this.emit({ type: "user_message", text, turnId });
      this.emit({ type: "status", turnStatus: "started", turnId });
      this.emit({ type: "system_notice", message: "Session ready" });
      if (steps === "hold") return;
      for (const s of steps) this.emit(s);
      this.running = null;
    });
  }

  async interrupt(): Promise<void> {
    this.interrupts += 1;
    if (this.interruptBehaviour === "throw") throw Object.assign(new Error("boom"), { code: "rpc_error" });
    const turnId = this.running;
    if (!turnId || this.interruptBehaviour === "silent") return;
    this.running = null;
    queueMicrotask(() => {
      this.emit({ type: "text", text: " late", turnId });
      this.emit({ type: "status", turnStatus: "interrupted", turnId });
      this.emit({ type: "done", turnId, status: "interrupted" });
    });
  }

  mcpCapability: SdkThreadLike["mcpCapability"] = { level: "enforced", mechanism: "fake", residual: null, delivered: true, strictRequested: true };
  permissionCapability: SdkThreadLike["permissionCapability"] = { level: "enforced", mechanism: "fake", residual: null };
  mcpServers?: Parameters<SdkThreadLike["updateMcpServers"]>[0];

  async updateMcpServers(servers: NonNullable<FakeThread["mcpServers"]>) {
    this.mcpServers = servers;
    return this.mcpCapability;
  }

  async setModel(modelId: string): Promise<never> {
    this.model = { modelId, provider: this.provider, model: modelId, displayName: modelId };
    return { ...this.model, mcpCapability: null, permissionCapability: null, instructionsCapability: null, settingSourcesCapability: null } as never;
  }
}

export const CATALOG = [
  { id: "anthropic/claude-haiku-5-5", provider: "claude", displayName: "Haiku", isAvailable: true, connected: true, isDefault: false, reasoningEfforts: ["low"], defaultReasoningEffort: null },
  { id: "anthropic/claude-opus-5-5", provider: "claude", displayName: "Opus", isAvailable: true, connected: true, isDefault: true, reasoningEfforts: [], defaultReasoningEffort: null },
  { id: "openai/gpt-locked", provider: "codex", displayName: "Locked", isAvailable: false, connected: false, isDefault: false, reasoningEfforts: [], defaultReasoningEffort: null },
];

export class FakeClient implements SdkClientLike {
  threadsByKey = new Map<string, FakeThread>();
  openCalls: Array<{ key: string; opts: unknown }> = [];
  disposed = false;
  nextThread: ((key: string, model: string, provider: string) => FakeThread) | null = null;

  providers = {
    status: async () => ({
      claude: { provider: "claude", displayName: "Claude", installed: true, authenticated: true, available: true, modelCount: 2, source: "probed", loginCommand: "claude login", capabilities: { reasoningEfforts: ["low", "high"], fastMode: true, mcp: "full", signIn: "cli-login" } },
      codex: { provider: "codex", displayName: "Codex", installed: true, authenticated: false, available: false, modelCount: 1, source: "probed", loginCommand: "codex login" },
    }) as never,
  };

  models = { list: async () => CATALOG as never };

  threads = {
    open: async (key: string, opts?: { provider?: string; model?: string }) => {
      this.openCalls.push({ key, opts });
      const t = this.nextThread?.(key, opts!.model!, opts!.provider!) ?? new FakeThread(key, opts!.model!, opts!.provider!);
      this.threadsByKey.set(key, t);
      return t;
    },
    get: async (key: string) => (this.threadsByKey.has(key) ? { sessionId: `sess-${key}` } : null),
    delete: async (key: string) => { this.threadsByKey.delete(key); },
  };

  async doctor() {
    return {
      sdkVersion: "0.8.2",
      runtime: { version: "ade 1.2.138-beta.45", source: "path", compatibility: { supported: true, version: "1.2.138-beta.45" } },
    };
  }

  async dispose() {
    this.disposed = true;
  }
}
