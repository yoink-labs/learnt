/**
 * Observations (S12): evidence-linked interpretations, learner corrections and
 * the per-turn retrieval that hands them to the tutor.
 *
 * `observation.record` is a tutor action from a turn. The host checks every
 * cited attempt, evidence record and message belongs to this lesson, takes the
 * author, turn and learner message from the turn, and appends the row with its
 * ordered `observation.recorded` event in one transaction.
 *
 * `observation.correct` (the learner from the evidence view, or a turn that
 * heard the correction in chat) appends a correction that supersedes the
 * current interpretation. Nothing is edited or deleted: the original
 * observation and everything it cites stay readable through `history`.
 *
 * `context` selects what the tutor sees with the next turn: this lesson's
 * current interpretations, a bounded number from other lessons on the same
 * topic, the latest corrections and every skill's status ("unknown" until
 * tested). Other topics never leak in.
 */
import {
  activeQuestion,
  questionSentences,
  CONTEXT_LIMITS,
  type ContextCorrection,
  type ContextObservation,
  type CorrectObservationCommand,
  type EvidenceRef,
  type LessonObservations,
  type Observation,
  type ObservationCommand,
  type ObservationResult,
  type LessonEvent,
  type ObservationView,
  type RecordObservationCommand,
  type CorrectObservationCommand as CorrectCmd,
  type ResolvedEvidence,
  type SupportingExchange,
  type TutorLearnerContext,
  type TopicLearning,
  type TopicPace,
} from "@learnt/protocol";
import type { Actor } from "./canvas.ts";
import { utcnow, type Row } from "./db.ts";
import { CURRENT_OBSERVATION } from "./observationState.ts";
import { InvalidPayload, parseLessonCommand } from "./protocol.ts";
import { toAttempt, toEvidence, toQuestion, type QuestionStore } from "./questions.ts";
import { CommandRejected, newId, payloadHash, toMessage, type Outcome, type Receipt, type Store } from "./store.ts";

const s = (v: unknown) => v as string;
const sn = (v: unknown) => (v ?? null) as string | null;

export function toObservation(row: Row): Observation {
  return {
    id: s(row.id),
    lessonId: s(row.lesson_id),
    kind: s(row.kind) as Observation["kind"],
    topic: s(row.topic),
    skill: { id: s(row.skill_id), label: s(row.skill_label) },
    questionId: sn(row.question_id),
    interpretation: s(row.effective_interpretation ?? row.interpretation),
    ...(row.pace ? { pace: s(row.pace) as TopicPace } : {}),
    status: s(row.status) as Observation["status"],
    unresolvedStep: sn(row.unresolved_step),
    evidence: JSON.parse(s(row.evidence_json)) as EvidenceRef[],
    said: sn(row.said),
    author: s(row.author) as Observation["author"],
    turnId: sn(row.turn_id),
    messageId: sn(row.message_id),
    supersedes: sn(row.supersedes_id),
    sequence: Number(row.sequence),
    createdAt: s(row.created_at),
  };
}

const excerpt = (text: string, max = 140) => {
  const t = text.trim().replace(/\s+/g, " ");
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

// Keep local file locations in the original evidence view, outside model notes.
function modelText(text: string): string {
  return text.replace(/(?:file:\/\/[^\s“”"']+|(?:\/(?:Users|home|Volumes|private|var|tmp|opt|etc|mnt)\/|[A-Za-z]:\\|~\/)[^\s“”"']+)/g, "[local path]");
}

const modelSkill = (skill: Observation["skill"]) => ({ ...skill, label: modelText(skill.label) });

const EDITED = `EXISTS (SELECT 1 FROM learning_observation_edits WHERE observation_id = o.id AND interpretation IS NOT NULL)`;
const EFFECTIVE_TEXT = `COALESCE((SELECT interpretation FROM learning_observation_edits WHERE observation_id = o.id), o.interpretation)`;
const topicWords = (text: string) => text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const genericTopics = new Set(["general", "practice", "learning", "other", "unknown", "math", "science"]);

function asksAboutTopic(question: string, topic: string): boolean {
  const phrase = topicWords(topic);
  const normalized = phrase.join(" ");
  if (normalized.length < 3 || genericTopics.has(normalized)) return false;
  // The question takes precedence over topic names in separate introductory sentences.
  return questionSentences(question).some((part) => {
    const words = topicWords(part);
    return words.some((_, start) => phrase.every((word, index) => {
      const asked = words[start + index];
      return asked === word || (asked !== undefined && word.length >= 5 && index === phrase.length - 1 &&
        (asked === `${word}s` || word === `${asked}s`));
    }));
  });
}

/** What the tutor sends to record an observation (record_observation). */
export type ObservationInput = Omit<RecordObservationCommand, "commandId" | "kind">;
/** What a correction carries (correct_observation). */
export type CorrectionInput = Omit<CorrectCmd, "commandId" | "kind">;

export class ObservationStore {
  constructor(
    readonly store: Store,
    readonly questions: QuestionStore,
  ) {}

  private get db() {
    return this.store.db;
  }

  // ------------------------------------------------------------ commands

  /**
   * HTTP: the learner corrects an interpretation (observation.correct), or a
   * caller records one (observation.record, tutor only). One transaction with
   * its receipt; a retried command ID returns the original outcome.
   */
  apply(lessonId: string, cmd: ObservationCommand, actor: Actor): Outcome {
    parseLessonCommand(cmd);
    const turnId = actor.author === "tutor" ? actor.turnId : null;
    const digest = payloadHash(`lesson:${lessonId}`, { ...cmd, author: actor.author, turnId });
    return this.db.write(() => {
      const existing = this.store.existingReceipt(cmd.commandId, digest);
      if (existing) return { receipt: existing, events: [], fresh: false };
      const { commandId, kind, ...input } = cmd;
      const { observation, event } =
        kind === "observation.record"
          ? this.recordIn(lessonId, input as ObservationInput, actor, commandId)
          : this.correctIn(lessonId, input as CorrectionInput, actor, commandId);
      const body: ObservationResult = { observation };
      const receipt: Receipt = { commandId, lessonId, sequence: event.sequence, result: body as unknown as Record<string, unknown> };
      this.store.saveReceipt(commandId, lessonId, kind, digest, receipt);
      return { receipt, events: [event], fresh: true };
    });
  }

  /** The learner message a tutor turn answered (the exchange an observation came from). */
  private turnMessage(lessonId: string, actor: Actor): string | null {
    if (actor.author !== "tutor") return null;
    const turn = this.db.get("SELECT learner_message_id FROM turns WHERE id = ? AND lesson_id = ?", actor.turnId, lessonId);
    if (!turn) throw new CommandRejected("not_found", "Turn not found in this lesson", 404);
    return s(turn.learner_message_id);
  }

  /** Record an observation inside the caller's write transaction (the classroom tool runs in one). Tutor only. */
  recordIn(lessonId: string, input: ObservationInput, actor: Actor, commandId: string): { observation: Observation; event: LessonEvent } {
    const lesson = this.store.lessonRow(lessonId);
    if (actor.author !== "tutor") throw new CommandRejected("forbidden", "Only the tutor records an observation. Correct one instead.", 403);
    const messageId = this.turnMessage(lessonId, actor);
    if (input.questionId) {
      const question = this.db.get("SELECT topic FROM questions WHERE id = ? AND lesson_id = ? ORDER BY version DESC LIMIT 1", input.questionId, lessonId);
      if (!question) throw new CommandRejected("question_not_found", "questionId: question not found in this lesson", 404);
      if (question.topic && question.topic !== input.topic) throw new InvalidPayload("questionId: question belongs to a different topic");
    }
    const seen = new Set<string>();
    for (const ref of input.evidence) {
      const key = `${ref.kind}:${ref.id}`;
      if (seen.has(key)) throw new InvalidPayload(`evidence: ${key} is cited twice`);
      seen.add(key);
      const table = ref.kind === "attempt" ? "attempts" : ref.kind === "evidence" ? "question_evidence" : "messages";
      const cited = ref.kind === "message"
        ? this.db.get("SELECT id FROM messages WHERE id = ? AND lesson_id = ?", ref.id, lessonId)
        : this.db.get(`SELECT q.topic FROM ${table} e JOIN questions q ON q.id = e.question_id AND q.version = e.question_version
                        WHERE e.id = ? AND e.lesson_id = ?`, ref.id, lessonId);
      if (!cited) throw new CommandRejected("evidence_not_found", `evidence: ${ref.kind} ${ref.id} is not in this lesson`, 404);
      if (cited.topic && cited.topic !== input.topic) throw new InvalidPayload("evidence: cited work belongs to a different topic");
    }
    const generation = this.generation(input.topic);
    const blocked = this.db.all(
      `SELECT o.evidence_json FROM observations o LEFT JOIN learning_observation_edits e ON e.observation_id = o.id
        WHERE o.lesson_id = ? AND o.topic = ? AND o.skill_id = ?
        AND (o.generation < ? OR e.dismissed = 1 OR e.pace_dismissed = 1 OR e.interpretation IS NOT NULL)`,
      lessonId, input.topic, input.skill.id, generation,
    );
    const oldRefs = new Set(blocked.flatMap((row) =>
      (JSON.parse(s(row.evidence_json)) as EvidenceRef[]).map((ref) => `${ref.kind}:${ref.id}`)));
    if ([...seen].every((ref) => oldRefs.has(ref))) {
      throw new CommandRejected("fresh_evidence_required", "Use new evidence after the learner changes or resets this interpretation.", 409);
    }
    return this.insert(lessonId, lesson, commandId, {
      kind: "observation",
      generation,
      pace: input.pace ?? null,
      topic: input.topic,
      skill_id: input.skill.id,
      skill_label: input.skill.label.trim(),
      question_id: input.questionId ?? null,
      interpretation: input.interpretation.trim(),
      status: input.status,
      unresolved_step: input.unresolvedStep?.trim() || null,
      evidence_json: JSON.stringify(input.evidence),
      said: null,
      author: "tutor",
      turn_id: actor.author === "tutor" ? actor.turnId : null,
      message_id: messageId,
      supersedes_id: null,
    });
  }

  /** Correct an interpretation inside the caller's write transaction. The learner, or a turn that heard it in chat. */
  correctIn(lessonId: string, input: CorrectionInput, actor: Actor, commandId: string): { observation: Observation; event: LessonEvent } {
    const lesson = this.store.lessonRow(lessonId);
    const messageId = this.turnMessage(lessonId, actor);
    const row = this.db.get("SELECT * FROM observations WHERE id = ?", input.observationId);
    if (!row || !this.visible(lessonId, row) || row.generation !== this.generation(s(row.topic))
      || this.db.get("SELECT 1 FROM learning_observation_edits WHERE observation_id = ? AND dismissed = 1", input.observationId)) {
      throw new CommandRejected("observation_not_found", "That observation isn't one this lesson uses.", 404);
    }
    if (!this.db.get(`SELECT 1 FROM observations o WHERE o.id = ? AND ${CURRENT_OBSERVATION}`, input.observationId)) {
      throw new CommandRejected("observation_superseded", "That interpretation was already corrected. Correct the current one.", 409, {
        current: toObservation(this.head(input.observationId)),
      });
    }
    if (messageId) {
      const message = this.db.get("SELECT text FROM messages WHERE id = ?", messageId);
      if (!s(message?.text).includes(input.said.trim())) throw new InvalidPayload("said: quote the learner’s correction from this turn");
    }
    const target = toObservation(row);
    const evidence: EvidenceRef[] = [...target.evidence];
    if (messageId && !evidence.some((e) => e.kind === "message" && e.id === messageId)) evidence.push({ kind: "message", id: messageId });
    return this.insert(lessonId, lesson, commandId, {
      kind: "correction",
      generation: this.generation(target.topic),
      topic: target.topic,
      skill_id: target.skill.id,
      skill_label: target.skill.label,
      question_id: target.questionId,
      interpretation: (input.interpretation ?? input.said).trim(),
      status: input.status ?? target.status,
      unresolved_step: input.unresolvedStep?.trim() || null,
      evidence_json: JSON.stringify(evidence),
      said: input.said.trim(),
      author: actor.author,
      turn_id: actor.author === "tutor" ? actor.turnId : null,
      message_id: messageId,
      supersedes_id: s(this.head(target.id).id),
    });
  }

  private insert(lessonId: string, lesson: Row, commandId: string, fields: Row): { observation: Observation; event: LessonEvent } {
    const now = utcnow();
    const row: Row = { id: newId("obs"), lesson_id: lessonId, ...fields, command_id: commandId, sequence: Number(lesson.last_sequence) + 1, created_at: now };
    const observation = toObservation(row);
    const event = this.store.appendEvent(lessonId, "observation.recorded", commandId, { observation }, now);
    if (event.sequence !== observation.sequence) throw new Error("observation sequence out of order");
    const cols = Object.keys(row);
    this.db.run(`INSERT INTO observations (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => row[c] ?? null));
    return { observation, event };
  }

  // ------------------------------------------------------------ retrieval

  /** The topics a lesson works on: its observations' and its questions'. */
  topics(lessonId: string): string[] {
    return this.db
      .all(
        `SELECT topic FROM observations WHERE lesson_id = ?
         UNION SELECT topic FROM questions WHERE lesson_id = ? AND topic IS NOT NULL
         ORDER BY topic`,
        lessonId,
        lessonId,
      )
      .map((r) => s(r.topic));
  }

  /** Whether an observation is in this lesson's retrieval scope: its own, or another lesson's on one of its topics. */
  private visible(lessonId: string, row: Row): boolean {
    return row.lesson_id === lessonId || this.topics(lessonId).includes(s(row.topic));
  }

  /** The current interpretation at the end of the chain starting at `id`. */
  private head(id: string): Row {
    let row = this.db.get("SELECT * FROM observations WHERE id = ?", id)!;
    for (;;) {
      const next = this.db.get("SELECT * FROM observations WHERE supersedes_id = ?", s(row.id));
      if (!next) return row;
      row = next;
    }
  }

  /** Earlier interpretations the head replaced, oldest first. */
  private chain(head: Row): Row[] {
    const older: Row[] = [];
    let cur = head;
    while (cur.supersedes_id) {
      cur = this.db.get("SELECT * FROM observations WHERE id = ?", cur.supersedes_id)!;
      older.unshift(cur);
    }
    return older;
  }

  /** Latest current interpretation per (lesson, skill), newest first. */
  private latestPerSkill(rows: Row[]): Row[] {
    const seen = new Set<string>();
    return rows.filter((r) => {
      const key = `${s(r.lesson_id)}\u0000${s(r.topic)}\u0000${s(r.skill_id)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /**
   * The heads the tutor uses: this lesson's (latest per skill) and, bounded,
   * other lessons' on the same topics. `all` lifts the local bound (the evidence view).
   */
  private retrieve(lessonId: string, topics: string[], all = false): { local: Row[]; cross: Row[] } {
    const local = this.latestPerSkill(
      this.db.all(`SELECT o.*, ${EFFECTIVE_TEXT} AS effective_interpretation, ${EDITED} AS edited FROM observations o WHERE o.lesson_id = ? AND ${CURRENT_OBSERVATION} ORDER BY o.sequence DESC`, lessonId),
    );
    let cross: Row[] = [];
    if (topics.length) {
      cross = this.latestPerSkill(
        this.db.all(
          `SELECT o.*, ${EFFECTIVE_TEXT} AS effective_interpretation, ${EDITED} AS edited FROM observations o
            WHERE o.lesson_id <> ? AND o.topic IN (${topics.map(() => "?").join(", ")}) AND ${CURRENT_OBSERVATION}
            ORDER BY o.created_at DESC, o.sequence DESC`,
          lessonId,
          ...topics,
        ),
      )
        // A skill this lesson already has its own reading of doesn't need an older lesson's.
        .filter((r) => !local.some((l) => l.topic === r.topic && l.skill_id === r.skill_id))
        .slice(0, CONTEXT_LIMITS.crossLesson);
    }
    return { local: all ? local : local.slice(0, CONTEXT_LIMITS.local), cross };
  }

  generation(topic: string): number {
    return Number(this.db.get("SELECT generation FROM learning_topics WHERE topic = ?", topic)?.generation ?? 0);
  }

  topicPace(topic: string) {
    const manual = this.db.get("SELECT pace FROM learning_topics WHERE topic = ?", topic)?.pace as TopicPace | null | undefined;
    const evidence = this.db.get(
      `SELECT o.*, ${EFFECTIVE_TEXT} AS effective_interpretation, ${EDITED} AS edited FROM observations o
        WHERE o.topic = ? AND o.pace IS NOT NULL AND ${CURRENT_OBSERVATION}
        AND NOT EXISTS (SELECT 1 FROM learning_observation_edits WHERE observation_id = o.id AND pace_dismissed = 1)
        ORDER BY o.created_at DESC, o.rowid DESC LIMIT 1`, topic,
    );
    return { manual, evidence, pace: manual ?? (evidence?.pace as TopicPace | undefined) ?? null };
  }

  private libraryRows(topic: string): Row[] {
    return this.latestPerSkill(this.db.all(
      `SELECT o.*, ${EFFECTIVE_TEXT} AS effective_interpretation, ${EDITED} AS edited
        FROM observations o WHERE o.topic = ? AND ${CURRENT_OBSERVATION} ORDER BY o.created_at DESC, o.rowid DESC`, topic,
    ));
  }

  settingsObservation(id: string): Row | undefined {
    const row = this.db.get("SELECT topic FROM observations WHERE id = ?", id);
    return row && this.libraryRows(s(row.topic)).find((item) => item.id === id);
  }

  learningTopics(): TopicLearning[] {
    return this.db.all(
      "SELECT topic FROM observations UNION SELECT topic FROM questions WHERE topic IS NOT NULL UNION SELECT topic FROM learning_topics ORDER BY topic",
    ).map(({ topic: value }) => {
      const topic = s(value);
      const { manual, evidence, pace } = this.topicPace(topic);
      return {
        topic, pace, setBy: manual ? "learner" : evidence ? "tutor" : "default",
        paceEvidence: evidence ? this.view(s(evidence.lesson_id), evidence, true) : null,
        observations: this.libraryRows(topic).map((row) => this.view(s(row.lesson_id), row, true)),
      };
    });
  }

  private lessonTitle(lessonId: string): string {
    return s(this.db.get("SELECT title FROM lessons WHERE id = ?", lessonId)?.title ?? "");
  }

  /** One cited item, resolved to a plain sentence (and the record, for links). */
  private resolve(ref: EvidenceRef): ResolvedEvidence | null {
    if (ref.kind === "attempt") {
      const row = this.db.get("SELECT * FROM attempts WHERE id = ?", ref.id);
      if (!row) return null;
      const a = toAttempt(row);
      const q = toQuestion(this.db.get("SELECT * FROM questions WHERE id = ? AND version = ?", a.questionId, a.questionVersion)!);
      const help = a.assistance.flatMap((x) => (x.kind === "hint" ? [`hint ${x.level}`] : x.kind === "reveal" ? ["seeing the answer"] : x.kind === "coaching" ? ["Watch along coaching"] : []));
      const how = help.length ? `after ${help.join(" and ")}` : a.number === 1 ? "on your own" : "no hints";
      const what = "attachments" in a.result ? " · photo submission" :
        "labels" in a.result ? ` “${a.result.labels.join(", ")}”` :
        a.answer !== null ? ` “${excerpt(a.answer, 100)}”` : ` · ${a.selected.length} mark${a.selected.length === 1 ? "" : "s"}`;
      const result = a.result.status === "ungraded" ? "ungraded" :
        a.result.status === "correct" ? "correct" : a.result.status === "partial" ? "partly right" : "not yet right";
      return {
        ref,
        lessonId: a.lessonId,
        attempt: a,
        summary: `${a.revisionOf ? `Attempt ${a.number}` : "First answer"} on “${q.skill.label}”${what}: ${result}, ${how}`,
      };
    }
    if (ref.kind === "evidence") {
      const row = this.db.get("SELECT * FROM question_evidence WHERE id = ?", ref.id);
      if (!row) return null;
      const e = toEvidence(row);
      const q = toQuestion(this.db.get("SELECT * FROM questions WHERE id = ? AND version = ?", e.questionId, e.questionVersion)!);
      const where = `“${q.skill.label}”`;
      const chat = e.author === "tutor" ? " (asked in chat)" : "";
      const summary =
        e.kind === "hint"
          ? `Hint ${e.level} on ${where}${chat}: ${excerpt(e.text, 100)}`
          : e.kind === "reveal"
            ? `Saw the answer to ${where}${chat}`
            : e.kind === "skip"
              ? `Skipped ${where}${chat}`
              : e.kind === "clarification"
                ? `Asked about ${where}: “${excerpt(e.text, 100)}”`
                : e.kind === "thought"
                  ? `Shared working on ${where}: “${excerpt(e.text, 100)}”`
                  : `Corrected an attempt on ${where}: “${excerpt(e.text, 100)}”`;
      return { ref, lessonId: e.lessonId, evidence: e, summary };
    }
    const row = this.db.get("SELECT * FROM messages WHERE id = ?", ref.id);
    if (!row) return null;
    const m = toMessage(row);
    return { ref, lessonId: m.lessonId, message: m, summary: `${m.author === "learner" ? "You said" : "Tutor said"}: “${excerpt(m.text)}”` };
  }

  private exchange(turnId: string): SupportingExchange | null {
    const turn = this.db.get("SELECT learner_message_id FROM turns WHERE id = ?", turnId);
    if (!turn) return null;
    const learner = this.db.get("SELECT * FROM messages WHERE id = ?", s(turn.learner_message_id));
    const tutor = this.db.get("SELECT * FROM messages WHERE turn_id = ? AND author = 'tutor' ORDER BY position DESC LIMIT 1", turnId);
    return { turnId, learner: learner ? toMessage(learner) : null, tutor: tutor ? toMessage(tutor) : null };
  }

  private view(lessonId: string, head: Row, local: boolean): ObservationView {
    const current = toObservation(head);
    const history = this.chain(head).map(toObservation);
    const all = [...history, current];
    const refs = new Map<string, EvidenceRef>();
    for (const o of all) for (const r of o.evidence) refs.set(`${r.kind}:${r.id}`, r);
    const evidence = [...refs.values()].flatMap((r) => this.resolve(r) ?? []);
    const turnIds = new Set<string>();
    for (const o of all) if (o.turnId) turnIds.add(o.turnId);
    for (const e of evidence) {
      if (e.message) turnIds.add(e.message.turnId);
      if (e.evidence?.turnId) turnIds.add(e.evidence.turnId);
    }
    const exchanges = [...turnIds].flatMap((t) => this.exchange(t) ?? []).sort((a, b) => (a.learner?.createdAt ?? "").localeCompare(b.learner?.createdAt ?? ""));
    const exercises = this.db
      .all(
        `SELECT id, turn_id, prompt FROM questions q
          WHERE lesson_id = ? AND version = 1 AND target_observation_id IN (${all.map(() => "?").join(", ")}) ORDER BY sequence`,
        lessonId,
        ...all.map((o) => o.id),
      )
      .map((r) => ({ questionId: s(r.id), turnId: sn(r.turn_id), prompt: s(r.prompt) }));
    return { current, history, local, lessonTitle: this.lessonTitle(current.lessonId), evidence, exchanges, exercises,
      ...(head.edited ? { settingsEdited: true } : {}) };
  }

  /** GET /lessons/{id}/observations: every current interpretation in this lesson and those retrieved from other lessons on its topics. */
  list(lessonId: string): LessonObservations {
    return this.db.read(() => {
      this.store.lessonRow(lessonId);
      const topics = this.topics(lessonId);
      const { local, cross } = this.retrieve(lessonId, topics, true);
      // A recommendation in the transcript keeps its evidence link after
      // newer readings push the target out of the next turn's context.
      const known = new Set([...local, ...cross].map(row => row.id));
      const targets = this.db.all("SELECT DISTINCT target_observation_id FROM questions WHERE lesson_id = ? AND target_observation_id IS NOT NULL", lessonId);
      for (const target of targets) {
        const head = this.head(s(target.target_observation_id));
        if (known.has(head.id)) continue;
        known.add(head.id);
        (head.lesson_id === lessonId ? local : cross).push(head);
      }
      return {
        lessonId,
        topics,
        observations: [...local.map((r) => this.view(lessonId, r, true)), ...cross.map((r) => this.view(lessonId, r, false))],
      };
    });
  }

  private contextStudyTime(lessonId: string) {
    const row = this.db.get("SELECT active_ms FROM study_time WHERE lesson_id = ? AND (active_ms >= 60000 OR correction_revision > 0)", lessonId);
    return row ? { studyMinutes: Math.floor(Number(row.active_ms) / 60000) } : {};
  }

  /** Match a saved topic as a whole phrase, including its regular singular/plural. */
  private openingTopic(lessonId: string, question: string): string | undefined {
    const topics = this.db.all(
      `SELECT DISTINCT o.topic FROM observations o
        WHERE o.lesson_id <> ? AND o.status <> 'unknown' AND ${CURRENT_OBSERVATION}
        ORDER BY length(o.topic) DESC, o.topic`,
      lessonId,
    );
    return topics.map((row) => s(row.topic)).find((topic) => asksAboutTopic(question, topic));
  }

  /** Earlier graded work may exist even if the tutor hasn't interpreted it yet. */
  private openingAttempt(lessonId: string, question: string) {
    const row = this.db.all(
      `WITH latest AS (
         SELECT a.id, a.lesson_id, q.topic, m.id AS message_id, a.submitted_at,
                ROW_NUMBER() OVER (PARTITION BY q.topic ORDER BY a.submitted_at DESC, a.id) AS rank
           FROM attempts a JOIN questions q ON q.id = a.question_id AND q.version = a.question_version
           JOIN turns t ON t.id = q.turn_id
           JOIN messages m ON m.id = t.learner_message_id AND m.lesson_id = a.lesson_id
          WHERE a.lesson_id <> ? AND q.topic IS NOT NULL
            AND COALESCE((SELECT generation FROM learning_topics WHERE topic = q.topic), 0) = 0
            AND NOT EXISTS (SELECT 1 FROM observations o WHERE o.topic = q.topic)
            AND json_extract(a.result_json, '$.status') IS NOT 'ungraded'
       )
       SELECT id, lesson_id, topic, message_id FROM latest
        WHERE rank = 1 ORDER BY length(topic) DESC, submitted_at DESC, id`,
      lessonId,
    ).find((attempt) => asksAboutTopic(question, s(attempt.topic)));
    if (!row) return;
    const evidence = this.resolve({ kind: "attempt", id: s(row.id) });
    if (evidence) return { row, summary: modelText(evidence.summary) };
  }

  /** What the tutor gets with the next turn (bounded by CONTEXT_LIMITS). */
  context(lessonId: string, openingQuestion?: string): TutorLearnerContext {
    return this.db.read(() => this.contextIn(lessonId, openingQuestion));
  }

  /** `context` inside the caller's transaction (the read_learner_context tool). */
  contextIn(lessonId: string, openingQuestion?: string): TutorLearnerContext {
    this.store.lessonRow(lessonId);
    const { questions } = this.questions.listIn(lessonId);
    const skills = this.questions.skillsIn(lessonId).skills;
    {
      const topics = this.topics(lessonId);
      const observedTopic = openingQuestion ? this.openingTopic(lessonId, openingQuestion) : undefined;
      const priorAttempt = openingQuestion && !observedTopic ? this.openingAttempt(lessonId, openingQuestion) : undefined;
      const openingTopic = observedTopic ?? (priorAttempt && s(priorAttempt.row.topic));
      if (openingTopic && !topics.includes(openingTopic)) topics.push(openingTopic);
      const { local, cross } = this.retrieve(lessonId, topics);
      const related = observedTopic && cross.find((row) => row.topic === observedTopic && row.status !== "unknown");
      // A correction can be filed in a different lesson. Link to the original work.
      const source = related ? this.chain(related)[0] ?? related : priorAttempt?.row;
      const sourceMessage = source?.message_id && this.db.get(
        "SELECT id FROM messages WHERE id = ? AND lesson_id = ? AND lesson_id <> ?",
        source.message_id, s(source.lesson_id), lessonId,
      );
      const toContext = (row: Row, isLocal: boolean): ContextObservation => {
        const o = toObservation(row);
        const replaced = o.supersedes ? toObservation(this.db.get("SELECT * FROM observations WHERE id = ?", o.supersedes)!) : null;
        return {
          id: o.id,
          lessonId: o.lessonId,
          local: isLocal,
          lessonTitle: modelText(this.lessonTitle(o.lessonId)),
          topic: o.topic,
          skill: modelSkill(o.skill),
          status: o.status,
          interpretation: modelText(o.interpretation),
          ...(row.edited ? { settingsEdited: true } : {}),
          unresolvedStep: o.unresolvedStep && modelText(o.unresolvedStep),
          evidence: o.evidence.slice(0, 6).flatMap((r) => this.resolve(r)?.summary ?? []).map(modelText),
          refs: o.evidence.slice(0, 24),
          corrected: o.kind === "correction" && replaced ? { said: modelText(row.edited ? o.interpretation : o.said ?? ""), replaced: modelText(replaced.interpretation) } : null,
          createdAt: o.createdAt,
        };
      };
      const placeholders = topics.map(() => "?").join(", ");
      const correctionRows = this.db.all(
        `SELECT o.*, ${EFFECTIVE_TEXT} AS effective_interpretation, ${EDITED} AS edited FROM observations o
          WHERE o.kind = 'correction' AND ${CURRENT_OBSERVATION} AND (o.lesson_id = ?${topics.length ? ` OR o.topic IN (${placeholders})` : ""})
          ORDER BY o.created_at DESC, o.sequence DESC LIMIT ?`,
        lessonId,
        ...topics,
        CONTEXT_LIMITS.corrections,
      );
      const corrections: ContextCorrection[] = correctionRows.map((row) => {
        const c = toObservation(row);
        const replaced = toObservation(this.db.get("SELECT * FROM observations WHERE id = ?", c.supersedes)!);
        return { id: c.id, lessonId: c.lessonId, skill: modelSkill(c.skill), said: modelText(row.edited ? c.interpretation : c.said ?? ""), replaced: modelText(replaced.interpretation), interpretation: modelText(c.interpretation), status: c.status, createdAt: c.createdAt };
      });
      const active = activeQuestion(questions);
      const skillList = skills.map((k) => ({ skill: modelSkill(k.skill), status: k.status }));
      for (const row of local) {
        if (!skillList.some((k) => k.skill.id === row.skill_id)) skillList.push({ skill: { id: s(row.skill_id), label: modelText(s(row.skill_label)) }, status: s(row.status) as Observation["status"] });
      }
      return {
        lessonId,
        topics,
        activeQuestion: active
          ? {
              id: active.question.id,
              kind: active.question.kind,
              prompt: modelText(active.question.prompt),
              skill: modelSkill(active.question.skill),
              status: active.status.status,
              attempts: active.attempts.length,
              hintsSeen: active.evidence.filter((e) => e.kind === "hint").length,
              target: active.question.target && this.db.get(`SELECT 1 FROM observations o WHERE o.id = ? AND ${CURRENT_OBSERVATION}`, active.question.target.observationId) ? { observationId: active.question.target.observationId, step: modelText(active.question.target.step) } : null,
            }
          : null,
        skills: skillList,
        observations: [...local.map((r) => toContext(r, true)), ...cross.map((r) => toContext(r, false))],
        corrections,
        ...(source && sourceMessage && { relatedLesson: {
          lessonId: s(source.lesson_id), lessonTitle: modelText(this.lessonTitle(s(source.lesson_id))), messageId: s(sourceMessage.id),
        } }),
        ...(priorAttempt && { priorAttempt: { topic: s(priorAttempt.row.topic), summary: priorAttempt.summary } }),
        pace: topics.flatMap((topic) => {
          const { pace } = this.topicPace(topic);
          return pace ? [{ topic, value: pace }] : [];
        }),
        resetTopics: topics.filter((topic) => this.generation(topic) > 0 && !this.topicPace(topic).pace),
        ...this.contextStudyTime(lessonId),
      };
    }
  }
}

/**
 * Observation reads. Returns null when the route isn't one.
 *   GET /lessons/{id}/observations   → LessonObservations
 *   GET /lessons/{id}/context        → TutorLearnerContext (what the next turn would get)
 */
export function observationRoute(observations: ObservationStore, method: string, route: string): { status: number; body: unknown } | null {
  const m = /^\/lessons\/([^/]+)\/(observations|context)$/.exec(route);
  if (!m) return null;
  if (method !== "GET" && method !== "HEAD") return { status: 405, body: { error: { code: "bad_request", message: "Method not allowed" } } };
  const lessonId = decodeURIComponent(m[1]!);
  if (m[2] === "observations") return { status: 200, body: observations.list(lessonId) };
  observations.store.lessonRow(lessonId);
  return { status: 200, body: observations.context(lessonId) };
}
