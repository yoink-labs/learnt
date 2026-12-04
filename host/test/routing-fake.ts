import type { TutorAdapter, TutorPrompt, TurnSink } from "@learnt/bridge";
import type { CatalogModel } from "@learnt/protocol";

export const models: CatalogModel[] = [
  { id: "haiku", label: "Claude Haiku", provider: "claude", efforts: ["low"], demo: false, classroom: true },
  { id: "blocked", label: "Unavailable classroom tools", provider: "claude", efforts: [], demo: false, classroom: true },
  { id: "sonnet", label: "Claude Sonnet", provider: "claude", efforts: ["medium"], demo: false, classroom: true },
  { id: "opus", label: "Claude Opus", provider: "claude", efforts: ["high"], demo: false, classroom: true },
  { id: "reader", label: "Read-only model", provider: "test", efforts: [], demo: false, classroom: false },
];

export class RoutingFake implements TutorAdapter {
  readonly name = "routing-fake";
  available = models;
  opens: Parameters<TutorAdapter["openThread"]>[0][] = [];
  sends: { model: string; prompt: TutorPrompt; sink: TurnSink }[] = [];
  cancels: string[] = [];
  private threads = new Map<string, string>();

  constructor(private readonly respond: (model: string, prompt: TutorPrompt, sink: TurnSink) => void) {}

  async catalog() { return this.available; }
  async readiness() {
    return { ready: true, adapter: this.name, provider: "claude", detail: null, model: models[0]! };
  }
  async openThread(params: Parameters<TutorAdapter["openThread"]>[0]) {
    this.opens.push(params);
    const model = params.model ?? "haiku";
    const threadId = `${params.lessonId}/${params.contextId ?? "default"}`;
    this.threads.set(threadId, model);
    return { threadId, model, classroom: params.role === "classroom" && model !== "blocked" };
  }
  send(prompt: TutorPrompt, sink: TurnSink) {
    const model = this.threads.get(prompt.threadId)!;
    this.sends.push({ model, prompt, sink });
    this.respond(model, prompt, sink);
  }
  cancel({ turnId }: { turnId: string }) {
    this.cancels.push(turnId);
    return true;
  }
}

export const question = {
  questionId: "fraction-question",
  prompt: "What is 1/2 + 1/3? Find a common denominator first.",
  criteria: { kind: "numeric", value: 5 / 6, tolerance: 0.001 } as const,
  skill: { id: "common-denominator", label: "Add unlike fractions" },
};
