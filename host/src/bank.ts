/**
 * The question bank (S13).
 *
 * `card.save` (the learner, from the question card) and the tutor's
 * `save_to_bank` classroom tool append one card for a question, with its
 * ordered `card.saved` event, in one transaction. A question is saved once:
 * saving it again returns the existing card and changes nothing.
 *
 * A card stores only what was decided when saving (who, why, the tutor's
 * correction, the version). Everything it shows is read from records that are
 * themselves never edited: the question version, attempt 1 (the first answer),
 * the canvas history when asked (plus the submitted marks) and the
 * messages of the exchange that asked it.
 *
 * `card.practice` commits a learner message asking for a fresh example and
 * starts a tutor turn, remembering which card the turn is for. The tutor gets
 * the card in its learner context and opens a new question with `practiceOf`;
 * that question's attempts are its own, and the original stays as it was.
 */
import {
  practiceMessage,
  questionStatus,
  type Attempt,
  type BankCard,
  type BankEntry,
  type CardCorrection,
  type CardPractice,
  type CardRevisit,
  type LessonEvent,
  type PracticeCardCommand,
  type PracticeCardResult,
  type PracticeRequest,
  type QuestionBank,
  type SaveCardCommand,
  type SaveCardResult,
  type BankCommand,
} from "@learnt/protocol";
import type { Actor, CanvasStore } from "./canvas.ts";
import { utcnow, type Row } from "./db.ts";
import { InvalidPayload, objectIdCheck, parseLessonCommand } from "./protocol.ts";
import { toAttempt, toEvidence, toQuestion } from "./questions.ts";
import { CommandRejected, newId, payloadHash, toMessage, type Outcome, type Receipt, type Store } from "./store.ts";

const s = (v: unknown) => v as string;
const sn = (v: unknown) => (v ?? null) as string | null;

export function toCard(row: Row): BankCard {
  return {
    id: s(row.id),
    lessonId: s(row.lesson_id),
    questionId: s(row.question_id),
    questionVersion: Number(row.question_version),
    savedBy: s(row.saved_by) as BankCard["savedBy"],
    turnId: sn(row.turn_id),
    messageId: sn(row.message_id),
    reason: sn(row.reason),
    note: sn(row.note),
    sequence: Number(row.sequence),
    createdAt: s(row.created_at),
  };
}

export interface SaveInput {
  questionId: string;
  reason?: string | null;
  note?: string | null;
}

export class BankStore {
  constructor(
    readonly store: Store,
    readonly canvas: CanvasStore,
  ) {}

  private get db() {
    return this.store.db;
  }

  // ------------------------------------------------------------ commands

  apply(lessonId: string, cmd: BankCommand, actor: Actor): Outcome & { text?: string } {
    parseLessonCommand(cmd);
    return cmd.kind === "card.save" ? this.save(lessonId, cmd, actor) : this.practice(lessonId, cmd, actor);
  }

  private save(lessonId: string, cmd: SaveCardCommand, actor: Actor): Outcome {
    const digest = payloadHash(`lesson:${lessonId}`, { ...cmd, author: actor.author });
    return this.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      const saved = this.saveIn(lessonId, { questionId: cmd.questionId, reason: cmd.reason ?? null }, actor, cmd.commandId);
      const body: SaveCardResult = { card: saved.card, created: saved.created };
      const sequence = saved.event?.sequence ?? Number(this.store.lessonRow(lessonId).last_sequence);
      const receipt: Receipt = { commandId: cmd.commandId, lessonId, sequence, result: body as unknown as Record<string, unknown> };
      this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events: saved.event ? [saved.event] : [], fresh: true };
    });
  }

  /**
   * Save a question as a card inside the caller's write transaction. The
   * caller owns the receipt (`card.save` a command receipt, `save_to_bank` a
   * tool receipt). Returns the existing card, with no event, when the
   * question is already saved.
   */
  saveIn(lessonId: string, input: SaveInput, actor: Actor, commandId: string): { card: BankCard; created: boolean; event: LessonEvent | null } {
    const lesson = this.store.lessonRow(lessonId);
    const question = this.db.get("SELECT * FROM questions WHERE id = ? AND lesson_id = ? ORDER BY version DESC LIMIT 1", input.questionId, lessonId);
    if (!question) throw new CommandRejected("question_not_found", "Question not found in this lesson", 404);
    const prior = this.db.get("SELECT * FROM bank_cards WHERE question_id = ?", input.questionId);
    if (prior) return { card: toCard(prior), created: false, event: null };
    let turnId: string | null = null;
    let messageId: string | null = null;
    if (actor.author === "tutor") {
      const turn = this.db.get("SELECT learner_message_id FROM turns WHERE id = ? AND lesson_id = ?", actor.turnId, lessonId);
      if (!turn) throw new CommandRejected("not_found", "Turn not found in this lesson", 404);
      turnId = actor.turnId;
      messageId = s(turn.learner_message_id);
    }
    const now = utcnow();
    const row: Row = {
      id: newId("card"),
      lesson_id: lessonId,
      question_id: input.questionId,
      // The version the learner answered first (its first attempt's), else the latest one asked.
      question_version: Number(
        this.db.get("SELECT question_version FROM attempts WHERE question_id = ? ORDER BY number LIMIT 1", input.questionId)?.question_version
          ?? question.version,
      ),
      saved_by: actor.author,
      turn_id: turnId,
      message_id: messageId,
      reason: input.reason?.trim() || null,
      note: input.note?.trim() || null,
      command_id: commandId,
      sequence: Number(lesson.last_sequence) + 1,
      created_at: now,
    };
    const card = toCard(row);
    const event = this.store.appendEvent(lessonId, "card.saved", commandId, { card }, now);
    if (event.sequence !== card.sequence) throw new Error("card sequence out of order");
    const cols = Object.keys(row);
    this.db.run(`INSERT INTO bank_cards (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => row[c] ?? null));
    return { card, created: true, event };
  }

  /** Practice: a learner message asking for a fresh example, a new tutor turn, and the card that turn is for. */
  private practice(lessonId: string, cmd: PracticeCardCommand, actor: Actor): Outcome & { text?: string } {
    const digest = payloadHash(`lesson:${lessonId}`, { ...cmd, author: actor.author });
    return this.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      if (actor.author !== "learner") throw new CommandRejected("forbidden", "Only the learner chooses Practice.", 403);
      this.store.lessonRow(lessonId);
      const row = this.db.get("SELECT * FROM bank_cards WHERE id = ? AND lesson_id = ?", cmd.cardId, lessonId);
      if (!row) throw new CommandRejected("card_not_found", "No saved card with this ID in this lesson", 404);
      const card = toCard(row);
      const question = toQuestion(this.db.get("SELECT * FROM questions WHERE id = ? AND version = ?", card.questionId, card.questionVersion)!);
      const text = practiceMessage(question.skill);
      const started = this.store.startLearnerTurnIn(lessonId, cmd.commandId, text);
      this.db.run("INSERT INTO card_practice (turn_id, card_id, lesson_id, created_at) VALUES (?, ?, ?, ?)", started.turnId, card.id, lessonId, utcnow());
      const body: PracticeCardResult = { cardId: card.id, turnId: started.turnId, messageId: started.messageId };
      const receipt: Receipt = { commandId: cmd.commandId, lessonId, sequence: started.events.at(-1)!.sequence, result: body as unknown as Record<string, unknown> };
      this.store.saveReceipt(cmd.commandId, lessonId, cmd.kind, digest, receipt);
      return { receipt, events: started.events, fresh: true, text };
    });
  }

  // ------------------------------------------------------------ reads

  /** Every saved card in the library, newest first. */
  library(): QuestionBank {
    return this.db.read(() => ({ cards: this.db.all("SELECT * FROM bank_cards ORDER BY created_at DESC, sequence DESC").map((r) => this.entry(r)) }));
  }

  /** One lesson's saved cards, oldest first. */
  lesson(lessonId: string): QuestionBank {
    return this.db.read(() => {
      this.store.lessonRow(lessonId);
      return { cards: this.db.all("SELECT * FROM bank_cards WHERE lesson_id = ? ORDER BY sequence", lessonId).map((r) => this.entry(r)) };
    });
  }

  /** Revisit: the card with the canvas as it was when asked and the exchange's messages. */
  revisit(lessonId: string, cardId: string): CardRevisit {
    const { entry, sequence } = this.db.read(() => {
      this.store.lessonRow(lessonId);
      const row = this.db.get("SELECT * FROM bank_cards WHERE id = ? AND lesson_id = ?", cardId, lessonId);
      if (!row) throw new CommandRejected("card_not_found", "No saved card with this ID in this lesson", 404);
      const entry = this.entry(row);
      const asked = Number(this.db.get("SELECT sequence FROM questions WHERE id = ? AND version = ?", entry.card.questionId, entry.card.questionVersion)!.sequence);
      return { entry, sequence: asked };
    });
    const messages = this.db.read(() =>
      entry.exchange.turnId
        ? this.db.all("SELECT * FROM messages WHERE turn_id = ? ORDER BY position", entry.exchange.turnId).map(toMessage)
        : [],
    );
    const original = this.canvas.objectsAt(lessonId, sequence);
    const first = entry.firstAttempt;
    const selected = new Set(first?.selected.map((mark) => mark.objectId));
    const marks = first && selected.size
      ? this.canvas.objectsAt(lessonId, first.canvasSequence).filter((o) => selected.has(o.id))
      : [];
    return { ...entry, canvasSequence: sequence, objects: [...original.filter((o) => !selected.has(o.id)), ...marks], messages };
  }

  /** The card a Practice turn is for, as the tutor is told it. Null on any other turn. */
  practiceFor(turnId: string): PracticeRequest | null {
    return this.db.read(() => this.practiceForIn(turnId));
  }

  practiceForIn(turnId: string): PracticeRequest | null {
    // A retried Practice turn answers the same learner message, so it is for the same card.
    const link = this.db.get(
      `SELECT cp.card_id, t.learner_message_id FROM card_practice cp JOIN turns t ON t.id = cp.turn_id
       WHERE t.learner_message_id = (SELECT learner_message_id FROM turns WHERE id = ?)`,
      turnId,
    );
    if (!link) return null;
    const entry = this.entry(this.db.get("SELECT * FROM bank_cards WHERE id = ?", s(link.card_id))!);
    const q = entry.question;
    const first = entry.firstAttempt;
    const summary = [
      first ? `first answer ${first.result.status === "ungraded" ? "ungraded" : first.result.correct ? "correct" : "incorrect"}` : "not answered yet",
      entry.hints ? `${entry.hints} hint${entry.hints === 1 ? "" : "s"} used` : "",
      `status ${entry.status.status}`,
      entry.practice.length ? `${entry.practice.length} earlier practice question${entry.practice.length === 1 ? "" : "s"}` : "",
    ].filter(Boolean).join("; ");
    const opened = this.db.get(
      `SELECT q.id FROM questions q JOIN turns t ON t.id = q.turn_id
       WHERE q.practice_of = ? AND t.learner_message_id = ? LIMIT 1`, entry.card.id, s(link.learner_message_id),
    );
    return { ...(opened && { openedQuestionId: s(opened.id) }), cardId: entry.card.id, questionId: q.id, kind: q.kind, prompt: q.prompt, skill: q.skill, topic: q.topic, summary };
  }

  /** A card's entry, read inside the caller's transaction. */
  private entry(row: Row): BankEntry {
    const card = toCard(row);
    const question = toQuestion(this.db.get("SELECT * FROM questions WHERE id = ? AND version = ?", card.questionId, card.questionVersion)!);
    const attempts = this.db.all("SELECT * FROM attempts WHERE question_id = ? AND question_version = ? ORDER BY number", card.questionId, card.questionVersion).map(toAttempt);
    const evidence = this.db.all("SELECT * FROM question_evidence WHERE question_id = ? AND question_version = ? ORDER BY sequence", card.questionId, card.questionVersion).map(toEvidence);
    const firstAttempt = attempts[0] ?? null;
    const lessonTitle = s(this.db.get("SELECT title FROM lessons WHERE id = ?", card.lessonId)!.title);
    const goalTitles = this.db.all(
      `SELECT DISTINCT json_extract(goal.target_json, '$.title') AS title
       FROM study_goals goal
       WHERE goal.deleted_at IS NULL AND (
         goal.lesson_id = ? OR goal.lesson_id IN (
           SELECT goal_id FROM study_sessions WHERE lesson_id = ?
           UNION ALL
           SELECT goal_id FROM study_reviews WHERE lesson_id = ?
           UNION ALL
           SELECT link.goal_id FROM study_objective_links link
           JOIN study_goals owner ON owner.lesson_id = link.owner_id AND owner.deleted_at IS NULL
           WHERE link.lesson_id = ?
         )
       )
       ORDER BY title`,
      card.lessonId, card.lessonId, card.lessonId, card.lessonId,
    ).map((goal) => s(goal.title));
    const asking = question.turnId ? this.db.get("SELECT id FROM messages WHERE turn_id = ? AND author = 'tutor' ORDER BY position LIMIT 1", question.turnId) : undefined;
    const practice: CardPractice[] = this.db
      .all(
        `SELECT q.* FROM questions q WHERE q.practice_of = ? AND q.version = (SELECT MAX(version) FROM questions WHERE id = q.id)
         ORDER BY q.sequence, q.id`,
        card.id,
      )
      .map((r) => {
        const pq = toQuestion(r);
        const pa = this.db.all("SELECT * FROM attempts WHERE question_id = ? ORDER BY number", pq.id).map(toAttempt);
        const pe = this.db.all("SELECT * FROM question_evidence WHERE question_id = ? ORDER BY sequence", pq.id).map(toEvidence);
        return { question: pq, attempts: pa, status: questionStatus(pa, pe, pq.version) };
      });
    return {
      card,
      lessonTitle,
      goalTitles,
      question,
      firstAttempt,
      attempts: attempts.length,
      hints: evidence.filter((e) => e.kind === "hint").length,
      status: questionStatus(attempts, evidence),
      correction: this.correction(card, firstAttempt),
      exchange: { turnId: question.turnId, messageId: asking ? s(asking.id) : null },
      practice,
    };
  }

  /**
   * What corrected the first answer: the tutor's note when it saved the card,
   * else a later save tool call explicitly naming this card.
   */
  private correction(card: BankCard, first: Attempt | null): CardCorrection | null {
    if (card.note) {
      const reply = card.turnId ? this.db.get("SELECT id FROM messages WHERE turn_id = ? AND author = 'tutor'", card.turnId) : undefined;
      return { text: card.note, messageId: reply ? s(reply.id) : null, turnId: card.turnId, createdAt: card.createdAt };
    }
    if (!first) return null;
    // A tutor can supply a correction after the learner has already saved the card.
    const reply = this.db.get(
      `SELECT json_extract(r.receipt_json, '$.result.value.note') AS note,
              m.id, m.turn_id, m.created_at
       FROM command_receipts r JOIN messages m ON m.turn_id = json_extract(r.receipt_json, '$.turnId') AND m.author = 'tutor'
       WHERE r.lesson_id = ? AND r.kind = 'tool.save_to_bank'
         AND json_extract(r.receipt_json, '$.result.value.card.id') = ?
         AND json_extract(r.receipt_json, '$.result.value.note') IS NOT NULL
       ORDER BY m.position LIMIT 1`,
      card.lessonId, card.id,
    );
    return reply ? { text: s(reply.note), messageId: s(reply.id), turnId: s(reply.turn_id), createdAt: s(reply.created_at) } : null;
  }
}

/**
 * Bank reads. Returns null when the route isn't a bank route.
 *   GET /bank                               → every saved card (S13)
 *   GET /lessons/{id}/cards                 → this lesson's cards
 *   GET /lessons/{id}/cards/{cardId}        → Revisit: the card with its frozen canvas
 */
export function bankRoute(bank: BankStore, method: string, route: string): { status: number; body: unknown } | null {
  const notAllowed = { status: 405, body: { error: { code: "bad_request", message: "Method not allowed" } } };
  if (route === "/bank") return method === "GET" || method === "HEAD" ? { status: 200, body: bank.library() } : notAllowed;
  const m = /^\/lessons\/([^/]+)\/cards(?:\/([^/]+))?$/.exec(route);
  if (!m) return null;
  if (method !== "GET" && method !== "HEAD") return notAllowed;
  const lessonId = decodeURIComponent(m[1]!);
  if (m[2] === undefined) return { status: 200, body: bank.lesson(lessonId) };
  const cardId = decodeURIComponent(m[2]);
  const err = objectIdCheck(cardId, "cardId");
  if (err) throw new InvalidPayload(err);
  return { status: 200, body: bank.revisit(lessonId, cardId) };
}
