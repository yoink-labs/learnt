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
 *    canvas version it was graded on, read-only, until Return to live.
 */
import type { Attempt, CommandReceipt, LessonQuestions, QuestionState, SubmitAnswerCommand, SubmitAnswerResult } from "@learnt/protocol";
import { HttpError } from "../api.ts";
import type { HistoryStore } from "./historyStore.ts";

export interface AnswerTransport {
  questions(lessonId: string): Promise<LessonQuestions>;
  submit(lessonId: string, command: SubmitAnswerCommand): Promise<CommandReceipt<SubmitAnswerResult>>;
  newId(): string;
  sleep?(ms: number): Promise<void>;
}

export interface AnswerView {
  questions: QuestionState[];
  /** The question being submitted, while its request is in flight. */
  submitting: string | null;
  error: string | null;
  /** The attempt this client last submitted (its feedback stays visible until the next edit cycle). */
  last: Attempt | null;
}

const RETRY_DELAYS = [250, 1000];

export class AnswerStore {
  private view: AnswerView = { questions: [], submitting: null, error: null, last: null };
  private listeners = new Set<(v: AnswerView) => void>();
  private loading: Promise<void> | null = null;
  private again = false;
  private known = -1;

  constructor(
    readonly lessonId: string,
    private readonly transport: AnswerTransport,
    /** Wait for this client's queued canvas edits and pending keyboard moves. */
    private readonly settled: () => Promise<void> = async () => {},
    private readonly history: Pick<HistoryStore, "showVersion" | "returnToLive" | "state"> | null = null,
  ) {}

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

  /** The question to show: the most recently asked one. */
  get current(): QuestionState | null {
    return this.view.questions.at(-1) ?? null;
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
          this.set({ questions });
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
  async submit(questionId: string, questionVersion: number, markIds: () => string[], expectedRevisions?: () => Record<string, number>): Promise<Attempt | null> {
    if (this.view.submitting || this.history?.state.preview?.attempt) return null;
    this.set({ submitting: questionId, error: null });
    this.history?.returnToLive();
    try {
      await this.settled();
      const command: SubmitAnswerCommand = { commandId: this.transport.newId(), kind: "question.submit", questionId, questionVersion, markIds: markIds(), ...(expectedRevisions && { expectedRevisions: expectedRevisions() }) };
      for (let attempt = 0; ; attempt++) {
        try {
          const receipt = await this.transport.submit(this.lessonId, command);
          const a = receipt.result.attempt;
          this.set({ last: a, questions: this.view.questions.map((q) => (q.question.id === questionId ? { ...q, attempts: merge(q.attempts, a) } : q)) });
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
      this.set({
        error:
          e.code === "question_version_stale"
            ? "The tutor changed this question. Read it again, then check your answer."
            : e.status
              ? e.message
              : "Couldn't check your answer — the host is unreachable. Your marks are kept.",
      });
      if (e.code === "question_version_stale") void this.refresh();
      return null;
    } finally {
      this.set({ submitting: null });
    }
  }

  /** Reopen a submitted attempt: the canvas exactly as graded, read-only. */
  open(attempt: Attempt): Promise<void> {
    return this.history?.showVersion(attempt.canvasSequence, attempt) ?? Promise.resolve();
  }

  clearError(): void {
    if (this.view.error) this.set({ error: null });
  }
}

function merge(list: Attempt[], a: Attempt): Attempt[] {
  return list.some((x) => x.id === a.id) ? list : [...list, a].sort((x, y) => x.number - y.number);
}

export const STATUS_TEXT: Record<Attempt["result"]["status"], string> = {
  correct: "Correct",
  partial: "Partly right",
  incorrect: "Not yet",
};
