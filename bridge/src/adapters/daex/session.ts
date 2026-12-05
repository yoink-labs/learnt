import type {
  CatalogModel,
  OpenThreadOptions,
  ProviderReadiness,
  Readiness,
  ThreadInfo,
  TurnStream,
  DaexSessionApi,
} from "./contract.ts";
import { bridgeError, fromSdkError } from "./errors.ts";
import { TESTED_RUNTIME_VERSION, type SdkClientLike, type SdkThreadLike } from "./sdk.ts";
import { CLASSROOM_MCP_NAME } from "./classroomMcp.ts";
import { TurnRecorder } from "./turn.ts";

export type DaexSessionOptions = {
  /** Working directory for provider sessions. Must be outside the SDK home. */
  cwd: string;
  cancelGraceMs?: number;
  doneGraceMs?: number;
};

type OpenThread = {
  thread: SdkThreadLike;
  provider: string;
  model: string;
  active: TurnRecorder | null;
  priorConversation?: string;
  transient?: boolean;
};

/**
 * DAEX SDK session layer (used by DaexAdapter and the probe). Threads are deny-by-default: the
 * classroom tools use a lesson-scoped MCP endpoint with a turn-bound bearer.
 */
export class DaexSession implements DaexSessionApi {
  readonly name = "daex";
  private threads = new Map<string, OpenThread>();
  private readonly updating = new Set<string>();
  private readonly transientOperations = new Set<Promise<unknown>>();
  private disposed = false;

  constructor(
    private readonly client: SdkClientLike,
    private readonly opts: DaexSessionOptions,
  ) {}

  async catalog(): Promise<CatalogModel[]> {
    this.assertLive();
    try {
      const models = await this.client.models.list();
      return models.map((m) => ({
        id: m.id,
        provider: m.provider,
        displayName: m.displayName,
        available: m.isAvailable && m.connected,
        isDefault: m.isDefault,
        reasoningEfforts: m.reasoningEfforts ?? [],
        defaultReasoningEffort: m.defaultReasoningEffort ?? null,
      }));
    } catch (err) {
      throw fromSdkError(err);
    }
  }

  async readiness(): Promise<Readiness> {
    this.assertLive();
    try {
      const [doctor, status] = await Promise.all([this.client.doctor(), this.client.providers.status()]);
      const providers: ProviderReadiness[] = Object.values(status).map((p) => ({
        provider: p.provider,
        displayName: p.displayName,
        installed: p.installed,
        authenticated: p.authenticated,
        available: p.available,
        modelCount: p.modelCount,
        source: p.source,
        loginCommand: p.loginCommand,
        capabilities: p.capabilities
          ? {
              reasoningEfforts: p.capabilities.reasoningEfforts,
              fastMode: p.capabilities.fastMode,
              mcp: p.capabilities.mcp,
              signIn: p.capabilities.signIn,
            }
          : null,
      }));
      const version = doctor.runtime?.compatibility?.version ?? doctor.runtime?.version ?? null;
      return {
        ready: providers.some((p) => p.authenticated && p.available),
        sdkVersion: doctor.sdkVersion,
        runtime: {
          version,
          source: doctor.runtime?.source ?? null,
          supported: doctor.runtime?.compatibility?.supported ?? false,
          tested: version === TESTED_RUNTIME_VERSION,
        },
        providers,
      };
    } catch (err) {
      throw fromSdkError(err);
    }
  }

  async openThread(options: OpenThreadOptions): Promise<ThreadInfo> {
    this.assertLive();
    options.signal?.throwIfAborted();
    this.beginUpdate(options.key);
    const release = () => this.updating.delete(options.key);
    options.signal?.addEventListener("abort", release, { once: true });
    const opening = this.open(options);
    if (options.transient) this.transientOperations.add(opening);
    try {
      return await opening;
    } finally {
      this.transientOperations.delete(opening);
      options.signal?.removeEventListener("abort", release);
      // An aborted open released its slot and a retry may now own it.
      if (!options.signal?.aborted) release();
    }
  }

  private async open(options: OpenThreadOptions): Promise<ThreadInfo> {
    const provider = await this.resolveModel(options.model, options.provider, options.skipCatalogCheck);
    let opened = false;
    try {
      // `open` resumes an existing key with its stored settings. Instructions
      // only take effect when the key is new. Seed transcript data on the first send.
      options.signal?.throwIfAborted();
      const existing = options.priorConversation ? await this.client.threads.get(options.key) : null;
      const priorConversation = existing ? this.threads.get(options.key)?.priorConversation : options.priorConversation;
      options.signal?.throwIfAborted();
      const thread = await this.client.threads.open(options.key, {
        provider,
        model: options.model,
        cwd: this.opts.cwd,
        permissions: options.classroom ? {
          fallback: "deny",
          autoApproveMcpServers: Object.hasOwn(options.classroom, CLASSROOM_MCP_NAME) ? [CLASSROOM_MCP_NAME] : [],
          deniedTools: ["Read", "Glob", "Grep", "LS", "Bash", "Write", "Edit", "NotebookEdit", "Web*", "Agent", "Task"],
        } : { fallback: "deny" },
        ...(options.classroom && {
          settingSources: "none" as const,
          mcpServers: options.classroom,
          refresh: { mcpServers: options.classroom },
          loadUserMcpServers: false,
        }),
        ...(options.instructions ? { instructions: { mode: "append", text: options.instructions } } : {}),
      });
      opened = true;
      if (options.classroom && (!thread.mcpCapability?.strictRequested || thread.mcpCapability.level !== "enforced"
        || thread.permissionCapability?.level !== "enforced")) {
        throw bridgeError("model_unavailable", "Choose a model that enforces classroom tool isolation.", { provider });
      }
      const entry: OpenThread = {
        thread,
        provider: thread.model?.provider ?? provider,
        model: thread.model?.modelId ?? options.model,
        active: null,
        priorConversation,
        transient: options.transient,
      };
      this.assertLive();
      options.signal?.throwIfAborted();
      this.threads.set(options.key, entry);
      return this.info(entry);
    } catch (err) {
      if (options.transient && opened) await this.deleteTransient(options.key).catch(() => {});
      throw fromSdkError(err, { provider, model: options.model });
    }
  }

  async setClassroomTools(key: string, servers: NonNullable<OpenThreadOptions["classroom"]>): Promise<void> {
    const entry = this.entry(key);
    this.beginUpdate(key);
    try {
      const report = await entry.thread.updateMcpServers(servers);
      if (!report?.strictRequested || report.level !== "enforced" || entry.thread.permissionCapability?.level !== "enforced") {
        throw bridgeError("model_unavailable", "The provider could not isolate this classroom turn.", entry);
      }
    } finally {
      this.updating.delete(key);
    }
  }

  /** The running turn on `key`, if any. */
  activeTurn(key: string): TurnStream | null {
    return this.threads.get(key)?.active ?? null;
  }

  async send(key: string, text: string): Promise<TurnStream> {
    const { recorder, accepted } = this.startTurn(key, text);
    await accepted;
    return recorder;
  }

  /** Expose the stream immediately so the host can interrupt before SDK acknowledgement. */
  startTurn(key: string, text: string, effort?: string | null) {
    const entry = this.entry(key);
    if (entry.active || this.updating.has(key)) {
      throw bridgeError("turn_in_flight", "A thread operation is already in progress.", entry);
    }
    const recorder = new TurnRecorder({
      thread: entry.thread,
      provider: entry.provider,
      model: entry.model,
      cancelGraceMs: this.opts.cancelGraceMs,
      doneGraceMs: this.opts.doneGraceMs,
    });
    entry.active = recorder;
    void recorder.outcome.then(() => {
      if (entry.active === recorder) entry.active = null;
    });
    const accepted = (async () => {
      try {
        const prompt = entry.priorConversation ? `${entry.priorConversation}\n\n${text}` : text;
        await entry.thread.send(prompt, effort == null ? undefined : { reasoningEffort: effort });
        entry.priorConversation = undefined;
      } catch (err) {
        const error = fromSdkError(err, entry);
        if (entry.active === recorder) entry.active = null;
        recorder.abort(error);
        throw error;
      }
    })();
    return { recorder, accepted };
  }

  async cancel(key: string): Promise<void> {
    const entry = this.entry(key);
    await entry.active?.cancel();
  }

  async releaseThread(key: string): Promise<void> {
    const entry = this.threads.get(key);
    if (!entry?.transient) return;
    this.threads.delete(key);
    entry.active?.abort(bridgeError("disposed", "The transient tutor thread was released.", entry));
    // The SDK interrupts a running provider turn before deleting the thread.
    await this.deleteTransient(key);
  }

  private async deleteTransient(key: string): Promise<void> {
    const pending = this.client.threads.delete(key);
    this.transientOperations.add(pending);
    try {
      await pending;
    } finally {
      this.transientOperations.delete(pending);
    }
  }

  async switchModel(key: string, model: string): Promise<ThreadInfo> {
    const entry = this.entry(key);
    this.beginUpdate(key);
    try {
      await this.resolveModel(model, undefined, false);
      const next = await entry.thread.setModel(model);
      entry.provider = next.provider;
      entry.model = next.modelId;
      return this.info(entry);
    } catch (err) {
      throw fromSdkError(err, { provider: entry.provider, model });
    } finally {
      this.updating.delete(key);
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const pending = [...this.transientOperations];
    for (const [key, entry] of this.threads) {
      if (entry.transient) {
        pending.push(this.releaseThread(key));
        continue;
      }
      if (entry.active) {
        const active = entry.active;
        entry.active = null;
        active.abort(bridgeError("disposed", "The DAEX adapter was disposed.", entry));
      }
    }
    this.threads.clear();
    await Promise.allSettled(pending);
    await this.client.dispose();
  }

  /** Check `model` against the live catalog; return its provider. */
  private async resolveModel(model: string, provider: string | undefined, skip?: boolean): Promise<string> {
    if (skip) {
      if (!provider) throw bridgeError("invalid_request", "provider is required when skipping the catalog check.");
      return provider;
    }
    const catalog = await this.catalog();
    const entry = catalog.find((m) => m.id === model);
    if (!entry || !entry.available || (provider && entry.provider !== provider)) {
      const reason = !entry ? "is not in this Mac's model catalog" : !entry.available ? "is not available (sign in or enable it)" : `belongs to ${entry.provider}, not ${provider}`;
      throw bridgeError("model_unavailable", `Model ${model} ${reason}.`, {
        provider: provider ?? entry?.provider ?? null,
        model,
        upstream: "catalog",
      });
    }
    return entry.provider;
  }

  private beginUpdate(key: string): void {
    const entry = this.threads.get(key);
    if (entry?.active || this.updating.has(key)) {
      throw bridgeError("turn_in_flight", "Wait for the current thread operation to finish.", entry);
    }
    this.updating.add(key);
  }

  private entry(key: string): OpenThread {
    this.assertLive();
    const entry = this.threads.get(key);
    if (!entry) throw bridgeError("invalid_request", `Thread ${key} is not open.`);
    return entry;
  }

  private info(entry: OpenThread): ThreadInfo {
    return {
      key: entry.thread.key,
      threadId: entry.thread.id,
      provider: entry.provider,
      model: entry.model,
      displayName: entry.thread.model?.displayName ?? null,
    };
  }

  private assertLive(): void {
    if (this.disposed) throw bridgeError("disposed", "The DAEX adapter was disposed.");
  }
}
