/**
 * Questions and Check my answer for one lesson, without React, so it is testable:
 *
 *  - `questions` mirrors GET /questions (each question's latest version and
 *    its attempts) and refreshes when the lesson reaches a newer sequence;
 *  - `submit` waits for this client's queued canvas edits (a mark still being
 *    placed, a nudge still settling) so the graded canvas is the one on
 *    screen, then sends one `question.submit`. A network failure retries with
 *    the same command ID, so the host records one attempt;
 *  - `open` shows a submitted attempt through the history preview: the exact
 *    canvas version it was graded on, read-only, until Return to live;
 *  - `record` (S11) sends Hint, Show answer, Skip, a question about the
 *    question or shared working as one `question.record`; hint and reveal text
 *    arrives in the receipt, already recorded, and only then is shown;
 *  - `editDraft` keeps the card's unsent text on the host (latest only).
 */
import {
  activeQuestion,
  questionStatus,
  type AnswerInput,
  type Attempt,
  type Evidence,
  type EvidenceInput,
  type LessonQuestions,
  type QuestionDraft,
  type QuestionState,
  type RecordEvidenceCommand,
  type RecordEvidenceResult,
  type SubmitAnswerCommand,
  type SubmitAnswerResult,
} from "./questions.ts";
import type { CommandReceipt } from "./host.ts";
import { HttpError } from "./client.ts";
import { CommandIds } from "./chat.ts";

interface AnswerHistory {
  readonly state: { preview: { attempt?: Attempt | null } | null };
  showVersion(sequence: number, attempt: Attempt): Promise<void>;
  returnToLive(): void;
}

export interface AnswerTransport {
  questions(lessonId: string): Promise<LessonQuestions>;
  submit(lessonId: string, command: SubmitAnswerCommand): Promise<CommandReceipt<SubmitAnswerResult>>;
  record?(lessonId: string, command: RecordEvidenceCommand): Promise<CommandReceipt<RecordEvidenceResult>>;
  saveDraft?(lessonId: string, questionId: string, text: string): Promise<{ draft: QuestionDraft | null }>;
  saveAnswerDraft?(lessonId: string, questionId: string, version: number, lastAttempt: number, input: AnswerInput): Promise<void>;
  newId(): string;
  sleep?(ms: number): Promise<void>;
}

export interface AnswerView {
  questions: QuestionState[];
  advanceAfterSubmission?: boolean;
  /** The question being submitted, while its request is in flight. */
  submitting: string | null;
  error: string | null;
  /** The attempt this client last submitted (its feedback stays visible until the next edit cycle). */
  last: Attempt | null;
  /** The question the learner picked on the card; null follows the active one. */
  selected: string | null;
  /** What is being recorded (hint, skip, …) while its request is in flight. */
  recording: EvidenceInput["kind"] | null;
}

const RETRY_DELAYS = [250, 1000];

export interface PausedAnswerDraft {
  input: AnswerInput;
  version: number;
  lastAttempt: number;
  saved?: AnswerInput;
  writing?: AnswerInput;
}

export class AnswerStore {
  private view: AnswerView = { questions: [], submitting: null, error: null, last: null, selected: null, recording: null };
  private draftTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private draftWrites = new Map<string, { text: string; finished: Promise<void> }>();
  private dirtyDrafts = new Map<string, string>();
  private savedDraftTimes = new Map<string, string>();
  private answerDrafts = new Map<string, { input: AnswerInput; version: number; lastAttempt: number; timer: ReturnType<typeof setTimeout> }>();
  private answerDraftWrites = new Map<string, { input: AnswerInput; finished: Promise<void> }>();
  private savedAnswers = new Map<string, AnswerInput | undefined>();
  private listeners = new Set<(v: AnswerView) => void>();
  private loading: Promise<void> | null = null;
  private again = false;
  private known = -1;
  private readonly commands: CommandIds;

  constructor(
    readonly lessonId: string,
    private readonly transport: AnswerTransport,
    /** Wait for this client's queued canvas edits and pending keyboard moves. */
    private readonly settled: () => Promise<void> = async () => {},
    private readonly history: AnswerHistory | null = null,
    private readonly saveSelection?: (questionId: string | null) => void,
  ) {
    this.commands = new CommandIds(() => transport.newId());
  }

  get state(): AnswerView {
    return this.view;
  }

  subscribe(fn: (v: AnswerView) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<AnswerView>): void {
    this.view = { ...this.view, ...patch };
    for (const fn of this.listeners) fn(this.view);
  }

  /** The question to show: the one the learner picked, else the first one not yet answered or skipped. */
  get current(): QuestionState | null {
    return currentQuestion(this.view);
  }

  /** Pick a question (a step) on the card. */
  select(questionId: string | null): void {
    this.set({ selected: questionId, error: null });
    this.saveSelection?.(questionId);
  }

  /** Apply a saved view without publishing a new selection. */
  restoreSelection(questionId: string | null): void {
    if (this.view.selected !== questionId) this.set({ selected: questionId });
  }

  setAdvanceAfterSubmission(advance: boolean): void {
    if (advance !== !!this.view.advanceAfterSubmission) this.set({ advanceAfterSubmission: advance });
  }

  refresh(): Promise<void> {
    if (this.loading) {
      this.again = true;
      return this.loading;
    }
    this.loading = (async () => {
      do {
        this.again = false;
        try {
          const { questions } = await this.transport.questions(this.lessonId);
          for (const { question, draft } of questions) this.noteSavedDraft(question.id, draft);
          // Text still waiting to be saved is newer than the host's copy.
          const local = new Map(this.view.questions.map((q) => [q.question.id, q.draft]));
          this.set({ questions: questions.map((q) => {
            const { id, version } = q.question;
            this.savedAnswers.set(`${id}:${version}`, q.answerDraft);
            const pending = this.answerDrafts.get(id);
            return { ...q, ...(this.dirtyDrafts.has(id) && { draft: local.get(id) ?? null }),
              ...(pending && pending.version === version && pending.lastAttempt === this.lastAttempt(q) && { answerDraft: pending.input }) };
          }) });
        } catch {
          /* keep the last list; the next sequence change retries */
        }
      } while (this.again);
    })().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** The lesson reached `sequence` (a question asked, an attempt from another window): refresh. */
  noteSequence(sequence: number): void {
    if (sequence > this.known) {
      this.known = sequence;
      void this.refresh();
    }
  }

  /** Check my answer. Resolves with the recorded attempt, or null when it couldn't be recorded. */
  submit(questionId: string, questionVersion: number, markIds: () => string[], expectedRevisions?: () => Record<string, number>): Promise<Attempt | null> {
    return this.check(questionId, questionVersion, () => ({ markIds: markIds(), ...(expectedRevisions && { expectedRevisions: expectedRevisions() }) }));
  }

  /** Check my answer on a typed-answer question (S12): the host reads and grades the text. */
  submitTyped(questionId: string, questionVersion: number, answer: string): Promise<Attempt | null> {
    if (!answer.trim()) {
      this.set({ error: "Type your answer first." });
      return Promise.resolve(null);
    }
    return this.check(questionId, questionVersion, () => ({ answer }), false);
  }

  submitChoices(questionId: string, questionVersion: number, choices: number[]): Promise<Attempt | null> {
    return this.check(questionId, questionVersion, () => ({ choices }), false);
  }

  private lastAttempt(state: QuestionState): number {
    return state.attempts.filter((attempt) => attempt.questionVersion === state.question.version).at(-1)?.number ?? 0;
  }

  editAnswerDraft(questionId: string, input: AnswerInput): void {
    const state = this.view.questions.find((q) => q.question.id === questionId);
    if (!state) return;
    const version = state.question.version;
    const lastAttempt = this.lastAttempt(state);
    this.set({ questions: this.view.questions.map((q) => q === state ? { ...q, answerDraft: input } : q) });
    if (!this.transport.saveAnswerDraft) return;
    const previous = this.answerDrafts.get(questionId);
    if (previous) clearTimeout(previous.timer);
    const timer = setTimeout(() => void this.savePendingAnswerDraft(questionId), 350);
    this.answerDrafts.set(questionId, { input, version, lastAttempt, timer });
  }

  captureAnswerDraft(questionId: string): PausedAnswerDraft | undefined {
    const pending = this.answerDrafts.get(questionId);
    if (!pending) return;
    const { input, version, lastAttempt } = pending;
    return { input, version, lastAttempt, saved: this.savedAnswers.get(`${questionId}:${version}`),
      writing: this.answerDraftWrites.get(questionId)?.input };
  }

  restoreAnswerDraft(questionId: string, paused: PausedAnswerDraft): void {
    const state = this.view.questions.find((q) => q.question.id === questionId);
    if (this.answerDrafts.has(questionId) || !state || state.question.version !== paused.version
      || this.lastAttempt(state) !== paused.lastAttempt) return;
    const latest = JSON.stringify(state.answerDraft);
    if (latest !== JSON.stringify(paused.input) &&
      (latest === JSON.stringify(paused.saved) || (paused.writing && latest === JSON.stringify(paused.writing)))) {
      this.editAnswerDraft(questionId, paused.input);
    }
  }

  private async savePendingAnswerDraft(questionId: string): Promise<void> {
    while (this.answerDraftWrites.has(questionId)) await this.answerDraftWrites.get(questionId)?.finished;
    const pending = this.answerDrafts.get(questionId);
    if (!pending || !this.transport.saveAnswerDraft) return;
    const { input, version, lastAttempt } = pending;
    const finish = () => {
      if (this.answerDrafts.get(questionId) === pending) this.answerDrafts.delete(questionId);
    };
    const write = this.transport.saveAnswerDraft(this.lessonId, questionId, version, lastAttempt, input)
      .then(() => {
        this.savedAnswers.set(`${questionId}:${version}`, input);
        finish();
      }).catch((error) => {
        if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
          finish();
          void this.refresh();
        }
      }).finally(() => this.answerDraftWrites.delete(questionId));
    this.answerDraftWrites.set(questionId, { input, finished: write });
    await write;
  }

  private async check(
    questionId: string,
    questionVersion: number,
    body: () => Pick<SubmitAnswerCommand, "markIds" | "answer" | "choices" | "expectedRevisions">,
    waitForCanvas = true,
  ): Promise<Attempt | null> {
    if (this.view.submitting || this.history?.state.preview?.attempt) return null;
    this.set({ submitting: questionId, error: null });
    this.history?.returnToLive();
    let intent: string | undefined;
    try {
      if (waitForCanvas) await this.settled();
      await this.answerDraftWrites.get(questionId)?.finished;
      const payload = { questionId, questionVersion, ...body() };
      intent = `submit:${JSON.stringify(payload)}`;
      const command: SubmitAnswerCommand = { commandId: this.commands.for(intent), kind: "question.submit", ...payload };
      for (let attempt = 0; ; attempt++) {
        try {
          const receipt = await this.transport.submit(this.lessonId, command);
          this.commands.forget(intent);
          const a = receipt.result.attempt;
          const draft = this.answerDrafts.get(questionId);
          if (draft?.version === questionVersion && draft.lastAttempt < a.number) {
            clearTimeout(draft.timer);
            this.answerDrafts.delete(questionId);
          }
          this.set({
            last: a,
            questions: this.view.questions.map((q) => {
              if (q.question.id !== questionId) return q;
              const attempts = merge(q.attempts, a);
              return { ...q, attempts, status: questionStatus(attempts, q.evidence, q.question.version),
                ...(q.question.version === a.questionVersion && { answerDraft: undefined }) };
            }),
          });
          void this.refresh();
          return a;
        } catch (err) {
          const status = err instanceof HttpError ? err.status : 0;
          if ((status === 0 || status >= 500) && attempt < RETRY_DELAYS.length) {
            await (this.transport.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(RETRY_DELAYS[attempt]!);
            continue; // same command ID: the host records the attempt once
          }
          throw err;
        }
      }
    } catch (err) {
      const e = err as HttpError;
      if (intent && e.status >= 400 && e.status < 500) this.commands.forget(intent);
      this.set({
        error:
          e.code === "question_version_stale"
            ? "The tutor changed this question. Read it again, then check your answer."
            : e.status
              ? e.message
              : `Couldn't check your answer — the host is unreachable. Your ${waitForCanvas ? "marks are" : "answer is"} kept.`,
      });
      if (e.code === "question_version_stale") void this.refresh();
      return null;
    } finally {
      this.set({ submitting: null });
    }
  }

  /**
   * Record evidence on a question (Hint, Show answer, Skip, Ask, Share my
   * thinking). Resolves with the stored record — for a hint or reveal, the text
   * to show — or null when it couldn't be recorded. Retries reuse the command ID.
   */
  async record(questionId: string, evidence: EvidenceInput): Promise<Evidence | null> {
    if (this.view.recording || !this.transport.record) return null;
    this.set({ recording: evidence.kind, error: null });
    const questionVersion = this.view.questions.find((q) => q.question.id === questionId)?.question.version;
    const intent = `record:${JSON.stringify({ questionId, questionVersion, evidence })}`;
    const command: RecordEvidenceCommand = { commandId: this.commands.for(intent), kind: "question.record", questionId, questionVersion, evidence };
    try {
      if (evidence.kind === "thought" || evidence.kind === "clarification") {
        this.cancelDraft(questionId);
        await this.savePendingDraft(questionId);
      }
      for (let attempt = 0; ; attempt++) {
        try {
          const { evidence: e } = (await this.transport.record(this.lessonId, command)).result;
          this.commands.forget(intent);
          const clearsDraft = e.kind === "clarification" || e.kind === "thought";
          if (clearsDraft && (evidence.kind === "thought" || evidence.kind === "clarification") &&
              this.dirtyDrafts.get(questionId) === evidence.text) this.dirtyDrafts.delete(questionId);
          this.set({
            questions: this.view.questions.map((q) => {
              if (q.question.id !== questionId) return q;
              const evidence = q.evidence.some((x) => x.id === e.id) ? q.evidence : [...q.evidence, e];
              return { ...q, evidence, status: questionStatus(q.attempts, evidence, q.question.version), draft: clearsDraft && !this.dirtyDrafts.has(questionId) ? null : q.draft };
            }),
          });
          void this.refresh();
          return e;
        } catch (err) {
          const status = err instanceof HttpError ? err.status : 0;
          if ((status === 0 || status >= 500) && attempt < RETRY_DELAYS.length) {
            await (this.transport.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(RETRY_DELAYS[attempt]!);
            continue; // same command ID: recorded once
          }
          throw err;
        }
      }
    } catch (err) {
      const e = err as HttpError;
      if (e.status >= 400 && e.status < 500) this.commands.forget(intent);
      if (e.code === "question_version_stale") void this.refresh();
      this.set({ error: e.status ? e.message : "Couldn't reach the host — nothing was recorded. Try again." });
      return null;
    } finally {
      this.set({ recording: null });
    }
  }

  /** The card's unsent text changed: keep it on the host (debounced; latest only, not evidence). */
  editDraft(questionId: string, text: string, delayMs = 400): void {
    this.set({
      questions: this.view.questions.map((q) =>
        q.question.id === questionId ? { ...q, draft: text ? { questionId, text, updatedAt: q.draft?.updatedAt ?? "" } : null } : q,
      ),
    });
    this.cancelDraft(questionId);
    if (!this.transport.saveDraft) return;
    this.dirtyDrafts.set(questionId, text);
    this.draftTimers.set(questionId, setTimeout(() => {
      this.draftTimers.delete(questionId);
      void this.savePendingDraft(questionId);
    }, delayMs));
  }

  hasPendingDraft(questionId: string): boolean {
    return this.dirtyDrafts.has(questionId);
  }

  savedDraftAt(questionId: string): string {
    return this.savedDraftTimes.get(questionId) ?? "";
  }

  draftBeingSaved(questionId: string): string | undefined {
    return this.draftWrites.get(questionId)?.text;
  }

  private noteSavedDraft(questionId: string, draft: QuestionDraft | null): void {
    if (draft && draft.updatedAt > this.savedDraftAt(questionId)) {
      this.savedDraftTimes.set(questionId, draft.updatedAt);
    }
  }

  async flushDraft(questionId: string): Promise<boolean> {
    this.cancelDraft(questionId);
    const answer = this.answerDrafts.get(questionId);
    if (answer) clearTimeout(answer.timer);
    await Promise.all([this.savePendingDraft(questionId), this.savePendingAnswerDraft(questionId)]);
    return !this.hasPendingDraft(questionId) && !this.answerDrafts.has(questionId);
  }

  private async savePendingDraft(questionId: string): Promise<void> {
    while (this.draftWrites.has(questionId)) await this.draftWrites.get(questionId)?.finished;
    const text = this.dirtyDrafts.get(questionId);
    if (text === undefined || !this.transport.saveDraft) return;
    const write = this.transport.saveDraft(this.lessonId, questionId, text).then(({ draft }) => {
      this.noteSavedDraft(questionId, draft);
      if (this.dirtyDrafts.get(questionId) === text) this.dirtyDrafts.delete(questionId);
    }).catch(() => {
      // Preserve unsaved text across refreshes. The next edit or submission retries.
    }).finally(() => this.draftWrites.delete(questionId));
    this.draftWrites.set(questionId, { text, finished: write });
    await write;
  }

  private cancelDraft(questionId: string): void {
    const timer = this.draftTimers.get(questionId);
    if (timer !== undefined) clearTimeout(timer);
    this.draftTimers.delete(questionId);
  }

  /** Reopen a submitted attempt: the canvas exactly as graded, read-only. */
  open(attempt: Attempt): Promise<void> {
    return this.history?.showVersion(attempt.canvasSequence, attempt) ?? Promise.resolve();
  }

  clearError(): void {
    if (this.view.error) this.set({ error: null });
  }
}

/** The card's question: the picked one if it still exists, else the active one. */
export function currentQuestion(view: Pick<AnswerView, "questions" | "selected" | "advanceAfterSubmission">): QuestionState | null {
  return view.questions.find((q) => q.question.id === view.selected) ?? activeQuestion(view.questions, view.advanceAfterSubmission);
}

function merge(list: Attempt[], a: Attempt): Attempt[] {
  return list.some((x) => x.id === a.id) ? list : [...list, a].sort((x, y) => x.number - y.number);
}

export const STATUS_TEXT: Record<Attempt["result"]["status"], string> = {
  correct: "Correct",
  partial: "Partly right",
  incorrect: "Not yet",
  ungraded: "Submitted for review",
};
