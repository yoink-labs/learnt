/**
 * Host ⇄ model bridge protocol: newline-delimited JSON over the bridge's
 * stdin (host → bridge) and stdout (bridge → host). stderr is free-form logs.
 *
 * The Python side (host/learnt_host/bridge.py) mirrors these shapes.
 */

export const BRIDGE_PROTOCOL_VERSION = 1 as const;

export interface CatalogModel {
  id: string;
  provider: string;
  label: string;
  efforts: string[];
  demo: boolean;
}

export interface Readiness {
  ready: boolean;
  adapter: string;
  provider: string | null;
  /** Human-readable reason when not ready (signed out, missing SDK, …). */
  detail: string | null;
}

export interface HistoryEntry {
  author: "learner" | "tutor";
  text: string;
}

export interface BridgeMethods {
  catalog: { params: Record<string, never>; result: { models: CatalogModel[] } };
  readiness: { params: Record<string, never>; result: Readiness };
  "thread.open": {
    params: { lessonId: string; model: string | null; history: HistoryEntry[] };
    result: { threadId: string; model: string };
  };
  "thread.send": {
    params: { threadId: string; turnId: string; text: string };
    result: { accepted: true };
  };
  "thread.cancel": { params: { threadId: string; turnId: string }; result: { cancelled: boolean } };
}

export type BridgeMethod = keyof BridgeMethods;

export type BridgeRequest = {
  [M in BridgeMethod]: { type: "request"; id: number; method: M; params: BridgeMethods[M]["params"] };
}[BridgeMethod];

/**
 * What the learner can do about an error. Optional: older senders omit it.
 *  - retry: send the same message again (possibly after a short wait)
 *  - choose_model: pick another model, then resend
 *  - sign_in: the provider's credentials need attention
 *  - install: the provider CLI or DAEX runtime is missing
 *  - wait_for_turn: a turn is still running on this thread
 *  - none: nothing the learner can do
 */
export type RecoveryAction = "retry" | "choose_model" | "sign_in" | "install" | "wait_for_turn" | "none";

export interface BridgeErrorBody {
  code: string;
  message: string;
  /** Resending, after `recovery`, can succeed; the bridge stays usable. */
  recoverable: boolean;
  recovery?: RecoveryAction;
}

export type BridgeResponse =
  | { type: "response"; id: number; ok: true; result: unknown }
  | { type: "response"; id: number; ok: false; error: BridgeErrorBody };

export type BridgeEvent =
  | { type: "ready"; protocolVersion: typeof BRIDGE_PROTOCOL_VERSION; adapter: string }
  /** `text` is this chunk only; `index` counts chunks from 0 within the turn. */
  | { type: "turn.delta"; threadId: string; turnId: string; index: number; text: string }
  | { type: "turn.completed"; threadId: string; turnId: string; text: string; model: string }
  | { type: "turn.cancelled"; threadId: string; turnId: string }
  | { type: "turn.error"; threadId: string; turnId: string; error: BridgeErrorBody };

export type BridgeOutbound = BridgeResponse | BridgeEvent;
