/** An in-process stand-in for a tutor adapter with the same TutorAdapter contract. */
import { AdapterError, type TurnSink, type TutorAdapter } from "@learnt/bridge";

export const REPLY = "Angular momentum is conserved, so the chair turns the other way.";

export function chunks(text: string): string[] {
  const words = text.split(" ");
  return words.map((w, i) => w + (i < words.length - 1 ? " " : ""));
}

type SendParams = { threadId: string; turnId: string; text: string };

export class FakeAdapter implements TutorAdapter {
  readonly name = "demo";
  calls: Array<[string, Record<string, unknown>]> = [];
  /** Turns waiting for release() when auto is false. */
  held = new Map<string, SendParams>();
  /** Every turn's sink, kept after cancel so tests can simulate late provider output. */
  sinks = new Map<string, TurnSink>();
  private ids = 1;

  constructor(
    public opts: { reply?: string; auto?: boolean; failSend?: Error } = {},
  ) {}

  get auto() {
    return this.opts.auto ?? true;
  }

  set auto(value: boolean) {
    this.opts.auto = value;
  }

  count(method: string): number {
    return this.calls.filter(([m]) => m === method).length;
  }

  async catalog() {
    this.calls.push(["catalog", {}]);
    return [{ id: "fake", provider: "demo", label: "Fake", efforts: [], demo: true }];
  }

  async readiness() {
    this.calls.push(["readiness", {}]);
    return { ready: true, adapter: "demo", provider: "demo", detail: null };
  }

  async openThread(params: Parameters<TutorAdapter["openThread"]>[0]) {
    this.calls.push(["thread.open", params]);
    return { threadId: `fake-thread-${this.ids++}`, model: "fake" };
  }

  send(params: SendParams, sink: TurnSink): void {
    this.calls.push(["thread.send", params]);
    if (this.opts.failSend) throw this.opts.failSend;
    this.sinks.set(params.turnId, sink);
    if (this.auto) setImmediate(() => this.stream(params.turnId));
    else this.held.set(params.turnId, params);
  }

  cancel(params: { threadId: string; turnId: string }): boolean {
    this.calls.push(["thread.cancel", params]);
    const held = this.held.get(params.turnId);
    this.held.delete(params.turnId);
    const sink = this.sinks.get(params.turnId);
    if (held && sink) setImmediate(() => sink.cancelled());
    return held !== undefined;
  }

  stream(turnId: string): void {
    const sink = this.sinks.get(turnId);
    if (!sink) throw new AdapterError("unknown_turn", turnId);
    const reply = this.opts.reply ?? REPLY;
    chunks(reply).forEach((text, i) => sink.delta(i, text));
    sink.completed(reply, "fake");
  }

  /** Finish a held turn, or simulate a provider that keeps going after cancel (the host must ignore it). */
  release(turnId: string): void {
    this.held.delete(turnId);
    this.stream(turnId);
  }
}
