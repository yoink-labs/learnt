/** Loads the tutor adapter in-process. An adapter that can't load becomes an unavailable tutor, not a crash. */
import { AdapterError, makeAdapter, type TurnSink, type TutorAdapter } from "@learnt/bridge";

export class UnavailableAdapter implements TutorAdapter {
  constructor(
    readonly name: string,
    readonly detail: string,
  ) {}

  async catalog() {
    return [];
  }

  async readiness() {
    return { ready: false, adapter: this.name, provider: null, detail: this.detail };
  }

  async openThread(): Promise<never> {
    throw new AdapterError("tutor_unavailable", this.detail, true);
  }

  send(_params: unknown, _sink: TurnSink): void {
    throw new AdapterError("tutor_unavailable", this.detail, true);
  }

  cancel(): boolean {
    return false;
  }
}

export function loadAdapter(name: string, env: NodeJS.ProcessEnv = process.env): TutorAdapter {
  try {
    return makeAdapter(name, env);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.warn(`[learnt] tutor adapter "${name}" unavailable: ${detail}`);
    return new UnavailableAdapter(name, detail);
  }
}
