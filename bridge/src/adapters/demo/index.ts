import type { CatalogModel, HistoryEntry, Readiness } from "@learnt/protocol";
import { AdapterError, type TurnSink, type TutorAdapter } from "../types.ts";

export const DEMO_MODEL = "demo-tutor";

interface DemoThread {
  lessonId: string;
  learnerTurns: number;
}

interface Inflight {
  threadId: string;
  timer: ReturnType<typeof setTimeout> | null;
  sink: TurnSink;
}

/**
 * Deterministic demo tutor. Same input + same thread history → same reply,
 * chunked into the same deltas. Exercises storage and UI without a provider.
 */
export class DemoAdapter implements TutorAdapter {
  readonly name = "demo";
  private threads = new Map<string, DemoThread>();
  private inflight = new Map<string, Inflight>();
  private nextThread = 1;

  constructor(private readonly delayMs = 45) {}

  async catalog(): Promise<CatalogModel[]> {
    return [{ id: DEMO_MODEL, provider: "demo", label: "Demo tutor", efforts: [], demo: true }];
  }

  async readiness(): Promise<Readiness> {
    return { ready: true, adapter: this.name, provider: "demo", detail: null, model: { id: DEMO_MODEL, label: "Demo tutor" } };
  }

  async openThread(params: { lessonId: string; model: string | null; history: HistoryEntry[] }) {
    const threadId = `demo-thread-${this.nextThread++}`;
    const learnerTurns = params.history.filter((h) => h.author === "tutor").length;
    this.threads.set(threadId, { lessonId: params.lessonId, learnerTurns });
    return { threadId, model: DEMO_MODEL };
  }

  send(params: { threadId: string; turnId: string; text: string }, sink: TurnSink): void {
    const thread = this.threads.get(params.threadId);
    if (!thread) throw new AdapterError("unknown_thread", `No thread ${params.threadId}`);
    if (this.inflight.has(params.turnId)) throw new AdapterError("duplicate_turn", `Turn ${params.turnId} already running`);
    // Count only answered turns, so a stopped or failed turn that is retried reads as the same question.
    const reply = demoReply(params.text, thread.learnerTurns + 1);
    const chunks = chunk(reply);
    const entry: Inflight = { threadId: params.threadId, timer: null, sink };
    this.inflight.set(params.turnId, entry);

    let i = 0;
    const step = () => {
      if (!this.inflight.has(params.turnId)) return;
      if (i < chunks.length) {
        sink.delta(i, chunks[i]!);
        i += 1;
        entry.timer = setTimeout(step, this.delayMs);
        return;
      }
      this.inflight.delete(params.turnId);
      thread.learnerTurns += 1;
      sink.completed(reply, DEMO_MODEL);
    };
    entry.timer = setTimeout(step, 0);
  }

  cancel(params: { threadId: string; turnId: string }): boolean {
    const entry = this.inflight.get(params.turnId);
    if (!entry || entry.threadId !== params.threadId) return false;
    if (entry.timer) clearTimeout(entry.timer);
    this.inflight.delete(params.turnId);
    entry.sink.cancelled();
    return true;
  }
}

export function demoReply(question: string, learnerTurn: number): string {
  const q = question.trim().replace(/\s+/g, " ");
  const topic = q.length > 80 ? `${q.slice(0, 77)}…` : q;
  if (learnerTurn <= 1) {
    return [
      `Here is a short, concrete start on “${topic}”.`,
      "Begin with the simplest version of the situation: name the one quantity that changes, and ask what has to happen elsewhere to keep the whole system balanced. Most “why does this happen?” questions resolve once you find the thing that is conserved.",
      "Try it on a small example before generalizing: change one input, keep everything else fixed, and predict the result before you check it.",
      "Which part would you like to look at next?",
      "(Demo tutor — deterministic reply, no model was called.)",
    ].join("\n\n");
  }
  return [
    `Good follow-up — this is message ${learnerTurn} in this lesson, so I'll build on what we already covered.`,
    `On “${topic}”: take the example from before and change exactly one thing. What do you expect to stay the same, and what must move to compensate?`,
    "(Demo tutor — deterministic reply, no model was called.)",
  ].join("\n\n");
}

/** Split into word-ish chunks of up to three words, preserving whitespace. */
export function chunk(text: string): string[] {
  const tokens = text.match(/\S+\s*/g) ?? [];
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i += 3) out.push(tokens.slice(i, i + 3).join(""));
  return out;
}
