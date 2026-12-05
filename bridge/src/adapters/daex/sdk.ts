/**
 * The slice of `@daex-dev/sdk` the adapter uses, so tests can pass a fake.
 * Types come from the pinned SDK; only the members listed here are touched.
 */
import type {
  AgentChatEventEnvelope,
  CreateDaexChatOptions,
  DaexChatClient,
  DaexThread,
} from "@daex-dev/sdk";

/** Bumped together with package.json; the probe and readiness report it. */
export const PINNED_SDK_VERSION = "0.8.2";
/**
 * The runtime build this adapter was exercised against on a Mac (probe run).
 * The SDK accepts `>=1.2.82 <2.0.0`; readiness reports whether we are on the
 * tested build so a drift is visible, without refusing a newer patch.
 */
export const TESTED_RUNTIME_VERSION = "1.2.138-beta.45";

export type SdkEnvelope = AgentChatEventEnvelope;

export type SdkThreadLike = Pick<DaexThread, "id" | "key" | "model" | "send" | "setModel" | "updateMcpServers" | "mcpCapability" | "permissionCapability"> & {
  interrupt(): Promise<void>;
  on(channel: "event" | "status" | "usage", cb: (envelope: SdkEnvelope) => void): () => void;
};

export type SdkClientLike = {
  providers: Pick<DaexChatClient["providers"], "status">;
  models: Pick<DaexChatClient["models"], "list">;
  threads: {
    open(key: string, opts?: Parameters<DaexChatClient["threads"]["open"]>[1]): Promise<SdkThreadLike>;
    get(key: string): Promise<{ sessionId: string } | null>;
    delete(key: string): Promise<void>;
  };
  doctor(): Promise<{
    sdkVersion: string;
    runtime?: {
      version: string | null;
      source: string | null;
      compatibility?: { supported: boolean; version: string | null } | null;
    } | null;
  }>;
  dispose(): Promise<void>;
};

export type DaexClientConfig = {
  /** SDK home owned by learnt. Never `~/.ade`. */
  home: string;
  /** Pin a runtime binary (e.g. inside the packaged app). */
  binaryPath?: string;
  logger?: (line: string) => void;
};

/** Start the real SDK client. Uses the Mac's existing provider sign-ins. */
export async function createDaexClient(config: DaexClientConfig): Promise<SdkClientLike> {
  const { createDaexChat } = await import("@daex-dev/sdk");
  const options: CreateDaexChatOptions = {
    home: config.home,
    onUsageLimit: "ask", // The host owns fallback and retry.
    // S01: the learner's existing subscriptions on this Mac.
    useMachineLogin: true,
    // A missing runtime is a setup error, never a silent download.
    allowDownload: false,
    requireCompatibleRuntime: true,
    ...(config.binaryPath ? { binaryPath: config.binaryPath } : {}),
    ...(config.logger ? { logger: config.logger } : {}),
  };
  return (await createDaexChat(options)) as unknown as SdkClientLike;
}
