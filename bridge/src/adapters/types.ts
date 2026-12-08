import type {
  BridgeErrorBody,
  CanvasObject,
  CatalogModel,
  CoachingReply,
  CoachingReview,
  ConceptCitation,
  ConceptComparison,
  HistoryEntry,
  InstructionPart,
  ObjectCommand,
  Observation,
  OpenQuestionCommand,
  TutorLearnerContext,
  StudyTurn,
  StudyChangeContext,
  Question,
  QuestionVersionRef,
  Readiness,
  RecoveryAction,
  TutorCanvasContext,
} from "@learnt/protocol";

type WithoutCommandId<T> = T extends unknown ? Omit<T, "commandId"> & { commandId?: string } : never;

/** A canvas edit the tutor makes during a turn. The host assigns a command ID when none is given. */
export type TutorCanvasCommand = WithoutCommandId<ObjectCommand> & { requestWiderCanvas?: boolean };

export type TutorCanvasOutcome = { ok: true; object: CanvasObject } | { ok: false; code: string; message: string };

/** A structured question the tutor asks during a turn (the host fills in `kind` and, when missing, the command ID). */
export type TutorQuestionCommand = Omit<OpenQuestionCommand, "commandId" | "kind"> & { commandId?: string };

export type TutorQuestionOutcome = { ok: true; question: Question } | { ok: false; code: string; message: string };

export interface TutorToolCall {
  name: string;
  actionId: string;
  args: Record<string, unknown>;
}

export type TutorToolOutcome =
  | { ok: true; value: unknown; image?: Promise<{ data: string; mimeType: string }> }
  /** `current`: the latest canvas object on a stale edit, or the current interpretation when a corrected one is corrected again (S12). */
  | { ok: false; code: string; message: string; current?: CanvasObject | Observation };

export interface TutorPrompt {
  /** Stable across retries of the same learner message. */
  learnerMessageId?: string;
  threadId: string;
  turnId: string;
  text: string;
  /** This learner message is part of conversational practice alongside a paused question. */
  freeformQuestion?: QuestionVersionRef;
  /** Immutable selection plus changes since the last acknowledged turn on this model thread. */
  context?: TutorCanvasContext & { visualRegionPng?: Uint8Array };
  /** One background Watch along review, or the learner’s explicit reply to one. */
  coaching?: CoachingReview;
  coachingReply?: CoachingReply;
  exercise?: TutorCanvasContext["exercise"];
  /**
   * What the host retrieved for this turn (S12): the active question, each
   * skill's status ("unknown" until tested), relevant observations — this
   * lesson's and, bounded, same-topic ones from other lessons — and the
   * latest corrections.
   */
  learner?: TutorLearnerContext | null;
  /** A study action chosen by the learner and attached by the host. */
  study?: StudyTurn;
  /** Eligible activities on the plan linked to this conversation. */
  studyChange?: StudyChangeContext;
  interview?:
    | { kind: "clarification"; requirements: string[]; history: { text: string; reply?: string }[] }
    | { kind: "collaboration"; prompt: string; options?: string[]; history: { text: string; reply?: string }[] };
  instructions?: InstructionPart[];
  conceptComparison?: ConceptComparison;
  /** Saved material this follow-up can cite by its 1-based position. */
  conceptCandidates?: Omit<ConceptCitation, "source">[];
  effort?: string | null;
  advice?: string;
  /** Successful actions and results already committed before handoff. */
  checkpoint?: { tool: string; result: unknown }[];
}

/** Receives the streamed outcome of one turn. Exactly one terminal call. */
export interface TurnSink {
  delta(index: number, text: string): void;
  /**
   * Edit the lesson canvas as the tutor. The host runs the same command
   * handler as learner edits, with the author taken from this turn; the
   * turn's edits form one history step. Ignored (ok: false) once the turn ended.
   * Optional so adapters and test sinks without canvas access still type-check.
   */
  canvas?(command: TutorCanvasCommand): TutorCanvasOutcome;
  /**
   * Ask a structured question (a versioned prompt with answer criteria) that
   * the learner answers with Check my answer. Re-asking the same question ID
   * with the same content is a no-op. Optional, like `canvas`.
   */
  question?(command: TutorQuestionCommand): TutorQuestionOutcome;

  tool?(call: TutorToolCall): TutorToolOutcome;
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
  openThread(params: {
    lessonId: string;
    model: string | null;
    history: HistoryEntry[];
    signal?: AbortSignal;
    /** A one-off thread owned by the caller, released after its work ends. */
    transient?: boolean;
    /** A new conversation seeded from committed lesson state. */
    contextId?: string;
    role?: "classroom" | "consultant";
    purpose?: "coaching" | "interview";
    managedInstructions?: boolean;
  }): Promise<{
    threadId: string;
    model: string;
    classroom?: boolean;
  }>;
  /** Start a turn. Must return promptly; stream results through `sink`. */
  send(params: TutorPrompt, sink: TurnSink): void;
  /** Cancel an in-flight turn. Returns false when the turn is unknown or already finished. */
  cancel(params: { threadId: string; turnId: string }): boolean;
  /** Release a transient thread and its provider resources. */
  releaseThread?(threadId: string): void | Promise<void>;
  /** Release underlying resources (e.g. embedded SDK runtime). Optional for stateless adapters. */
  dispose?(): Promise<void>;
}

export class AdapterError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly recoverable = false,
    readonly recovery?: RecoveryAction,
    readonly resetAt?: string,
  ) {
    super(message);
  }

  toBody(): BridgeErrorBody {
    const body: BridgeErrorBody = { code: this.code, message: this.message, recoverable: this.recoverable };
    if (this.recovery) body.recovery = this.recovery;
    if (this.resetAt) body.resetAt = this.resetAt;
    return body;
  }
}
