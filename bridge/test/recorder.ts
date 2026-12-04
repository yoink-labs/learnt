/**
 * Calls a TutorAdapter in-process the way the host does (host/src/turns.ts) and
 * records each call's outcome and each TurnSink callback as plain JSON, so
 * tests can assert on one ordered log. Replaces the old stdio BridgeServer.
 */
import type { BridgeErrorBody } from "@learnt/protocol";
import { AdapterError, type TutorAdapter } from "../src/adapters/types.ts";

export type Recorded =
  | { type: "response"; id: number; ok: true; result: unknown }
  | { type: "response"; id: number; ok: false; error: BridgeErrorBody }
  | { type: "turn.delta"; threadId: string; turnId: string; index: number; text: string }
  | { type: "turn.completed"; threadId: string; turnId: string; text: string; model: string }
  | { type: "turn.cancelled"; threadId: string; turnId: string }
  | { type: "turn.error"; threadId: string; turnId: string; error: BridgeErrorBody };

function toError(err: unknown): BridgeErrorBody {
  if (err instanceof AdapterError) return err.toBody();
  return { code: "internal", message: err instanceof Error ? err.message : String(err), recoverable: false };
}

export class Recorder {
  readonly out: Recorded[] = [];
  private id = 0;

  constructor(private readonly adapter: TutorAdapter) {}

  /** Run one adapter method and record its outcome; returns that record. */
  async call(method: string, params: any): Promise<Extract<Recorded, { type: "response" }>> {
    const id = ++this.id;
    let rec: Extract<Recorded, { type: "response" }>;
    try {
      rec = { type: "response", id, ok: true, result: await this.dispatch(method, params) };
    } catch (err) {
      rec = { type: "response", id, ok: false, error: toError(err) };
    }
    this.out.push(rec);
    return rec;
  }

  private async dispatch(method: string, params: any): Promise<unknown> {
    switch (method) {
      case "catalog":
        return { models: await this.adapter.catalog() };
      case "readiness":
        return this.adapter.readiness();
      case "thread.open":
        return this.adapter.openThread(params);
      case "thread.send": {
        const { threadId, turnId } = params;
        this.adapter.send(params, {
          delta: (index, text) => this.out.push({ type: "turn.delta", threadId, turnId, index, text }),
          completed: (text, model) => this.out.push({ type: "turn.completed", threadId, turnId, text, model }),
          cancelled: () => this.out.push({ type: "turn.cancelled", threadId, turnId }),
          error: (error) => this.out.push({ type: "turn.error", threadId, turnId, error }),
        });
        return { accepted: true };
      }
      case "thread.cancel":
        return { cancelled: this.adapter.cancel(params) };
      default:
        throw new AdapterError("unknown_method", `Unknown method ${method}`);
    }
  }
}
