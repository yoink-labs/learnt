import { PACE_LABEL } from "@learnt/protocol";
import {
  codeRunStatusText,
  ANSWER_TOLERANCE,
  ringBox,
  questionSentences,
  notebookBlockInput,
  NOTEBOOK_BLOCK_LIMIT,
  type CanvasObject,
  type NotebookPage,
  SKILL_STATUS_TEXT,
  type CatalogModel,
  type Evidence,
  type EvidenceInput,
  type HistoryEntry,
  type LessonQuestions,
  type LessonSkills,
  type Point,
  type Readiness,
  type TutorLearnerContext,
} from "@learnt/protocol";
import { AdapterError, type TurnSink, type TutorAdapter, type TutorPrompt } from "../types.ts";
import {
  demoCorrectObservation,
  demoFractionsLesson,
  demoFreshExercise,
  demoObserve,
  demoTools,
  FRACTIONS_REPLY,
  honourCorrection,
  isFractionsTopic,
  isObservationCorrection,
  recall,
  wantsFreshExercise,
} from "./adapt.ts";

import { demoConceptConnection } from "./concepts.ts";
import { demoStudy } from "./study.ts";
import { beforeFooter, demoAutoSave, demoPractice, savedLine } from "./bank.ts";
import { demoCoach, demoCoachReply } from "./coach.ts";

export * from "./adapt.ts";
export * from "./bank.ts";

export const DEMO_MODEL = "demo-tutor";

const SAMPLE_TRANSCRIPTION = [
  { latex: "2x+5=17" },
  { latex: "2x=13", uncertainty: "The last digit looks like a 3." },
  { text: "Divide by two.", uncertainty: "The first word is faint." },
  { latex: "x=6" },
];

interface DemoThread {
  transient?: boolean;
  lessonId: string;
  learnerTurns: number;
  /** The last answered learner question, from the saved history or this thread. */
  previous: string | null;
  /** Corrections this thread has already built a reply on (S12). */
  honoured: Set<string>;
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
    return [{ id: DEMO_MODEL, provider: "demo", label: "Demo tutor", efforts: [], demo: true, classroom: true }];
  }

  async readiness(): Promise<Readiness> {
    return { ready: true, adapter: this.name, provider: "demo", detail: null, model: { id: DEMO_MODEL, label: "Demo tutor" } };
  }

  async openThread(params: { lessonId: string; model: string | null; history: HistoryEntry[]; role?: "classroom" | "consultant"; transient?: boolean }) {
    const threadId = `demo-thread-${this.nextThread++}`;
    const learnerTurns = params.history.filter((h) => h.author === "tutor").length;
    const answered = params.history.filter((h, i) => h.author === "learner" && params.history[i + 1]?.author === "tutor");
    this.threads.set(threadId, { lessonId: params.lessonId, learnerTurns, previous: answered.at(-1)?.text ?? null,
      honoured: new Set(), transient: params.transient });
    return { threadId, model: DEMO_MODEL, classroom: params.role === "classroom" };
  }

  releaseThread(threadId: string): void {
    if (this.threads.get(threadId)?.transient) this.threads.delete(threadId);
  }

  send(params: TutorPrompt, sink: TurnSink): void {
    const thread = this.threads.get(params.threadId);
    if (!thread) throw new AdapterError("unknown_thread", `No thread ${params.threadId}`);
    if (thread.transient && params.turnId.startsWith("practice_feedback_")) {
      sink.completed("Read through your response and pick one claim. Add a specific example that shows how it works.", DEMO_MODEL);
      return;
    }
    if (this.inflight.has(params.turnId)) throw new AdapterError("duplicate_turn", `Turn ${params.turnId} already running`);
    if (params.coaching) {
      demoCoach(params.coaching, sink);
      sink.completed("", DEMO_MODEL);
      return;
    }
    if (params.interview) {
      const { interview } = params;
      const request = params.text;
      if (interview.kind === "clarification") {
        const terms = new Set(request.toLowerCase().match(/[a-z]{4,}/g));
        const match = interview.requirements.findIndex((requirement) =>
          requirement.toLowerCase().match(/[a-z]{4,}/g)?.some((word) => terms.has(word)));
        const reply = /\b(?:hint|solution|correct answer|solve it|answer key)\b/i.test(request)
          ? "defer" : match === -1 ? "unspecified" : String(match);
        sink.completed(reply, DEMO_MODEL);
      } else {
        sink.completed(`Let’s work through this together. For “${interview.prompt.slice(0, 240)}”, what small test case would help us check your approach?`, DEMO_MODEL);
      }
      return;
    }
    const makeNotebook = !params.coachingReply && !params.context?.codeRun && !!sink.tool && /\bnotebook\b/i.test(params.text)
      && /\b(add|append|compose|create|edit|make|put|record|revise|save|update|write)\b/i.test(params.text);
    const hasAttachments = !!params.context?.attachments?.length;
    let reply = hasAttachments || params.coachingReply ? "" : makeNotebook ? "I’m putting the explanation in the notebook." : this.compose(thread, params, sink);
    const entry: Inflight = { threadId: params.threadId, timer: null, sink };
    this.inflight.set(params.turnId, entry);
    const object = params.context?.selectedObject;
    const selection = params.context?.selection;
    if (hasAttachments && sink.tool) {
      const text = params.text.toLowerCase();
      const readOnly = /(?:just|only) (?:read|answer)/.test(text);
      const noTranscription = /(?:don['’]t|do not|without|no) transcri/.test(text);
      const noPlacement = /(?:don['’]t|do not|without|no) (?:plac|put|keep|add)/.test(text);
      const place = !readOnly && !noPlacement && /(?:put|place|keep|add).*canvas/.test(text);
      const transcribe = !readOnly && !noTranscription && (/transcrib/.test(text) || (!place && /handwrit/.test(text)));
      if (transcribe) {
        const written = sink.tool({ name: "write_transcription", actionId: "demo-attachment-transcription", args: { lines: SAMPLE_TRANSCRIPTION } });
        reply = written.ok ? "I added a sample transcription beside the photo. You can edit the lines on the canvas."
          : "I couldn’t add a transcription for that photo.";
      } else if (place) {
        const placed = sink.tool({ name: "place_photo", actionId: "demo-place-attachment", args: {} });
        reply = placed.ok ? "I placed your attachment on the canvas." : "I couldn’t place the attachment.";
      } else {
        reply = "I’ll keep the attachment here in chat. The demo tutor can show how placement and transcription work.";
      }
    } else if (!makeNotebook && object?.kind === "image" && selection?.kind === "object" && selection.intent === "transcribe" && sink.tool) {
      const photo = sink.tool({ name: "read_photo", actionId: "demo-photo", args: {} });
      const written = photo.ok && sink.tool({ name: "write_transcription", actionId: "demo-transcription", args: { lines: SAMPLE_TRANSCRIPTION } });
      reply = written && written.ok ? "I added four editable lines beside the photo. Check the last digit on line 2 and the first word on line 3." : "I couldn't add transcription lines for that photo.";
    } else if (!makeNotebook && object?.transcription && sink.tool) {
      sink.tool({ name: "highlight", actionId: "demo-line", args: { objectId: object.id, expectedRevision: object.revision } });
      reply = "Looking at line " + object.transcription.line + ", " + object.text + " What operation connects this step to the one before it?";
    } else if (!makeNotebook && object && sink.tool && !params.coachingReply) {
      const newLabel = /^rename this label to (.+)$/i.exec(params.text.trim())?.[1];
      const label = sink.tool({
        name: "add_label", actionId: "demo-label",
        args: { objectId: object.id, expectedRevision: object.revision, text: newLabel ?? (object.text || "Discussed with the tutor") },
      });
      if (newLabel) reply = label.ok ? `I renamed the label to “${newLabel}”.` : "I couldn’t rename the selected label.";
      const revision = label.ok ? (label.value as { revision: number }).revision : object.revision;
      sink.tool({ name: "move_view", actionId: "demo-view", args: { objectId: object.id, expectedRevision: revision } });
    }

    if (hasAttachments && params.context?.codeRun) {
      reply = [this.compose(thread, params, sink), reply].filter(Boolean).join("\n\n");
    }
    if (params.coachingReply) {
      const acknowledgment = demoCoachReply(params.coachingReply, sink);
      reply = reply ? `${reply} ${acknowledgment}` : acknowledgment;
    }
    if (makeNotebook && hasAttachments) {
      reply = `${reply ? `${reply} ` : ""}I’m putting the explanation in the notebook.`;
    }
    let chunks = chunk(reply);
    let composedNotebook = false;
    let i = 0;
    const step = () => {
      if (!this.inflight.has(params.turnId)) return;
      if (i < chunks.length) {
        sink.delta(i, chunks[i]!);
        i += 1;
        entry.timer = setTimeout(step, this.delayMs);
        return;
      }
      if (makeNotebook && !composedNotebook) {
        composedNotebook = true;
        let confirmation: string;
        try {
          confirmation = this.composeNotebook(thread, params, sink);
        } catch {
          this.inflight.delete(params.turnId);
          sink.error(new AdapterError("notebook_failed", "The demo tutor could not write the notebook.").toBody());
          return;
        }
        // Subsequent deltas are suffixes, so only emit the saved confirmation after the provisional lead-in.
        chunks = [...chunks, ...chunk(` ${confirmation}`)];
        reply = `${reply} ${confirmation}`;
        entry.timer = setTimeout(step, this.delayMs);
        return;
      }
      this.inflight.delete(params.turnId);
      thread.learnerTurns += 1;
      thread.previous = params.text;
      sink.completed(reply, DEMO_MODEL);
    };
    // Keep the turn open long enough to start the next draft before the composition lands.
    entry.timer = setTimeout(step, makeNotebook ? Math.min(3_500, this.delayMs * 80) : 0);
  }

  private composeNotebook(thread: DemoThread, params: TutorPrompt, sink: TurnSink): string {
    const tools = demoTools(sink, params.turnId);
    if (!tools) return "The notebook is unavailable.";
    let objects = tools.ok<CanvasObject[]>("read_current_objects") ?? [];
    if (!objects.length) {
      demoDiagram(thread.lessonId, sink);
      objects = tools.ok<CanvasObject[]>("read_current_objects") ?? [];
    }
    const rings = objects.filter((object) => object.kind === "ring" || object.kind === "ellipse").slice(0, 3);
    const diagram = rings.length ? rings : objects.slice(0, 1);
    const stableId = params.learnerMessageId ?? params.turnId;
    const pageId = `notebook-${stableId}`;
    const pages = tools.ok<NotebookPage[]>("read_notebook") ?? [];
    const revising = /\brevise\b/i.test(params.text);
    const editing = revising || /\b(update|edit|append)\b/i.test(params.text);
    const previous = editing ? pages.at(-1) : undefined;
    const firstPassage = "A satellite’s distance ring represents every possible position at the same range. If the signal travels for $t$ seconds at speed $c$, its range is $r=ct$.\n\n$$r=c(t_{\\mathrm{receive}}-t_{\\mathrm{send}})$$\n\nWhere two rings cross, both distance measurements agree. A third ring can resolve the ambiguity.";
    const blocks = previous?.blocks.map(notebookBlockInput) ?? [];
    const passage = revising && blocks.find((block) => block.kind === "passage");
    if (previous && passage) {
      const text = "A distance ring shows all possible receiver positions at one measured range. Compare the crossings with a third ring to find the position that fits all three measurements.";
      if (passage.text === text) return "The revised explanation is already in your notebook.";
      passage.text = text;
      const result = tools.ok<NotebookPage>("compose_notebook", {
        pageId: previous.id, expectedRevision: previous.revision, blocks,
      });
      return result ? `I revised the first passage in “${result.title}”.` : "The revision couldn’t be saved.";
    }
    if (blocks.some((block) => block.id === `passage-${stableId}`) || (!editing && pages.some((page) => page.id === pageId))) {
      return "You can find the saved explanation under Notebook.";
    }
    const additions = diagram.length && !previous ? 2 : 1;
    if (blocks.length + additions > NOTEBOOK_BLOCK_LIMIT) return "This page is full.";
    blocks.push({
      kind: "passage", id: `passage-${stableId}`,
      text: previous ? "A third range measurement lets you check which candidate point fits all the distances." : firstPassage,
    });
    if (diagram.length && !previous) blocks.push({ kind: "diagram", id: `diagram-${stableId}`, objectIds: diagram.map((object) => object.id) });
    const result = tools.ok<NotebookPage>("compose_notebook", {
      pageId: previous?.id ?? pageId, ...(previous ? { expectedRevision: previous.revision } : { title: "Distance rings and range" }), blocks,
    });
    return result ? `I saved “${result.title}”. Open Notebook to review or undo my edit.` : "The composition couldn’t be saved.";
  }

  /**
   * The reply, after the turn's actions are recorded. Order: a correction of
   * an interpretation; a request for a fresh example; a request about the
   * current question (hint, skip, …, recorded as evidence first); a new GPS or
   * fractions lesson; else a teaching reply. Observations are filed after the
   * turn's own evidence, so a hint asked for now is cited. A correction made
   * on an earlier turn opens the reply that follows it.
   */
  private compose(thread: DemoThread, params: TutorPrompt, sink: TurnSink): string {
    const run = params.context?.codeRun;
    if (run) {
      const failed = run.updates.filter((update) => update.type === "test" && !update.result.passed).length;
      const next = failed
        ? "Compare the expected and actual values in the first failed test. Which line in the submitted code produced that value?"
        : "Compare the observed output with what you expected from the submitted code. Which line would you trace first?";
      return `**Revision ${run.revision.revision} · ${codeRunStatusText[run.status]}**\n\n${next}`;
    }
    if (params.conceptComparison) return JSON.stringify(demoConceptConnection(params.conceptComparison));
    if (params.study) return demoStudy(thread.lessonId, params.study, sink);
    const change = params.studyChange;
    if (change && /\blimit the API integration drill to 20 minutes\b/i.test(params.text)) {
      const activity = change.activities.find(({ id }) => id === "integration");
      if (activity && activity.minutes !== 20) {
        const result = sink.tool?.({
          name: "propose_study_change", actionId: "demo-study-duration",
          args: { id: activity.id, minutes: 20, revision: change.revision },
        });
        if (result?.ok) return "Let’s give the integration drill 20 minutes and focus on the main API flow. Review how that would affect your schedule below.";
        if (result?.code === "stale_revision") return "The plan changed while I was preparing the suggestion. Review the current study plan before trying again.";
      }
    }
    if (/^what is idempotency\??$/i.test(params.text.trim())) {
      const term = "Idempotency";
      const definition = "Repeating an operation has the same effect as doing it once.";
      const example = "Setting a light switch to off twice leaves the light off.";
      sink.tool?.({ name: "save_glossary_term", actionId: "demo-idempotency", args: { term, definition, example } });
      return `**${term}**\n\n${definition}\n\n**Example**\n\n${example}`;
    }
    if (params.freeformQuestion) {
      return demoReply(params.text, thread.learnerTurns + 1, thread.previous);
    }
    // S13: keep exchanges worth revisiting in the question bank (first answer wrong, or solved only with help).
    const t = demoTools(sink, params.turnId);
    const saved = t ? demoAutoSave(t, t.ok<LessonQuestions>("read_questions")) : [];
    return beforeFooter(this.reply(thread, params, sink, t), savedLine(saved));
  }

  /** One DemoTools per turn: its action IDs are numbered, so a second instance would reuse them. */
  private reply(thread: DemoThread, params: TutorPrompt, sink: TurnSink, t: ReturnType<typeof demoTools>): string {
    const { text, turnId } = params;
    const learner = params.learner ?? null;
    if (/\bhow are you adapting\b/i.test(text) && learner) {
      const paces = learner.topics.map((topic) => {
        const pace = learner.pace?.find((item) => item.topic === topic);
        return pace ? `For ${topic}, I’m teaching ${PACE_LABEL[pace.value].toLowerCase()}.` :
          `For ${topic}, the teaching pace is unknown. I’ll check the next step with you.`;
      });
      const notes = learner.observations.slice(0, 3).map((note) => note.interpretation);
      const minutes = learner.studyMinutes === undefined ? "" : `This lesson has ${learner.studyMinutes} recorded study minutes.`;
      return [...paces, ...notes, minutes].filter(Boolean).join("\n\n") || "We can start with a short practice question to set the pace.";
    }
    // Observations, corrections and context go through the same classroom tools a real model calls.
    // S13: Practice on a saved card opens a fresh question testing the same idea.
    const practiced = learner?.practice ? demoPractice(thread.lessonId, learner.practice, t?.ok<LessonQuestions>("read_questions") ?? null, sink) : null;
    if (practiced) return practiced;
    const tangent = /^\s*(?:tangent|side question):\s*(.{1,100})/i.exec(text);
    if (tangent && sink.tool?.({ name: "create_exploration", actionId: "demo-exploration", args: { topic: tangent[1]!.trim() } }).ok) {
      return "I made a linked lesson for that question under Explorations. We can continue here and come back to the detour whenever you like.";
    }
    const observe = () => demoObserve(t);
    const ctx = () => t?.ok<TutorLearnerContext>("read_learner_context") ?? learner;
    if (t && isObservationCorrection(text)) {
      observe();
      const corrected = demoCorrectObservation(text, ctx(), t);
      if (corrected) return corrected; // the next turn opens by building on it
    }
    const honour = honourCorrection(learner, thread.honoured);
    const withHonour = (reply: string) => (honour ? `${honour}\n\n${reply}` : reply);
    if (sink.question && wantsFreshExercise(text)) {
      observe();
      const fresh = demoFreshExercise(thread.lessonId, ctx(), t?.ok<LessonQuestions>("read_questions") ?? null, sink);
      if (fresh) return withHonour(fresh);
    }
    // A request about the current question (hint, skip, …) is recorded as evidence first, then answered.
    const intent = sink.tool ? evidenceIntent(text) : null;
    const assisted = intent ? demoEvidence(intent, text, sink, turnId) : null;
    if (assisted) {
      observe();
      return withHonour(assisted);
    }
    const subject = thread.learnerTurns === 0 ? questionSentences(text).join(" ") : text;
    if (isGpsTopic(subject)) {
      demoGpsLesson(thread.lessonId, sink);
      const earlier = recall(thread.learnerTurns === 0 ? learner : ctx());
      return earlier ? `${earlier}\n\n${GPS_REPLY}` : GPS_REPLY;
    }
    if (isFractionsTopic(subject)) {
      demoFractionsLesson(thread.lessonId, sink);
      const earlier = recall(thread.learnerTurns === 0 ? learner : ctx());
      return [earlier, FRACTIONS_REPLY, "(Demo tutor — deterministic reply, no model was called.)"].filter(Boolean).join("\n\n");
    }
    // Count only answered turns, so a stopped or failed turn that is retried reads as the same question.
    if (thread.learnerTurns === 0 && !params.context?.selection) demoDiagram(thread.lessonId, sink);
    observe();
    return withHonour(demoReply(text, thread.learnerTurns + 1, thread.previous));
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
  /**
   * The lesson's steps (S11). Step 1 (two rings) can be solved on its own; the
   * receiver question needs the third ring and is where a hint helps; the bonus
   * is optional — skipping it leaves its skill untested.
   */
  steps: [
    {
      key: "ab",
      rings: ["a", "b"],
      skill: { id: "gps.two-rings", label: "Where two distance rings cross" },
      prompt:
        "Step 1 — a receiver 15,000 km from satellite A and 12,500 km from B lies on both rings. " +
        "Mark every point where rings A and B cross, then Check my answer.",
      hints: [
        "A point on both rings is the right distance from A and from B at the same time — look where the two circles cross.",
        "Two overlapping circles cross at exactly two points. Mark both.",
      ],
    },
    {
      key: "receiver",
      rings: ["a", "b", "c"],
      skill: { id: "gps.third-ring", label: "Using a third ring to pick one position" },
      hints: [
        "Of the two places where rings A and B cross, only one is also 10,000 km from satellite C.",
        "Follow ring C: it passes through just one of your two crossings. Remove the mark that isn't on it.",
      ],
      solution:
        "Only one point is on all three rings: the receiver, near (300, 260) — 15,000 km from A, 12,500 km from B and 10,000 km from C. " +
        "The other A–B crossing is not on ring C, so it is ruled out.",
    },
    {
      key: "bc",
      rings: ["b", "c"],
      skill: { id: "gps.touching-rings", label: "When two rings touch at one point" },
      prompt:
        "Bonus — two rings can also just touch. Drag satellite C until rings B and C touch at a single point, mark that point, then Check my answer. (Skip this if you like.)",
      hints: [
        "Rings touch when the distance between their centers equals the sum of their radii (12,500 km + 10,000 km).",
        "Drag C straight away from B until the two circles meet at one point, then mark it.",
      ],
    },
  ],
} as const;

const KM_PER_UNIT = 100;

/** Stable object and question IDs for a lesson's GPS fixture. */
export function gpsIds(lessonId: string) {
  const id = (part: string) => `gps-${part}-${lessonId}`.slice(0, 128);
  return {
    ring: (key: string) => id(`ring-${key}`),
    label: (key: string) => id(`label-${key}`),
    /** The receiver question (S10's question; step 2 of the lesson). */
    question: id("question"),
    /** A step's question: "ab" (step 1), "receiver" (= question), "bc" (bonus). */
    step: (key: string) => (key === "receiver" ? id("question") : id(`question-${key}`)),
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
  for (const step of GPS_FIXTURE.steps) {
    sink.question?.({
      questionId: ids.step(step.key),
      prompt: "prompt" in step ? step.prompt : GPS_FIXTURE.prompt,
      criteria: { kind: "ring_intersection", ringIds: step.rings.map((k) => ids.ring(k)), tolerance: GPS_FIXTURE.tolerance },
      skill: { ...step.skill },
      hints: [...step.hints],
      ...("solution" in step && { solution: step.solution }),
    });
  }
}

export const GPS_REPLY = [
  "A GPS receiver measures how long each satellite's signal took to arrive. Time × the speed of light gives a distance, and every point at that distance from the satellite forms a ring around it.",
  "I've drawn three rings on the canvas. Two rings usually cross at two points, so two satellites leave two candidates; the third ring picks one of them.",
  "Work through the steps on the question card: first where rings A and B cross, then where the receiver is. Drag a satellite to see the crossings move. Ask for a hint whenever you want one — I'll note that you used it.",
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

// ---------------------------------------------------------------- learner evidence in chat (S11)

export type EvidenceIntent = EvidenceInput["kind"];

/** What a chat message asks of the current question, if anything. Deterministic keyword rules (the demo has no model). */
export function evidenceIntent(text: string): EvidenceIntent | null {
  const t = text.trim();
  // Act on a request, not a mention (e.g. "don't show me the answer").
  const request = t.toLowerCase().replace(/^(?:please\s+)?(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/, "");
  if (/^(?:show|tell|give|reveal)(?: me)? (?:the |an? )?(?:answer|solution)\b/.test(request)) return "reveal";
  if (/^(?:(?:can|could|may) i (?:have|get) |i (?:need|want|would like) |(?:give me|offer) )?(?:another |an? |the next )?(?:hint|clue|nudge)\b/.test(request)) return "hint";
  if (/^(?:(?:let['’]s|can we|i want to) )?skip\b/.test(request)) return "skip";
  if (/\b(i (just )?guessed|lucky guess|was a guess|by luck)\b/i.test(t)) return "correction";
  if (/^(i think|i reckon|my working|because|so if)\b/i.test(t)) return "thought";
  if (/\b(what does|what do you mean|what is meant|what's meant|mean by|confused about)\b/i.test(t)) return "clarification";
  return null;
}

/**
 * Record what the learner asked for, then say it. Returns the reply, or null
 * when nothing applies (no question yet), so the turn falls back to teaching.
 */
export function demoEvidence(intent: EvidenceIntent, text: string, sink: TurnSink, turnId = "turn"): string | null {
  // Same lesson-scoped, validated, receipt-backed tools a real model calls (S09 classroom tools).
  let calls = 0;
  const tool = <T>(name: string, args: Record<string, unknown> = {}): T | null => {
    const out = sink.tool!({ name, actionId: `demo-${turnId}-${name}-${calls++}`, args });
    return out.ok ? (out.value as T) : null;
  };
  const failure = (name: string, args: Record<string, unknown>) => sink.tool!({ name, actionId: `demo-${turnId}-${name}-${calls++}`, args });
  const lesson = tool<LessonQuestions>("read_questions");
  const footer = "(Demo tutor — deterministic reply, no model was called.)";
  let evidence: EvidenceInput;
  if (intent === "correction") {
    // "I guessed that": re-read the most recent attempt as not yet demonstrated, keeping the attempt itself.
    const latest = lesson?.questions.flatMap((q) => q.attempts).sort((a, b) => a.sequence - b.sequence).at(-1);
    if (!latest) return null;
    const out = tool<Evidence>("record_evidence", { questionId: latest.questionId, evidence: { kind: "correction", attemptId: latest.id, text, interpretation: "difficulty" } });
    if (!out) return null;
    return [
      `Thanks for telling me. Your answer stays on record exactly as you submitted it, but I'll treat attempt ${latest.number} as something to practise rather than as solved.`,
      footer,
    ].join("\n\n");
  }
  if (intent === "hint") evidence = { kind: "hint" };
  else if (intent === "reveal") evidence = { kind: "reveal" };
  else if (intent === "skip") evidence = { kind: "skip", reason: text };
  else evidence = { kind: intent, text };
  const out = failure("record_evidence", { evidence });
  if (!out.ok) {
    if (out.code === "no_more_hints") return [out.message, footer].join("\n\n");
    return null;
  }
  const e = out.value as Evidence;
  const q = lesson?.questions.find((x) => x.question.id === e.questionId)?.question;
  const name = q ? `“${q.skill.label}”` : "this question";
  switch (e.kind) {
    case "hint":
      return [`Hint ${e.level}${q ? ` of ${q.hintCount}` : ""} for ${name}: ${e.text}`, "I've noted that you used it — the answer you give next counts as solved with help.", footer].join("\n\n");
    case "reveal":
      return [`Here is the answer to ${name}: ${e.text}`, "Your earlier attempts are kept. If you answer it now, I'll count it as practice with the answer shown.", footer].join("\n\n");
    case "skip": {
      const status = tool<LessonSkills>("read_skills")?.skills.find((s) => s.skill.id === q?.skill.id)?.status ?? "unknown";
      return [`Skipped ${name}. Nothing is marked wrong — it stays “${SKILL_STATUS_TEXT[status]}” until you try it.`, footer].join("\n\n");
    }
    case "clarification":
      return [
        q?.topic === "gps" || !q
          ? `Good question about ${name}. Each ring is every point at one measured distance from a satellite, so “on a ring” means “exactly that far away”.`
          : `Good question about ${name}. Take it one step at a time: say what the question gives you, then what it asks for.`,
        footer,
      ].join("\n\n");
    case "thought":
      return [`Thanks — I've kept your reasoning with ${name}. Check it against the rings, then mark your answer.`, footer].join("\n\n");
    default:
      return null;
  }
}
