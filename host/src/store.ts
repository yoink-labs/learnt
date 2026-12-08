import type { Exploration } from "@learnt/protocol";
/**
 * Lesson library: domain writes, command receipts and sequenced events.
 *
 * Every mutation runs in one serialized transaction that writes the command
 * receipt (when there is one), the domain rows and the ordered events together.
 * Callers publish the returned events only after this module has committed.
 */
import { createHash, randomUUID } from "node:crypto";
import { normalizeEquation, tokenizeMath } from "@learnt/protocol";
import type {
  Attempt,
  BridgeErrorBody,
  ConceptCitation,
  ConceptSource,
  EquationMatch,
  GlossaryTerm,
  LibraryEquationMatch,
  CancelTurnCommand,
  HistoryEntry,
  Lesson,
  LessonEvent,
  LessonSnapshot,
  PackLessonMaterial,
  Message,
  PdfCitation,
  RelatedLesson,
  RetryTurnCommand,
  SendMessageCommand,
  SelectionAttachment,
  SelectionReference,
  Turn,
  TutorRoute,
  SettingsReceipt,
  StudyChangeProposal,
} from "@learnt/protocol";
import { type Database, type Row, utcnow } from "./db.ts";
import { registerAsset } from "./lessonAssets.ts";
import { resolveSelection, toCanvasObject } from "./canvas.ts";
import { notebookPageAt, notebookPages } from "./notebook.ts";
import { RECOVERY_ACTIONS, SCHEMA_VERSION } from "./protocol.ts";
import { indexEvent } from "./search.ts";

export type Receipt = { turnId?: string; attemptId?: string; commandId: string; lessonId: string; sequence: number; result: Record<string, unknown> };

export class CommandRejected extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    /** Extra fields for the error body, e.g. `current` on a stale revision. */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll("-", "")}`;
}

/** JSON with sorted keys, compact separators and non-ASCII escaped: byte-identical to Python's `json.dumps(sort_keys=True, separators=(",", ":"))`. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(sort(value)).replace(
    /[\u007f-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** Stable across the Python → TypeScript port, so receipts from older libraries still match retries. */
export function payloadHash(scope: string, payload: Record<string, unknown>): string {
  return createHash("sha256").update(canonicalJson({ scope, payload })).digest("hex");
}

export function tutorMessageText(text: string, purpose: unknown): string {
  return purpose === "math_answer" ? `My math answer: ${text}` : text;
}

export interface Outcome {
  receipt: Receipt;
  events: LessonEvent[];
  /** False when the command ID was already committed and the stored receipt was returned. */
  fresh: boolean;
}

// ---------------------------------------------------------------- row mapping

const s = (v: unknown) => v as string;
const sn = (v: unknown) => (v ?? null) as string | null;

function toLesson(row: Row): Lesson {
  return {
    id: s(row.id),
    title: s(row.title),
    createdAt: s(row.created_at),
    updatedAt: s(row.updated_at),
    latestSequence: Number(row.last_sequence),
  };
}

function toTurn(row: Row): Turn {
  const outcome: Pick<Turn, "reason" | "error" | "route"> = {};
  if (row.route_json != null) outcome.route = JSON.parse(s(row.route_json)) as TutorRoute;
  if (row.stop_reason != null) outcome.reason = s(row.stop_reason);
  if (row.error_json != null) outcome.error = JSON.parse(s(row.error_json)) as BridgeErrorBody;
  return {
    id: s(row.id),
    lessonId: s(row.lesson_id),
    status: s(row.status) as Turn["status"],
    learnerMessageId: s(row.learner_message_id),
    adapter: s(row.adapter),
    model: sn(row.model),
    createdAt: s(row.created_at),
    completedAt: sn(row.completed_at),
    ...outcome,
  };
}

export function toMessage(row: Row): Message {
  return {
    id: s(row.id),
    lessonId: s(row.lesson_id),
    turnId: s(row.turn_id),
    author: s(row.author) as Message["author"],
    ...(row.selection_json ? { selection: JSON.parse(s(row.selection_json)) as SelectionAttachment } : {}),
    ...(row.attachments_json ? { attachments: JSON.parse(s(row.attachments_json)) as Message["attachments"] } : {}),
    ...(row.freeform_question_json ? { freeformQuestion: JSON.parse(s(row.freeform_question_json)) as Message["freeformQuestion"] } : {}),
    text: s(row.text),
    ...(row.glossary_json ? { glossary: JSON.parse(s(row.glossary_json)) as GlossaryTerm[] } : {}),
    ...(row.purpose === "math_answer" ? { purpose: row.purpose } : {}),
    createdAt: s(row.created_at),
  };
}

function toEvent(row: Row): LessonEvent {
  return {
    schemaVersion: SCHEMA_VERSION,
    sequence: Number(row.sequence),
    type: s(row.type),
    lessonId: s(row.lesson_id),
    commandId: sn(row.command_id),
    result: JSON.parse(s(row.result_json)),
  } as LessonEvent;
}

type PrepareCoachingReply = () => {
  selection: SelectionReference;
  commit(message: Message): LessonEvent;
};

export class Store {
  constructor(
    readonly db: Database,
    readonly adapter = "demo",
  ) {}

  // ------------------------------------------------------------ reads

  listLessons(): Lesson[] {
    return this.db.read(() => this.listLessonsIn());
  }

  listLessonsIn({ includeArchived = false } = {}): Lesson[] {
    return this.db.all(`SELECT * FROM lessons l WHERE (archived_at IS NULL OR ?)
      AND NOT EXISTS (SELECT 1 FROM events e WHERE e.lesson_id = l.id AND e.sequence = 2 AND e.type = 'exploration.origin')
      ORDER BY updated_at DESC, id`, Number(includeArchived)).map(toLesson);
  }

  snapshot(lessonId: string): LessonSnapshot {
    return this.db.read(() => {
      const lesson = this.db.get("SELECT * FROM lessons WHERE id = ?", lessonId);
      if (!lesson) throw new CommandRejected("not_found", "Lesson not found", 404);
      const turns = this.db.all("SELECT * FROM turns WHERE lesson_id = ? AND background = 0 ORDER BY rowid", lessonId);
      const coaching = this.db.get("SELECT state_json FROM coaching_sessions WHERE lesson_id = ?", lessonId);
      const packLesson = this.db.get("SELECT material_json FROM pack_lessons WHERE lesson_id = ?", lessonId);
      const diagnostic = this.diagnosticIn(lessonId);
      const messages = this.db.all("SELECT * FROM messages WHERE lesson_id = ? ORDER BY position", lessonId);
      const studyChanges = new Map<string, StudyChangeProposal>();
      for (const row of this.db.all(
        "SELECT result_json FROM events WHERE lesson_id = ? AND type = 'study.change_proposal' ORDER BY sequence", lessonId,
      )) {
        const proposal: StudyChangeProposal = JSON.parse(s(row.result_json));
        studyChanges.set(proposal.messageId, proposal);
      }
      // Reply metadata lives in the same completion event used for replay and restore.
      const replyMetadata = new Map(this.db.all(
        `SELECT json_extract(result_json, '$.message.id') AS message_id,
                json_extract(result_json, '$.message.relatedLesson') AS related_lesson,
                json_extract(result_json, '$.message.conceptCitation') AS concept_citation,
                json_extract(result_json, '$.message.pdfCitations') AS pdf_citations
           FROM events
          WHERE lesson_id = ? AND type = 'turn.completed'
            AND (json_type(result_json, '$.message.relatedLesson') = 'object'
              OR json_type(result_json, '$.message.conceptCitation') = 'object'
              OR json_type(result_json, '$.message.pdfCitations') = 'array')`,
        lessonId,
      ).map((row) => [s(row.message_id), row]));
      return {
        schemaVersion: SCHEMA_VERSION,
        lesson: toLesson(lesson),
        latestSequence: Number(lesson.last_sequence),
        notebook: notebookPages(this.db, lessonId),
        turns: turns.map(toTurn),
        messages: messages.map((row) => {
          const message = toMessage(row);
          const metadata = replyMetadata.get(message.id);
          if (!metadata) return message;
          const relatedLesson = metadata.related_lesson ? JSON.parse(s(metadata.related_lesson)) as RelatedLesson : undefined;
          const conceptCitation = metadata.concept_citation ? JSON.parse(s(metadata.concept_citation)) as ConceptCitation : undefined;
          const pdfCitations = metadata.pdf_citations ? JSON.parse(s(metadata.pdf_citations)) as PdfCitation[] : undefined;
          return {
            ...message,
            ...(this.hasRelatedSource(lessonId, relatedLesson) && { relatedLesson }),
            ...(conceptCitation && this.conceptSourceAvailable(conceptCitation.source) && { conceptCitation }),
            ...(pdfCitations && { pdfCitations }),
          };
        }),
        ...(coaching && { coaching: JSON.parse(s(coaching.state_json)) }),
        ...(packLesson && { packMaterial: JSON.parse(s(packLesson.material_json)) as PackLessonMaterial }),
        ...(diagnostic && { diagnostic }),
        ...(studyChanges.size && { studyChanges: [...studyChanges.values()] }),
        objects: this.db
          .all("SELECT * FROM canvas_objects WHERE lesson_id = ? AND deleted = 0 ORDER BY created_at, id", lessonId)
          .map(toCanvasObject),
      };
    });
  }

  // The committed finish event is the durable completion record for the diagnostic.
  diagnosticIn(lessonId: string): LessonSnapshot["diagnostic"] {
    const row = this.db.get(
      `SELECT s.goal_id, (SELECT e.created_at FROM events e WHERE e.lesson_id = s.lesson_id
           AND e.type = 'study.diagnostic_finished' ORDER BY e.sequence DESC LIMIT 1) AS finished_at
         FROM study_sessions s WHERE s.lesson_id = ? AND s.activity_id = 'diagnostic'`, lessonId,
    );
    return row && { goalId: s(row.goal_id), finishedAt: row.finished_at ? s(row.finished_at) : null };
  }

  searchEquations(lessonId: string, query: string): EquationMatch[] {
    return this.findEquations(query, lessonId).map(({ lessonId: _id, lessonTitle: _title, ...match }) => match);
  }

  findEquations(query: string, lessonId?: string): LibraryEquationMatch[] {
    if (query.length > 2_000) throw new CommandRejected("bad_request", "Equation query exceeds 2,000 characters", 400);
    const tokens = tokenizeMath(query.trim());
    const only = tokens.length === 1 ? tokens[0] : undefined;
    const needle = normalizeEquation(only?.kind === "math" ? only.latex : query);
    if (!needle) {
      throw new CommandRejected("bad_request", "Enter an equation of up to 2,000 characters", 400);
    }
    return this.db.read(() => {
      if (lessonId !== undefined) this.lessonRow(lessonId);
      const rows = this.db.conn.prepare(`
        WITH scoped AS (SELECT id, title FROM lessons WHERE ($lesson IS NULL OR id = $lesson))
        SELECT 'message' AS kind, m.id, m.text, l.id AS lesson_id, l.title FROM messages m
        JOIN scoped l ON l.id = m.lesson_id
        UNION ALL
        SELECT 'canvas', o.id, json_extract(o.state_json, '$.text'), l.id, l.title FROM canvas_objects o
        JOIN scoped l ON l.id = o.lesson_id
        WHERE o.deleted = 0 AND o.kind IN ('text', 'rect', 'ellipse', 'image')
          AND json_extract(o.state_json, '$.transcription.format') IS NOT 'text'
          AND (json_type(o.state_json, '$.transcription') IS NULL OR EXISTS (
            SELECT 1 FROM canvas_objects p WHERE p.id = json_extract(o.state_json, '$.anchorId') AND p.deleted = 0
          ))
        UNION ALL
        SELECT 'notebook', p.id, json_extract(b.value, '$.text'), l.id, l.title
        FROM notebook_pages p JOIN scoped l ON l.id = p.lesson_id
        JOIN notebook_revisions r ON r.lesson_id = p.lesson_id AND r.page_id = p.id AND r.revision = p.revision
        JOIN json_each(r.page_json, '$.blocks') b
        WHERE p.deleted = 0 AND json_extract(b.value, '$.kind') = 'passage'
      `).iterate({ $lesson: lessonId ?? null });
      const matches: LibraryEquationMatch[] = [];
      for (const row of rows) {
        for (const token of tokenizeMath(String(row.text ?? ""))) {
          if (token.kind !== "math" || !normalizeEquation(token.latex).includes(needle)) continue;
          matches.push({ kind: row.kind as EquationMatch["kind"], id: s(row.id), latex: token.latex, display: token.display,
            lessonId: s(row.lesson_id), lessonTitle: s(row.title) });
          if (matches.length === 50) return matches;
        }
      }
      return matches;
    });
  }

  latestSequence(lessonId: string): number | null {
    const row = this.db.read(() => this.db.get("SELECT last_sequence FROM lessons WHERE id = ?", lessonId));
    return row ? Number(row.last_sequence) : null;
  }

  eventsAfter(lessonId: string, after: number): LessonEvent[] {
    return this.db.read(() => this.db.all(
      "SELECT * FROM events WHERE lesson_id = ? AND sequence > ? ORDER BY sequence", lessonId, after,
    ).map((row) => {
      const event = toEvent(row);
      if (event.type === "turn.completed") {
        const message = event.result.message;
        if (message.relatedLesson && !this.hasRelatedSource(lessonId, message.relatedLesson)) delete message.relatedLesson;
        if (message.conceptCitation && !this.conceptSourceAvailable(message.conceptCitation.source)) delete message.conceptCitation;
      }
      return event;
    }));
  }

  /** The origin is the second event committed when creating a linked lesson. */
  explorationOrigin(lessonId: string): Exploration | null {
    const row = this.db.get(
      "SELECT result_json FROM events WHERE lesson_id = ? AND sequence = 2 AND type = 'exploration.origin'", lessonId,
    );
    return row ? JSON.parse(String(row.result_json)) as Exploration : null;
  }

  *explorationAncestors(lessonId: string): Generator<Exploration> {
    let origin = this.explorationOrigin(lessonId);
    while (origin) {
      yield origin;
      origin = this.explorationOrigin(origin.parentId);
    }
  }

  /** Rebuild the model thread through each fork, excluding the turn being sent or retried. */
  history(lessonId: string, turnId: string | null = null): HistoryEntry[] {
    return this.db.read(() => {
      const current = turnId ? this.db.get("SELECT learner_message_id FROM turns WHERE id = ?", turnId) : undefined;
      const segments = [this.db.all("SELECT * FROM messages WHERE lesson_id = ? ORDER BY position", lessonId)];
      for (const origin of this.explorationAncestors(lessonId)) {
        segments.push(this.db.all(
          "SELECT * FROM messages WHERE lesson_id = ? AND position <= (SELECT position FROM messages WHERE id = ?) ORDER BY position",
          origin.parentId, origin.anchor.id,
        ));
      }
      return segments.reverse().flat()
        .filter((r) => r.turn_id !== turnId && r.id !== current?.learner_message_id)
        .map((r) => ({
          author: s(r.author) as HistoryEntry["author"], text: tutorMessageText(s(r.text), r.purpose),
          ...(r.selection_json ? { selection: JSON.parse(s(r.selection_json)) as SelectionAttachment } : {}),
        }));
    });
  }

  tutorReply(lessonId: string, messageId: string): Message {
    const row = this.db.get("SELECT * FROM messages WHERE lesson_id = ? AND id = ? AND author = 'tutor'", lessonId, messageId);
    if (!row) throw new CommandRejected("not_found", "Tutor reply not found in this lesson", 404);
    return toMessage(row);
  }

  learnerMessage(turnId: string): Message {
    return this.messageRow(this.turnRow(turnId).learnerMessageId);
  }

  private hasRelatedSource(lessonId: string, source?: RelatedLesson): source is RelatedLesson {
    return !!source && source.lessonId !== lessonId && !!this.db.get(
      "SELECT 1 FROM messages WHERE id = ? AND lesson_id = ?", source.messageId, source.lessonId,
    );
  }

  conceptSourceAvailable(source: ConceptSource): boolean {
    const { lessonId } = source;
    if (source.kind === "notebook") {
      return !!notebookPageAt(this.db, lessonId, source.pageId)?.blocks.some((block) => block.id === source.blockId && block.kind === "passage");
    }
    if (source.kind === "message") {
      return !!this.db.get("SELECT 1 FROM messages WHERE id = ? AND lesson_id = ?", source.messageId, lessonId);
    }
    if (source.kind === "photo") {
      return !!this.db.get(
        `SELECT 1 FROM canvas_objects
          WHERE lesson_id = ? AND id = ? AND kind = 'image' AND deleted = 0
            AND json_type(state_json, '$.assetHash') = 'text'`,
        lessonId, source.objectId,
      );
    }
    return !!this.db.get(
      `SELECT 1 FROM canvas_objects o
        LEFT JOIN canvas_objects a ON a.id = json_extract(o.state_json, '$.anchorId')
        WHERE o.id = ? AND o.lesson_id = ? AND o.deleted = 0
          AND (json_extract(o.state_json, '$.anchorId') IS NULL OR a.deleted = 0)`,
      source.objectId, lessonId,
    );
  }

  /** A retry shares the original learner message and is still the opening question. */
  openingQuestion(lessonId: string, message: Message): string | undefined {
    if (!message.text.trim() || message.purpose) return;
    const first = this.db.get("SELECT id FROM messages WHERE lesson_id = ? ORDER BY position LIMIT 1", lessonId);
    if (first?.id === message.id && !this.explorationOrigin(lessonId)) return message.text;
  }

  hasEarlierTutorReply(message: Message): boolean {
    return !!this.db.get(
      `SELECT 1 FROM messages WHERE lesson_id = ? AND author = 'tutor'
        AND position < (SELECT position FROM messages WHERE id = ?) LIMIT 1`,
      message.lessonId, message.id,
    );
  }

  turn(turnId: string): Turn | null {
    const row = this.db.read(() => this.db.get("SELECT * FROM turns WHERE id = ?", turnId));
    return row ? toTurn(row) : null;
  }

  // ------------------------------------------------------------ write helpers (inside a write transaction)

  appendEvent(
    lessonId: string,
    type: LessonEvent["type"],
    commandId: string | null,
    result: Record<string, unknown>,
    now?: string,
  ): LessonEvent {
    const ts = now ?? utcnow();
    const row = this.db.get(
      "UPDATE lessons SET last_sequence = last_sequence + 1, updated_at = ? WHERE id = ? RETURNING last_sequence",
      ts,
      lessonId,
    );
    const sequence = Number(row!.last_sequence);
    this.db.run(
      "INSERT INTO events (lesson_id, sequence, type, command_id, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      lessonId,
      sequence,
      type,
      commandId,
      JSON.stringify(result),
      ts,
    );
    const event = { schemaVersion: SCHEMA_VERSION, sequence, type, lessonId, commandId, result } as LessonEvent;
    // S14: library search follows the sequenced events, in the same transaction.
    indexEvent(this.db, event);
    return event;
  }

  /** The stored receipt for a retried command ID, or null. Throws when the ID was used for different content. */
  existingReceipt<R = Receipt>(commandId: string, digest: string): R | null {
    const row = this.db.get("SELECT payload_hash, receipt_json FROM command_receipts WHERE command_id = ?", commandId);
    if (!row) return null;
    if (row.payload_hash !== digest) {
      throw new CommandRejected("command_id_reused", "This command ID was already used with different content.", 409);
    }
    return JSON.parse(s(row.receipt_json)) as R;
  }

  saveReceipt(commandId: string, lessonId: string | null, kind: string, digest: string, receipt: Receipt | SettingsReceipt): void {
    this.db.run(
      "INSERT INTO command_receipts (command_id, lesson_id, kind, payload_hash, receipt_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      commandId,
      lessonId,
      kind,
      digest,
      JSON.stringify(receipt),
      utcnow(),
    );
  }

  lessonRow(lessonId: string): Row {
    const row = this.db.get("SELECT * FROM lessons WHERE id = ?", lessonId);
    if (!row) throw new CommandRejected("not_found", "Lesson not found", 404);
    return row;
  }

  private nextPosition(lessonId: string): number {
    return Number(
      this.db.get("SELECT COALESCE(MAX(position), -1) + 1 AS p FROM messages WHERE lesson_id = ?", lessonId)!.p,
    );
  }

  private turnRow(turnId: string): Turn {
    return toTurn(this.db.get("SELECT * FROM turns WHERE id = ?", turnId)!);
  }

  private messageRow(messageId: string): Message {
    return toMessage(this.db.get("SELECT * FROM messages WHERE id = ?", messageId)!);
  }

  // ------------------------------------------------------------ commands

  createLesson(commandId: string, title: string): Outcome {
    return this.db.write(() => this.createLessonIn(commandId, title));
  }

  /** Also used inside a study plan command transaction. */
  createLessonIn(commandId: string, title: string): Outcome {
    const digest = payloadHash("lesson.create", { title });
    const existing = this.existingReceipt(commandId, digest);
    if (existing) return { receipt: existing, events: [], fresh: false };
    const lessonId = newId("lsn");
    const now = utcnow();
    this.db.run(
      "INSERT INTO lessons (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)",
      lessonId,
      title,
      now,
      now,
    );
    // The created event carries the lesson as of this sequence.
    const created: Lesson = { id: lessonId, title, createdAt: now, updatedAt: now, latestSequence: 1 };
    const event = this.appendEvent(lessonId, "lesson.created", commandId, { lesson: created }, now);
    const lesson = toLesson(this.lessonRow(lessonId));
    const receipt: Receipt = { commandId, lessonId, sequence: event.sequence, result: { lesson } };
    this.saveReceipt(commandId, lessonId, "lesson.create", digest, receipt);
    return { receipt, events: [event], fresh: true };
  }

  sendMessage(lessonId: string, cmd: SendMessageCommand, prepareCoachingReply?: PrepareCoachingReply): Outcome {
    return this.db.write(() => this.sendMessageIn(lessonId, cmd, prepareCoachingReply));
  }

  /** Also used inside a study plan command transaction. */
  sendMessageIn(
    lessonId: string, cmd: SendMessageCommand, prepareCoachingReply?: PrepareCoachingReply,
    submitPhoto?: (message: Message) => { attempt: Attempt; event: LessonEvent },
  ): Outcome {
    const digest = payloadHash(`lesson:${lessonId}`, {
      commandId: cmd.commandId, kind: cmd.kind, text: cmd.text, purpose: cmd.purpose, selection: cmd.selection, attachments: cmd.attachments, coachingNoteId: cmd.coachingNoteId,
      photoAnswer: cmd.photoAnswer, freeformQuestion: cmd.freeformQuestion,
    });
    const existing = this.existingReceipt(cmd.commandId, digest);
    if (existing) return { receipt: existing, events: [], fresh: false };
    if (cmd.photoAnswer && !submitPhoto) throw new Error("Photo answer processing is unavailable.");
    this.lessonRow(lessonId);
    if (cmd.freeformQuestion && !this.db.get(
      "SELECT 1 FROM questions WHERE lesson_id = ? AND id = ? AND version = ?",
      lessonId, cmd.freeformQuestion.questionId, cmd.freeformQuestion.questionVersion,
    )) {
      throw new CommandRejected("question_not_found", "The paused question version could not be found.", 404);
    }
    if (this.db.get("SELECT id FROM turns WHERE lesson_id = ? AND status = 'streaming'", lessonId)) {
      throw new CommandRejected("turn_in_progress", "The tutor is still replying. Stop it or wait.", 409);
    }
    const now = utcnow();
    for (const attachment of cmd.attachments ?? []) registerAsset(this.db, lessonId, attachment, now);
    const turnId = newId("turn");
    const messageId = newId("msg");
    const coachingReply = prepareCoachingReply?.();
    const reference = coachingReply?.selection ?? cmd.selection;
    const selection = reference ? resolveSelection(this, lessonId, reference).attachment : undefined;
    const position = this.nextPosition(lessonId);
    this.db.run(
      "INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES (?, ?, 'streaming', ?, ?, ?)",
      turnId,
      lessonId,
      messageId,
      this.adapter,
      now,
    );
    this.db.run(
      "INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position, purpose, selection_json, attachments_json) VALUES (?, ?, ?, 'learner', ?, ?, ?, ?, ?, ?)",
      messageId,
      lessonId,
      turnId,
      cmd.text,
      now,
      position,
      cmd.purpose ?? null,
      selection ? JSON.stringify(selection) : null,
      cmd.attachments ? JSON.stringify(cmd.attachments) : null,
    );
    if (cmd.freeformQuestion) {
      this.db.run("UPDATE messages SET freeform_question_json = ? WHERE id = ?", JSON.stringify(cmd.freeformQuestion), messageId);
    }
    if (cmd.clientId) {
      // Commit the draft cutoff with the receipt. Replaying the receipt skips this write.
      const previous = cmd.draftAt === undefined
        ? this.db.get("SELECT draft FROM reading_state WHERE client_id = ? AND lesson_id = ?", cmd.clientId, lessonId)
        : undefined;
      const legacyDraft = String(previous?.draft ?? "").trim();
      if (!legacyDraft || legacyDraft === cmd.text.trim()) {
        this.db.run(
          `INSERT INTO reading_state (client_id, lesson_id, draft_at, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(client_id, lesson_id) DO UPDATE SET
             draft = '', draft_at = MAX(draft_at, excluded.draft_at), draft_selection_json = NULL, updated_at = excluded.updated_at
           WHERE ? IS NULL OR draft_at <= excluded.draft_at`,
          cmd.clientId, lessonId, cmd.draftAt ?? Date.now(), now, cmd.draftAt ?? null,
        );
      }
    }
    const message = this.messageRow(messageId);
    const turn = this.turnRow(turnId);
    const events = [
      this.appendEvent(lessonId, "message.committed", cmd.commandId, { message }),
      this.appendEvent(lessonId, "turn.started", cmd.commandId, { turn }),
      ...(coachingReply ? [coachingReply.commit(message)] : []),
    ];
    const photo = submitPhoto?.(message);
    if (photo) events.push(photo.event);
    const receipt: Receipt = {
      commandId: cmd.commandId,
      lessonId,
      sequence: events.at(-1)!.sequence,
      result: { turnId, messageId, ...(photo && { attempt: photo.attempt }) },
    };
    this.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
    return { receipt, events, fresh: true };
  }

  /**
   * A learner message and its tutor turn, inside the caller's write
   * transaction (S13's Practice). Same rows and events as `message.send`.
   */
  startLearnerTurnIn(lessonId: string, commandId: string, text: string): { turnId: string; messageId: string; events: LessonEvent[] } {
    this.lessonRow(lessonId);
    if (this.db.get("SELECT id FROM turns WHERE lesson_id = ? AND status = 'streaming'", lessonId)) {
      throw new CommandRejected("turn_in_progress", "The tutor is still replying. Stop it or wait.", 409);
    }
    const now = utcnow();
    const turnId = newId("turn");
    const messageId = newId("msg");
    this.db.run(
      "INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES (?, ?, 'streaming', ?, ?, ?)",
      turnId, lessonId, messageId, this.adapter, now,
    );
    this.db.run(
      "INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position, purpose, selection_json) VALUES (?, ?, ?, 'learner', ?, ?, ?, NULL, NULL)",
      messageId, lessonId, turnId, text, now, this.nextPosition(lessonId),
    );
    const events = [
      this.appendEvent(lessonId, "message.committed", commandId, { message: this.messageRow(messageId) }),
      this.appendEvent(lessonId, "turn.started", commandId, { turn: this.turnRow(turnId) }),
    ];
    return { turnId, messageId, events };
  }

  /** Stop a turn: it is marked interrupted now, and later adapter output for it is ignored. */
  cancelTurn(lessonId: string, cmd: CancelTurnCommand): Outcome {
    const digest = payloadHash(`lesson:${lessonId}`, { commandId: cmd.commandId, kind: cmd.kind, turnId: cmd.turnId });
    return this.db.write(() => {
      const existing = this.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      const lesson = this.lessonRow(lessonId);
      const row = this.db.get("SELECT * FROM turns WHERE id = ? AND lesson_id = ?", cmd.turnId, lessonId);
      if (!row) throw new CommandRejected("not_found", "Turn not found in this lesson", 404);
      const events: LessonEvent[] = [];
      if (row.status === "streaming") events.push(this.interrupt(row, "cancelled", cmd.commandId));
      const sequence = events.length ? events.at(-1)!.sequence : Number(lesson.last_sequence);
      const status = events.length ? "interrupted" : s(row.status);
      const receipt: Receipt = { commandId: cmd.commandId, lessonId, sequence, result: { turnId: cmd.turnId, status } };
      this.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events, fresh: true };
    });
  }

  /**
   * Retry an interrupted or failed turn: a new turn for the same learner
   * message. No learner message is written, so a retry can never duplicate it.
   * Only the lesson's latest turn is retryable, which also makes a second
   * retry (another command ID, e.g. from a second client) a 409 instead of a
   * second reply.
   */
  retryTurn(lessonId: string, cmd: RetryTurnCommand): Outcome & { text: string } {
    const digest = payloadHash(`lesson:${lessonId}`, { commandId: cmd.commandId, kind: cmd.kind, turnId: cmd.turnId });
    return this.db.write(() => {
      const existing = this.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false, text: "" };
      this.lessonRow(lessonId);
      const row = this.db.get("SELECT * FROM turns WHERE id = ? AND lesson_id = ?", cmd.turnId, lessonId);
      if (!row) throw new CommandRejected("not_found", "Turn not found in this lesson", 404);
      if (this.db.get("SELECT id FROM turns WHERE lesson_id = ? AND status = 'streaming'", lessonId)) {
        throw new CommandRejected("turn_in_progress", "The tutor is still replying. Stop it or wait.", 409);
      }
      if (row.status !== "interrupted" && row.status !== "failed") {
        throw new CommandRejected("turn_not_retryable", "Only an interrupted or failed reply can be retried.", 409);
      }
      const latest = this.db.get("SELECT id FROM turns WHERE lesson_id = ? AND background = 0 ORDER BY rowid DESC LIMIT 1", lessonId);
      if (latest?.id !== cmd.turnId) {
        throw new CommandRejected("turn_not_retryable", "Only the latest reply can be retried.", 409);
      }
      const messageId = s(row.learner_message_id);
      const learner = this.db.get("SELECT text, purpose FROM messages WHERE id = ?", messageId);
      const turnId = newId("turn");
      this.db.run(
        "INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES (?, ?, 'streaming', ?, ?, ?)",
        turnId,
        lessonId,
        messageId,
        this.adapter,
        utcnow(),
      );
      const event = this.appendEvent(lessonId, "turn.started", cmd.commandId, { turn: this.turnRow(turnId) });
      const receipt: Receipt = {
        commandId: cmd.commandId,
        lessonId,
        sequence: event.sequence,
        result: { turnId, messageId, retryOf: cmd.turnId },
      };
      this.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events: [event], fresh: true, text: tutorMessageText(s(learner!.text), learner!.purpose) };
    });
  }

  // ------------------------------------------------------------ turn lifecycle (driven by the adapter)

  private interrupt(row: Row, reason: string, commandId: string | null): LessonEvent {
    this.db.run("UPDATE turns SET status = 'interrupted', stop_reason = ?, completed_at = ? WHERE id = ?", reason, utcnow(), s(row.id));
    const turn = this.turnRow(s(row.id));
    return this.appendEvent(s(row.lesson_id), "turn.interrupted", commandId, { turn, reason });
  }

  private streamingTurn(turnId: string): Row | undefined {
    return this.db.get("SELECT * FROM turns WHERE id = ? AND status = 'streaming'", turnId);
  }

  consultedAttempt(lessonId: string, attemptId: string): boolean {
    return !!this.db.get(
      "SELECT 1 FROM turns WHERE lesson_id = ? AND status = 'completed' AND json_extract(route_json, '$.consultedAttemptId') = ?",
      lessonId, attemptId,
    );
  }

  routeTurn(
    turnId: string, route: TutorRoute, resetPreview: boolean,
    active?: { version: string; contextId: string },
  ): LessonEvent[] {
    return this.db.write(() => {
      const row = this.streamingTurn(turnId);
      if (!row) return [];
      const lessonId = s(row.lesson_id);
      if (active) this.db.run(
        "INSERT OR REPLACE INTO lesson_tutors (lesson_id, adapter, config_version, context_id, model_id) VALUES (?, ?, ?, ?, ?)",
        lessonId, this.adapter, active.version, active.contextId, route.active.id,
      );
      this.db.run("UPDATE turns SET route_json = ? WHERE id = ?", JSON.stringify(route), turnId);
      return [this.appendEvent(lessonId, "turn.routed", this.originCommand(lessonId, turnId), { turn: this.turnRow(turnId), resetPreview })];
    });
  }

  /** Commit the tutor reply. No-op (returns []) when the turn already settled. */
  completeTurn(turnId: string, text: string, model: string | null, {
    glossary = [], relatedLesson, conceptCitation, pdfSources = [],
  }: { glossary?: GlossaryTerm[]; relatedLesson?: RelatedLesson; conceptCitation?: ConceptCitation; pdfSources?: number[] } = {}): LessonEvent[] {
    return this.db.write(() => {
      const row = this.streamingTurn(turnId);
      if (!row) return [];
      const lessonId = s(row.lesson_id);
      const now = utcnow();
      const messageId = newId("msg");
      const position = this.nextPosition(lessonId);
      this.db.run(
        "INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position) VALUES (?, ?, ?, 'tutor', ?, ?, ?)",
        messageId,
        lessonId,
        turnId,
        text,
        now,
        position,
      );
      if (glossary.length) this.db.run("UPDATE messages SET glossary_json = ? WHERE id = ?", JSON.stringify(glossary), messageId);
      this.db.run("UPDATE turns SET status = 'completed', model = ?, completed_at = ? WHERE id = ?", model, now, turnId);
      const turn = this.turnRow(turnId);
      const pdfCitations = this.pdfCitations(lessonId, turnId, pdfSources);
      const message = {
        ...this.messageRow(messageId),
        ...(this.hasRelatedSource(lessonId, relatedLesson) && { relatedLesson }),
        ...(conceptCitation && this.conceptSourceAvailable(conceptCitation.source) && { conceptCitation }),
        ...(pdfCitations.length > 0 && { pdfCitations }),
      };
      return [this.appendEvent(lessonId, "turn.completed", this.originCommand(lessonId, turnId), { turn, message })];
    });
  }

  private pdfCitations(lessonId: string, turnId: string, sources: number[]): PdfCitation[] {
    if (!sources.length) return [];
    const learner = this.learnerMessage(turnId);
    if (learner.lessonId !== lessonId) return [];
    const citations = new Map<string, PdfCitation>();
    for (const index of sources) {
      const attachment = learner.attachments?.[index - 1];
      if (attachment?.page === undefined) continue;
      const { hash, page, name } = attachment;
      if (this.db.get("SELECT 1 FROM lesson_assets WHERE lesson_id = ? AND asset_hash = ? AND page = ?", lessonId, hash, page)) {
        citations.set(JSON.stringify([hash, page, name]), { hash, page, name });
      }
    }
    return [...citations.values()];
  }

  interruptTurn(turnId: string, reason: string): LessonEvent[] {
    return this.db.write(() => {
      const row = this.streamingTurn(turnId);
      if (!row) return [];
      return [this.interrupt(row, reason, this.originCommand(s(row.lesson_id), turnId))];
    });
  }

  failTurn(turnId: string, error: Partial<BridgeErrorBody>): LessonEvent[] {
    return this.db.write(() => {
      const row = this.streamingTurn(turnId);
      if (!row) return [];
      const body: BridgeErrorBody = {
        code: String(error.code ?? "unknown"),
        message: String(error.message ?? ""),
        recoverable: Boolean(error.recoverable ?? false),
      };
      if (error.resetAt) body.resetAt = error.resetAt;
      if (error.recovery && (RECOVERY_ACTIONS as readonly string[]).includes(error.recovery)) body.recovery = error.recovery;
      this.db.run(
        "UPDATE turns SET status = 'failed', error_json = ?, completed_at = ? WHERE id = ?",
        JSON.stringify(body),
        utcnow(),
        turnId,
      );
      const turn = this.turnRow(turnId);
      const lessonId = s(row.lesson_id);
      return [this.appendEvent(lessonId, "turn.failed", this.originCommand(lessonId, turnId), { turn, error: body })];
    });
  }

  /** On startup: a turn left streaming by a previous process is interrupted; its learner message stays. */
  interruptIncompleteTurns(reason = "host_restart"): LessonEvent[] {
    return this.db.write(() =>
      this.db
        .all("SELECT * FROM turns WHERE status = 'streaming'")
        .map((r) => this.interrupt(r, reason, this.originCommand(s(r.lesson_id), s(r.id)))),
    );
  }

  private originCommand(lessonId: string, turnId: string): string | null {
    const row = this.db.get(
      "SELECT command_id FROM events WHERE lesson_id = ? AND type = 'turn.started' AND json_extract(result_json, '$.turn.id') = ?",
      lessonId,
      turnId,
    );
    return row ? sn(row.command_id) : null;
  }
}
