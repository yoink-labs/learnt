import {
  BRIDGE_PROTOCOL_VERSION,
  type BridgeErrorBody,
  type BridgeOutbound,
  type BridgeRequest,
} from "@learnt/protocol";
import { AdapterError, type TutorAdapter } from "./adapters/types.ts";

export type Emit = (message: BridgeOutbound) => void;

function toError(err: unknown): BridgeErrorBody {
  if (err instanceof AdapterError) return { code: err.code, message: err.message, recoverable: err.recoverable };
  return { code: "internal", message: err instanceof Error ? err.message : String(err), recoverable: false };
}

/** Protocol dispatcher, independent of stdio so it can be unit-tested. */
export class BridgeServer {
  constructor(
    private readonly adapter: TutorAdapter,
    private readonly emit: Emit,
  ) {}

  start(): void {
    this.emit({ type: "ready", protocolVersion: BRIDGE_PROTOCOL_VERSION, adapter: this.adapter.name });
  }

  /** Handle one raw line from stdin. */
  async handleLine(line: string): Promise<void> {
    if (!line.trim()) return;
    let req: BridgeRequest;
    try {
      req = JSON.parse(line) as BridgeRequest;
    } catch {
      this.emit({ type: "response", id: -1, ok: false, error: { code: "bad_json", message: "Invalid JSON line", recoverable: false } });
      return;
    }
    if (req?.type !== "request" || typeof req.id !== "number") {
      this.emit({ type: "response", id: -1, ok: false, error: { code: "bad_request", message: "Expected a request", recoverable: false } });
      return;
    }
    try {
      const result = await this.dispatch(req);
      this.emit({ type: "response", id: req.id, ok: true, result });
    } catch (err) {
      this.emit({ type: "response", id: req.id, ok: false, error: toError(err) });
    }
  }

  private async dispatch(req: BridgeRequest): Promise<unknown> {
    switch (req.method) {
      case "catalog":
        return { models: await this.adapter.catalog() };
      case "readiness":
        return this.adapter.readiness();
      case "thread.open":
        return this.adapter.openThread(req.params);
      case "thread.send": {
        const { threadId, turnId } = req.params;
        this.adapter.send(req.params, {
          delta: (index, text) => this.emit({ type: "turn.delta", threadId, turnId, index, text }),
          completed: (text, model) => this.emit({ type: "turn.completed", threadId, turnId, text, model }),
          cancelled: () => this.emit({ type: "turn.cancelled", threadId, turnId }),
          error: (error) => this.emit({ type: "turn.error", threadId, turnId, error }),
        });
        return { accepted: true };
      }
      case "thread.cancel":
        return { cancelled: this.adapter.cancel(req.params) };
      default:
        throw new AdapterError("unknown_method", `Unknown method ${(req as { method: string }).method}`);
    }
  }
}
