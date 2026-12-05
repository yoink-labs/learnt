/**
 * The tutor-adapter contract the host needs from a model provider (S01).
 *
 * Everything here is plain JSON so it can be stored on turns and sent to
 * clients unchanged. DaexAdapter (./adapter.ts) maps it onto the shared
 * TutorAdapter seam in ../types.ts.
 */

/** One model the host can offer in its picker. */
export type CatalogModel = {
  /** Canonical DAEX id, e.g. `anthropic/claude-haiku-5-5`. Pass this to `openThread`. */
  id: string;
  provider: string;
  displayName: string;
  available: boolean;
  isDefault: boolean;
  reasoningEfforts: string[];
  defaultReasoningEffort: string | null;
};

export type ProviderReadiness = {
  provider: string;
  displayName: string;
  installed: boolean;
  authenticated: boolean;
  /** At least one model on this provider can run now. */
  available: boolean;
  modelCount: number;
  /** `probed`: measured by the runtime. `derived`: inferred from the catalog only. */
  source: "probed" | "derived";
  loginCommand: string | null;
  capabilities: {
    reasoningEfforts: string[];
    fastMode: boolean;
    mcp: "full" | "partial" | "none";
    signIn: string;
  } | null;
};

export type Readiness = {
  /** True when at least one provider is authenticated and has an available model. */
  ready: boolean;
  sdkVersion: string;
  runtime: {
    version: string | null;
    source: string | null;
    /** Inside the SDK's supported runtime range. */
    supported: boolean;
    /** Equal to the runtime this bridge was tested against. */
    tested: boolean;
  };
  providers: ProviderReadiness[];
};

export type OpenThreadOptions = {
  transient?: boolean;
  signal?: AbortSignal;
  classroom?: Record<string, import("@daex-dev/sdk").McpServerConfig>;
  /** Stable caller key; reopening the same key resumes the conversation. */
  key: string;
  /** Catalog model id. */
  model: string;
  /** Provider group; inferred from the catalog when omitted. */
  provider?: string;
  /** System instructions appended to the provider's chat prompt. */
  instructions?: string;
  /**
   * Earlier exchanges to give a NEW provider thread (e.g. after the SDK home
   * was reset). Ignored when the key resumes an existing DAEX thread, which
   * already holds its own transcript.
   */
  priorConversation?: string;
  /**
   * Skip the catalog check. Only for diagnostics: the runtime then accepts an
   * unknown model and fails the first turn instead.
   */
  skipCatalogCheck?: boolean;
};

export type ThreadInfo = {
  key: string;
  /** Provider thread id. Can change on recreate or handoff; key on `key`. */
  threadId: string;
  provider: string;
  model: string;
  displayName: string | null;
};

export type TurnUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
};

/** Events of one turn, in order. Exactly one terminal event ends the stream. */
export type TurnEvent =
  | { type: "turn.started"; turnId: string }
  | { type: "turn.delta"; turnId: string; messageId: string | null; text: string }
  | {
      type: "turn.completed";
      turnId: string;
      text: string;
      model: string | null;
      usage: TurnUsage | null;
    }
  | { type: "turn.cancelled"; turnId: string | null; partialText: string }
  | { type: "turn.failed"; turnId: string | null; partialText: string; error: TutorErrorPayload };

export type TurnTerminalEvent = Extract<
  TurnEvent,
  { type: "turn.completed" | "turn.cancelled" | "turn.failed" }
>;

/** A running turn: iterate for events, `await outcome` for the terminal one. */
export interface TurnStream extends AsyncIterable<TurnEvent> {
  readonly outcome: Promise<TurnTerminalEvent>;
  /** Ask the provider to stop. Resolves once the request is accepted. */
  cancel(): Promise<void>;
}

/** What the host should offer the learner after an error (shared with the protocol). */
export type { RecoveryAction } from "@learnt/protocol";
import type { RecoveryAction } from "@learnt/protocol";

export type TutorErrorCode =
  | "model_unavailable"
  | "provider_auth"
  | "provider_missing"
  | "rate_limited"
  | "budget_exceeded"
  | "network"
  | "provider_busy"
  | "provider_error"
  | "context_overflow"
  | "turn_in_flight"
  | "runtime_unavailable"
  | "runtime_disconnected"
  | "invalid_request"
  | "disposed";

export type TutorErrorPayload = {
  resetAt?: string;
  code: TutorErrorCode;
  message: string;
  /** Resending (after the recovery action) can succeed; the bridge stays usable. */
  retryable: boolean;
  recovery: RecoveryAction;
  provider: string | null;
  model: string | null;
  /** Upstream code (DAEX error code or runtime error category), for logs. */
  upstream: string | null;
};

export interface DaexSessionApi {
  readonly name: string;
  catalog(): Promise<CatalogModel[]>;
  readiness(): Promise<Readiness>;
  openThread(opts: OpenThreadOptions): Promise<ThreadInfo>;
  /** Start a turn. Throws `TutorError` only when the turn could not start. */
  send(key: string, text: string): Promise<TurnStream>;
  /** Cancel the running turn on `key`, if any. */
  cancel(key: string): Promise<void>;
  /** Switch the thread's model between turns. */
  switchModel(key: string, model: string): Promise<ThreadInfo>;
  dispose(): Promise<void>;
}
