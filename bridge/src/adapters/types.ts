import type { BridgeErrorBody, CatalogModel, HistoryEntry, Readiness, RecoveryAction } from "@learnt/protocol";

/** Receives the streamed outcome of one turn. Exactly one terminal call. */
export interface TurnSink {
  delta(index: number, text: string): void;
  completed(text: string, model: string): void;
  cancelled(): void;
  error(error: BridgeErrorBody): void;
}

/**
 * A tutor backend. The host loads it in-process (host/src/turns.ts); adapters only
 * implement this interface. Two implementations are planned:
 *  - demo: deterministic, offline (adapters/demo/)
 *  - daex: the real DAEX SDK (adapters/daex/, story S01; see adapters/index.ts)
 */
export interface TutorAdapter {
  readonly name: string;
  catalog(): Promise<CatalogModel[]>;
  readiness(): Promise<Readiness>;
  openThread(params: { lessonId: string; model: string | null; history: HistoryEntry[]; signal?: AbortSignal }): Promise<{
    threadId: string;
    model: string;
  }>;
  /** Start a turn. Must return promptly; stream results through `sink`. */
  send(params: { threadId: string; turnId: string; text: string }, sink: TurnSink): void;
  /** Cancel an in-flight turn. Returns false when the turn is unknown or already finished. */
  cancel(params: { threadId: string; turnId: string }): boolean;
  /** Release underlying resources (e.g. embedded SDK runtime). Optional for stateless adapters. */
  dispose?(): Promise<void>;
}

export class AdapterError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly recoverable = false,
    readonly recovery?: RecoveryAction,
  ) {
    super(message);
  }

  toBody(): BridgeErrorBody {
    const body: BridgeErrorBody = { code: this.code, message: this.message, recoverable: this.recoverable };
    if (this.recovery) body.recovery = this.recovery;
    return body;
  }
}
