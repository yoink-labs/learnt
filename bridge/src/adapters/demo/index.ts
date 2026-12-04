import { ANSWER_TOLERANCE, ringBox, type CatalogModel, type HistoryEntry, type Point, type Readiness } from "@learnt/protocol";
import { AdapterError, type TurnSink, type TutorAdapter, type TutorPrompt } from "../types.ts";

export const DEMO_MODEL = "demo-tutor";

interface DemoThread {
  lessonId: string;
  learnerTurns: number;
  /** The last answered learner question, from the saved history or this thread. */
  previous: string | null;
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
    const answered = params.history.filter((h, i) => h.author === "learner" && params.history[i + 1]?.author === "tutor");
    this.threads.set(threadId, { lessonId: params.lessonId, learnerTurns, previous: answered.at(-1)?.text ?? null });
    return { threadId, model: DEMO_MODEL };
  }

  send(params: TutorPrompt, sink: TurnSink): void {
    const thread = this.threads.get(params.threadId);
    if (!thread) throw new AdapterError("unknown_thread", `No thread ${params.threadId}`);
    if (this.inflight.has(params.turnId)) throw new AdapterError("duplicate_turn", `Turn ${params.turnId} already running`);
    // Count only answered turns, so a stopped or failed turn that is retried reads as the same question.
    const gps = isGpsTopic(params.text);
    const reply = gps ? GPS_REPLY : demoReply(params.text, thread.learnerTurns + 1, thread.previous);
    const chunks = chunk(reply);
    const entry: Inflight = { threadId: params.threadId, timer: null, sink };
    this.inflight.set(params.turnId, entry);
    if (gps) demoGpsLesson(thread.lessonId, sink);
    else if (thread.learnerTurns === 0 && !params.context?.selection) demoDiagram(thread.lessonId, sink);
    const object = params.context?.selectedObject;
    if (object && sink.tool) {
      const label = sink.tool({
        name: "add_label", actionId: "demo-label",
        args: { objectId: object.id, expectedRevision: object.revision, text: object.text || "Discussed with the tutor" },
      });
      const revision = label.ok ? (label.value as { revision: number }).revision : object.revision;
      sink.tool({ name: "move_view", actionId: "demo-view", args: { objectId: object.id, expectedRevision: revision } });
    }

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
      thread.previous = params.text;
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

const quote = (text: string) => {
  const q = text.trim().replace(/\s+/g, " ");
  return q.length > 80 ? `${q.slice(0, 77)}…` : q;
};

/**
 * On the lesson's first answer the demo tutor draws one labelled object, so
 * tutor authorship, attached labels and history can be tried without a model.
 * IDs are derived from the lesson, so a retried first turn doesn't draw it twice.
 */
export function demoDiagram(lessonId: string, sink: TurnSink): void {
  if (!sink.canvas) return;
  const ring = `demo-ring-${lessonId}`.slice(0, 128);
  const made = sink.canvas({
    kind: "object.create",
    objectId: ring,
    object: { kind: "ellipse", x: 40, y: 40, width: 200, height: 200, text: "Satellite A" },
  });
  if (!made.ok) return; // already drawn (a retried turn) or the turn ended
  sink.canvas({
    kind: "object.create",
    objectId: `demo-label-${lessonId}`.slice(0, 128),
    object: { kind: "text", anchorId: ring, x: 150, y: -46, width: 220, height: 40, text: "r = signal time × c" },
  });
}

// ---------------------------------------------------------------- GPS distance rings (S10)

/** A message about GPS / satellites / trilateration starts the GPS rings lesson (the pilot's acceptance fixture). */
export function isGpsTopic(text: string): boolean {
  return /\b(gps|satellites?|trilaterat\w*|distance rings?)\b/i.test(text);
}

/**
 * The GPS lesson, in world units (1 unit = 100 km). The receiver R is the one
 * point on all three rings; each center is a 3-4-5 triangle away from R so the
 * distances are whole. Rings A and B alone cross twice; C picks one.
 */
export const GPS_FIXTURE = {
  receiver: { x: 300, y: 260 } as Point,
  rings: [
    { key: "a", name: "Satellite A", center: { x: 180, y: 170 }, r: 150, label: { x: -6, y: -50 } },
    { key: "b", name: "Satellite B", center: { x: 400, y: 185 }, r: 125, label: { x: 120, y: -50 } },
    { key: "c", name: "Satellite C", center: { x: 360, y: 340 }, r: 100, label: { x: 110, y: 206 } },
  ],
  tolerance: ANSWER_TOLERANCE,
  prompt:
    "Each ring is every point at the measured distance from one satellite: 15,000 km from A, 12,500 km from B and 10,000 km from C. " +
    "Mark every position where the receiver could be, then Check my answer. Drag a satellite to experiment — Undo puts it back.",
} as const;

const KM_PER_UNIT = 100;

/** Stable object and question IDs for a lesson's GPS fixture. */
export function gpsIds(lessonId: string) {
  const id = (part: string) => `gps-${part}-${lessonId}`.slice(0, 128);
  return {
    ring: (key: string) => id(`ring-${key}`),
    label: (key: string) => id(`label-${key}`),
    question: id("question"),
  };
}

/**
 * Draw the three satellite rings with their distance labels and ask where the
 * receiver is. Deterministic IDs: a repeated or retried turn reuses them (the
 * host refuses a duplicate object and treats the same question as a no-op).
 */
export function demoGpsLesson(lessonId: string, sink: TurnSink): void {
  if (!sink.canvas) return;
  const ids = gpsIds(lessonId);
  for (const ring of GPS_FIXTURE.rings) {
    const made = sink.canvas({
      kind: "object.create",
      objectId: ids.ring(ring.key),
      object: { kind: "ring", ...ringBox(ring.center, ring.r), text: ring.name },
    });
    if (!made.ok) continue; // already drawn
    sink.canvas({
      kind: "object.create",
      objectId: ids.label(ring.key),
      object: {
        kind: "text",
        anchorId: ids.ring(ring.key),
        ...ring.label,
        width: 200,
        height: 40,
        // Math source, rendered by the S43 math renderer (and findable by equation search).
        text: `$r_${ring.name.slice(-1)} = ${(ring.r * KM_PER_UNIT).toLocaleString("en-US").replace(",", "{,}")}\\,\\text{km}$`,
      },
    });
  }
  sink.question?.({
    questionId: ids.question,
    prompt: GPS_FIXTURE.prompt,
    criteria: { kind: "ring_intersection", ringIds: GPS_FIXTURE.rings.map((r) => ids.ring(r.key)), tolerance: GPS_FIXTURE.tolerance },
  });
}

export const GPS_REPLY = [
  "A GPS receiver measures how long each satellite's signal took to arrive. Time × the speed of light gives a distance, and every point at that distance from the satellite forms a ring around it.",
  "I've drawn three rings on the canvas. Two rings usually cross at two points, so two satellites leave two candidates; the third ring picks one of them.",
  "Drag a satellite to see the crossings move, mark where the receiver could be, then press Check my answer.",
  "(Demo tutor — deterministic reply, no model was called.)",
].join("\n\n");

/**
 * The deterministic reply. A follow-up quotes the previous answered question,
 * so a test can tell that the saved conversation reached the tutor (e.g. after
 * a host restart reopened the thread from history).
 */
export function demoReply(question: string, learnerTurn: number, previous: string | null = null): string {
  const topic = quote(question);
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
    previous
      ? `Good follow-up — this is message ${learnerTurn} in this lesson. Earlier you asked “${quote(previous)}”, so I'll build on that.`
      : `Good follow-up — this is message ${learnerTurn} in this lesson, so I'll build on what we already covered.`,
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
