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

export interface BridgeErrorBody {
  code: string;
  message: string;
  recoverable: boolean;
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
