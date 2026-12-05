import type { TutorAdapter, TutorToolCall, TutorToolOutcome } from "@learnt/bridge";
import {
  incidentalCorrection, type CanvasObject, type CoachingCommand, type CoachingNote, type CoachingReply,
  type CoachingReview, type CoachingState, type LessonEvent, type Message, type SelectionReference, type WorkAnchor,
} from "@learnt/protocol";
import type { EventBus } from "./bus.ts";
import { LEARNER, resolveSelection, type CanvasStore } from "./canvas.ts";
import { learningPreferences } from "./learningPreferences.ts";
import { utcnow } from "./db.ts";
import type { ObservationStore } from "./observations.ts";
import type { QuestionStore } from "./questions.ts";
import { InvalidPayload, parseCoachingDecision, type CoachingDecision } from "./protocol.ts";
import { CommandRejected, newId, payloadHash, type Outcome } from "./store.ts";
import { systemWorkClock, WorkPause, type WorkClock } from "./workPause.ts";

interface Memory {
  deferred: { note: CoachingNote; revision: number } | null;
  replies: CoachingReply[];
  undoneIssues: string[];
  dismissedIssues: string[];
}

interface Session {
  state: CoachingState;
  memory: Memory;
}

interface Review {
  id: string;
  decided?: boolean;
  abort: AbortController;
  threadId?: string;
  cancelTimeout: () => void;
}

const stripSpace = (text: string) => text.replace(/\s+/g, "");
const spellingObjective = /spell|proofread|copy.?edit|grammar|punctuation|word choice|vocab/i;

function locate(draft: CanvasObject, decision: CoachingDecision): WorkAnchor {
  const { quote } = decision;
  const start = decision.start ?? draft.text.indexOf(quote);
  if (start < 0 || draft.text.slice(start, start + quote.length) !== quote
    || (decision.start === undefined && draft.text.indexOf(quote, start + 1) >= 0)) {
    throw new InvalidPayload("Quote a unique passage from the reviewed draft, or provide its exact starting offset.");
  }
  return {
    objectId: draft.id, revision: draft.revision, start, end: start + quote.length, quote,
    line: draft.text.slice(0, start).split("\n").length,
  };
}

/** Use the exact sentence or code line around the quoted text to compare evidence. */
function passage(text: string, anchor: WorkAnchor, mode: CoachingState["mode"]): string {
  const boundary = mode === "code" ? /\n/g : /[.!?](?=\s|$)|\n/g;
  let start = 0;
  let end = text.length;
  for (const match of text.matchAll(boundary)) {
    const offset = match.index + 1;
    if (offset <= anchor.start) start = offset;
    else if (offset >= anchor.end) {
      end = offset;
      break;
    }
  }
  return stripSpace(text.slice(start, end));
}

export class CoachingService {
  private readonly pauses: WorkPause;
  private closed = false;
  private readonly reviews = new Map<string, Review>();
  private readonly threads = new Map<string, string>();

  constructor(
    private readonly canvas: CanvasStore,
    private readonly questions: QuestionStore,
    private readonly observations: ObservationStore,
    private readonly bus: EventBus,
    private readonly adapter: TutorAdapter,
    private readonly clock: WorkClock = systemWorkClock,
  ) {
    this.pauses = new WorkPause(clock);
  }

  private get store() { return this.canvas.store; }

  private session(lessonId: string): Session | null {
    const row = this.store.db.get("SELECT state_json, memory_json FROM coaching_sessions WHERE lesson_id = ?", lessonId);
    return row ? { state: JSON.parse(String(row.state_json)), memory: JSON.parse(String(row.memory_json)) } : null;
  }

  private changed(lessonId: string, commandId: string, session: Session, details: { draft?: CanvasObject; reply?: CoachingReply } = {}) {
    const { state, memory } = session;
    this.store.db.run(
      `INSERT INTO coaching_sessions (lesson_id, object_id, state_json, memory_json) VALUES (?, ?, ?, ?)
        ON CONFLICT(lesson_id) DO UPDATE SET state_json = excluded.state_json, memory_json = excluded.memory_json`,
      lessonId, state.objectId, JSON.stringify(state), JSON.stringify(memory),
    );
    return this.store.appendEvent(lessonId, "coaching.changed", commandId, { coaching: state, ...details });
  }

  apply(lessonId: string, cmd: CoachingCommand): Outcome {
    const digest = payloadHash(`lesson:${lessonId}`, cmd);
    let observed: CanvasObject | undefined;
    const outcome = this.store.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      this.store.lessonRow(lessonId);
      let session = this.session(lessonId);
      const events: LessonEvent[] = [];
      if (cmd.kind === "coaching.start") {
        if (session) throw new CommandRejected("work_exists", "This lesson already has a draft.", 409);
        if (cmd.question && !this.store.db.get("SELECT 1 FROM questions WHERE lesson_id = ? AND id = ? AND version = ?", lessonId, cmd.question.id, cmd.question.version)) {
          throw new CommandRejected("question_not_found", "That question version is unavailable for this lesson.", 404);
        }
        const { object, event } = this.canvas.applyObject(lessonId, {
          kind: "object.create", commandId: cmd.commandId,
          object: { kind: "text", x: 0, y: 0, width: 360, height: 160 },
        }, LEARNER);
        session = {
          state: {
            objectId: object.id, mode: cmd.mode, objective: cmd.objective.trim(), watching: true,
            allowPause: cmd.allowPause, question: cmd.question, note: null, edit: null,
            ...(cmd.mode === "code" && cmd.requiresPrediction && { requiresPrediction: true }),
          },
          memory: { deferred: null, replies: [], undoneIssues: [], dismissedIssues: [] },
        };
        events.push(event, this.changed(lessonId, cmd.commandId, session, { draft: object }));
      }
      if (!session) throw new CommandRejected("work_not_found", "Start independent work first.", 404);

      const { state, memory } = session;
      let draft = this.canvas.current(lessonId, state.objectId);
      switch (cmd.kind) {
        case "coaching.watch":
          state.watching = cmd.watching;
          state.allowPause = cmd.allowPause;
          if (!cmd.watching || (!cmd.allowPause && state.note?.kind === "pause")) {
            state.note = null;
            memory.deferred = null;
          }
          events.push(this.changed(lessonId, cmd.commandId, session));
          break;
        case "coaching.edit": {
          this.requireEditable(state);
          this.canvas.atCurrentRevision(lessonId, draft.id, cmd.expectedRevision);
          if (draft.text === cmd.text) break;
          const shouldReview = stripSpace(draft.text) !== stripSpace(cmd.text)
            || this.pauses.has(lessonId) || this.reviews.has(lessonId);
          const edited = this.writeDraft(lessonId, draft, cmd.text, cmd.commandId, LEARNER);
          draft = edited.object;
          events.push(edited.event);
          if (shouldReview && draft.text.trim() && state.watching && !state.note) observed = draft;
          break;
        }
        case "coaching.keep_going":
        case "coaching.dismiss": {
          const note = this.requireNote(state, cmd.noteId);
          if (note.kind === "pause") throw new CommandRejected("work_paused", "Reply to the tutor or turn off Watch along.", 409);
          memory.deferred = cmd.kind === "coaching.keep_going" ? { note, revision: draft.revision } : null;
          if (cmd.kind === "coaching.dismiss") memory.dismissedIssues.push(note.issue);
          state.note = null;
          events.push(this.changed(lessonId, cmd.commandId, session));
          break;
        }
        case "coaching.undo": {
          this.requireEditable(state);
          const edit = state.edit;
          if (!edit || edit.id !== cmd.editId) throw new CommandRejected("edit_expired", "This tutor edit is no longer available.", 409);
          this.canvas.atCurrentRevision(lessonId, draft.id, cmd.expectedRevision);
          let start = edit.anchor.start;
          let previousText = this.version(lessonId, draft.id, edit.revision).text;
          for (let revision = edit.revision + 1; revision <= draft.revision; revision++) {
            const nextText = this.version(lessonId, draft.id, revision).text;
            if (!nextText.startsWith(previousText.slice(0, start + edit.replacement.length))) {
              if (!nextText.endsWith(previousText.slice(start))) {
                throw new CommandRejected("history_conflict", "The corrected word has changed. Keep editing the current draft.", 409);
              }
              start += nextText.length - previousText.length;
            }
            previousText = nextText;
          }
          const text = draft.text.slice(0, start) + edit.anchor.quote + draft.text.slice(start + edit.replacement.length);
          const edited = this.writeDraft(lessonId, draft, text, cmd.commandId, LEARNER);
          draft = edited.object;
          state.edit = null;
          memory.undoneIssues.push(edit.issue, `typo-${edit.anchor.quote.toLowerCase()}`);
          events.push(edited.event, this.changed(lessonId, cmd.commandId, session));
          break;
        }
      }
      const receipt = {
        commandId: cmd.commandId, lessonId, sequence: Number(this.store.lessonRow(lessonId).last_sequence),
        result: { coaching: state, draft },
      };
      this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events, fresh: true };
    });
    if (outcome.events.length) {
      this.cancel(lessonId);
      if (observed) {
        const revision = observed.revision;
        this.pauses.observe(lessonId, () => void this.review(lessonId, revision));
      }
    }
    return outcome;
  }

  /** The reply and the release commit in the same transaction as the learner's chat message. */
  prepareReply(lessonId: string, noteId: string, commandId: string) {
    const session = this.session(lessonId);
    if (!session) throw new CommandRejected("work_not_found", "Start independent work first.", 404);
    const note = this.requireNote(session.state, noteId);
    const selection: SelectionReference = { kind: "object", objectId: note.anchor.objectId, revision: note.anchor.revision };
    return {
      selection,
      commit: (message: Message) => {
        const reply = { note, messageId: message.id, text: message.text };
        session.state.note = null;
        session.memory.deferred = null;
        session.memory.replies = [...session.memory.replies, reply].slice(-12);
        return this.changed(lessonId, commandId, session, { reply });
      },
    };
  }

  replyContext(lessonId: string, messageId: string): CoachingReply | undefined {
    return this.session(lessonId)?.memory.replies.find((reply) => reply.messageId === messageId);
  }

  private requireNote(state: CoachingState, id: string): CoachingNote {
    if (!state.note || state.note.id !== id) {
      throw new CommandRejected("note_expired", "This tutor comment is no longer active.", 409);
    }
    return state.note;
  }

  private requireEditable(state: CoachingState): void {
    if (state.note?.kind === "pause") {
      throw new CommandRejected("work_paused", "Reply to the tutor to resume editing.", 409);
    }
  }

  private version(lessonId: string, objectId: string, revision: number): CanvasObject {
    return resolveSelection(this.store, lessonId, { kind: "object", objectId, revision }).selectedObject!;
  }

  private writeDraft(lessonId: string, draft: CanvasObject, text: string, commandId: string, actor: Parameters<CanvasStore["applyObject"]>[2]) {
    return this.canvas.applyObject(lessonId, {
      kind: "object.label", commandId, objectId: draft.id, expectedRevision: draft.revision, text,
    }, actor, true);
  }

  /** Release active notes in the Settings transaction, preserving the draft and per-lesson choices. */
  releaseDisabledNotesIn(commandId: string): LessonEvent[] {
    const prefs = learningPreferences(this.store.db).values;
    if (prefs.watchAlong && prefs.hardPauses) return [];
    const rows = this.store.db.all(`SELECT lesson_id FROM coaching_sessions
      WHERE json_extract(state_json, '$.note.kind') IS NOT NULL
        AND (? = 0 OR json_extract(state_json, '$.note.kind') = 'pause')`, Number(prefs.watchAlong));
    return rows.map(({ lesson_id }) => {
      const lessonId = String(lesson_id);
      const session = this.session(lessonId)!;
      session.state.note = null;
      session.memory.deferred = null;
      return this.changed(lessonId, commandId, session);
    });
  }

  private async review(lessonId: string, revision: number): Promise<void> {
    const prefs = learningPreferences(this.store.db).values;
    const session = this.session(lessonId);
    if (!session || !session.state.watching || session.state.note || !prefs.watchAlong) return;
    const draft = this.canvas.current(lessonId, session.state.objectId);
    if (draft.revision !== revision) return;
    const run: Review = { id: newId("watch"), abort: new AbortController(), cancelTimeout: () => {} };
    this.reviews.set(lessonId, run);
    const finish = () => {
      if (this.reviews.get(lessonId) !== run) return;
      this.reviews.delete(lessonId);
      run.cancelTimeout();
    };
    run.cancelTimeout = this.clock.schedule(() => {
      if (this.reviews.get(lessonId) === run) this.cancel(lessonId);
    }, 30_000);
    try {
      let threadId = this.threads.get(lessonId);
      if (!threadId) {
        const thread = await this.adapter.openThread({ lessonId, model: null, history: [], signal: run.abort.signal, purpose: "coaching" });
        if (run.abort.signal.aborted) return;
        this.threads.set(lessonId, threadId = thread.threadId);
      }
      run.threadId = threadId;
      const coaching: CoachingReview = {
        mode: session.state.mode, objective: session.state.objective, draft,
        allowPause: prefs.hardPauses && session.state.allowPause, deferred: session.memory.deferred?.note ?? null,
        replies: session.memory.replies, undoneIssues: session.memory.undoneIssues, dismissedIssues: session.memory.dismissedIssues,
      };
      await this.adapter.send({
        threadId, turnId: run.id, text: "Review the independent work at this natural pause.",
        coaching, learner: this.observations.context(lessonId),
        exercise: session.state.question && this.questions.tutorExercise(lessonId, session.state.question),
      }, {
        delta() {},
        completed: finish,
        cancelled: finish,
        error: finish,
        tool: (call) => this.tool(lessonId, run, draft, call),
      });
    } catch (error) {
      if (!run.abort.signal.aborted) console.warn("[learnt] Watch along review failed", error);
      finish();
    }
  }

  private tool(lessonId: string, run: Review, reviewed: CanvasObject, call: TutorToolCall): TutorToolOutcome {
    if (this.closed) return { ok: false, code: "review_ended", message: "The host stopped this review." };
    if (call.name !== "coach_work") return { ok: false, code: "bad_request", message: "Use coach_work for this review." };
    const commandId = `coach_${payloadHash(run.id, { actionId: call.actionId })}`;
    const digest = payloadHash(lessonId, { draft: reviewed.revision, ...call });
    try {
      const { result, events } = this.store.db.write(() => {
        const previous = this.store.existingReceipt(commandId, digest);
        if (previous) return { result: previous.result as TutorToolOutcome, events: [] };
        const events: LessonEvent[] = [];
        let result: TutorToolOutcome;
        try {
          const session = this.session(lessonId);
          if (this.reviews.get(lessonId) !== run || run.decided || !session?.state.watching || session.state.note) {
            throw new CommandRejected("review_ended", "The draft is no longer available for this review.", 409);
          }
          const draft = this.canvas.atCurrentRevision(lessonId, reviewed.id, reviewed.revision);
          const decision = parseCoachingDecision(call.args);
          const anchor = locate(draft, decision);
          this.store.db.conn.exec("SAVEPOINT coaching_tool");
          try {
            events.push(...this.decide(lessonId, session, draft, decision, anchor, run.id, commandId));
          } catch (error) {
            this.store.db.conn.exec("ROLLBACK TO coaching_tool");
            throw error;
          } finally {
            this.store.db.conn.exec("RELEASE coaching_tool");
          }
          result = { ok: true, value: session.state };
        } catch (error) {
          if (!(error instanceof CommandRejected || error instanceof InvalidPayload)) throw error;
          result = { ok: false, code: error instanceof CommandRejected ? error.code : "bad_request", message: error.message };
        }
        this.store.saveReceipt(commandId, lessonId, "tool.coach_work", digest, {
          commandId, lessonId, sequence: Number(this.store.lessonRow(lessonId).last_sequence), result,
        });
        return { result, events };
      });
      if (events.length) run.decided = true;
      this.bus.publish(events);
      return result;
    } catch (error) {
      if (error instanceof CommandRejected) return { ok: false, code: error.code, message: error.message };
      throw error;
    }
  }

  private decide(lessonId: string, session: Session, draft: CanvasObject, decision: CoachingDecision, anchor: WorkAnchor, turnId: string, commandId: string): LessonEvent[] {
    const { state, memory } = session;
    const prefs = learningPreferences(this.store.db).values;
    if (!prefs.watchAlong) throw new CommandRejected("coaching_disabled", "Watch along is off in Learning settings.", 409);
    if (decision.kind === "edit") {
      if (prefs.tutorEdits === "ask-first") throw new CommandRejected("coaching_edit_requires_permission", "Ask before editing the learner’s work.", 409);
      const replacement = decision.replacement;
      const insideWord = /[\p{L}\p{M}\p{N}_]$/u.test(draft.text.slice(0, anchor.start))
        || /^[\p{L}\p{M}\p{N}_]/u.test(draft.text.slice(anchor.end));
      if (state.mode !== "writing" || spellingObjective.test(state.objective) || memory.undoneIssues.includes(decision.issue)
        || memory.undoneIssues.includes(`typo-${anchor.quote.toLowerCase()}`)
        || !replacement || incidentalCorrection(anchor.quote) !== replacement || insideWord) {
        throw new InvalidPayload("Only an incidental, whole-word spelling correction may edit a writing draft.");
      }
      const now = utcnow();
      this.store.db.run(
        `INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at, completed_at, background)
          VALUES (?, ?, 'completed', '', ?, ?, ?, 1)`,
        turnId, lessonId, this.adapter.name, now, now,
      );
      const text = draft.text.slice(0, anchor.start) + replacement + draft.text.slice(anchor.end);
      const edited = this.writeDraft(lessonId, draft, text, commandId, { author: "tutor", turnId });
      state.edit = { id: commandId, issue: decision.issue, message: decision.message, anchor, revision: edited.object.revision, replacement };
      return [edited.event, this.changed(lessonId, commandId, session)];
    }

    if (memory.dismissedIssues.includes(decision.issue)) {
      throw new CommandRejected("note_dismissed", "The learner dismissed this issue.", 409);
    }
    if (decision.replacement !== undefined) throw new InvalidPayload("A comment leaves the passage for the learner to revise.");
    if (decision.kind === "nudge" && memory.deferred?.note.issue === decision.issue) {
      throw new CommandRejected("note_deferred", "The learner chose to keep going on this issue.", 409);
    }
    if (decision.kind === "pause") {
      const deferred = memory.deferred;
      if (!prefs.hardPauses || !state.allowPause || !deferred || decision.issue !== deferred.note.issue || draft.revision <= deferred.revision) {
        throw new CommandRejected("fresh_work_required", "A hard pause requires fresh work on the same issue after Keep going.", 409);
      }
      const baseline = this.version(lessonId, draft.id, deferred.revision);
      const freshPassage = passage(draft.text, anchor, state.mode);
      if (stripSpace(baseline.text).includes(freshPassage)) {
        throw new CommandRejected("fresh_work_required", "The flagged passage has not substantively changed since Keep going.", 409);
      }
    }
    state.note = { id: commandId, kind: decision.kind, issue: decision.issue, message: decision.message, anchor };
    memory.deferred = null;
    return [this.changed(lessonId, commandId, session)];
  }

  private cancel(lessonId: string): void {
    this.pauses.cancel(lessonId);
    const run = this.reviews.get(lessonId);
    if (!run) return;
    this.reviews.delete(lessonId);
    run.cancelTimeout();
    run.abort.abort();
    if (run.threadId) {
      try {
        this.adapter.cancel({ threadId: run.threadId, turnId: run.id });
      } catch (error) {
        console.warn("[learnt] Watch along cancellation failed", error);
      }
    }
  }

  close(): void {
    this.closed = true;
    this.pauses.close();
    for (const lessonId of this.reviews.keys()) this.cancel(lessonId);
  }
}
