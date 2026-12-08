import {
  CONCEPT_RELATIONS, conceptSourceKey,
  type ConceptComparison, type ConceptConnection, type ConceptEvidence, type ConceptGraph,
  type ConceptCitation, type ConceptInference, type ConceptSource, type ConnectConcepts,
} from "@learnt/protocol";
import { resolveSelection } from "./canvas.ts";
import type { Row } from "./db.ts";
import { notebookPageAt } from "./notebook.ts";
import { conceptSource, InvalidPayload, lit, obj, objectIdCheck, optional, parse, str } from "./protocol.ts";
import { CommandRejected, newId, payloadHash, type Receipt, type Store } from "./store.ts";
import type { TurnService } from "./turns.ts";

export const parseConnectConcepts = (value: unknown) => parse<ConnectConcepts>(obj({
  commandId: str({ min: 1, max: 128 }), source: conceptSource, target: conceptSource, fromConceptId: optional(objectIdCheck),
}), value, "body");

const conceptName = str({ max: 64, nonBlank: "Name a concept" });
const quote = str({ min: 8, max: 420, nonBlank: "Quote the supporting passage" });
const inferenceCheck = obj({
  sourceConcept: conceptName, targetConcept: conceptName, relation: lit(...CONCEPT_RELATIONS),
  explanation: str({ min: 20, max: 720, nonBlank: "Explain the relationship" }),
  sourceQuote: quote, targetQuote: quote,
});

const normalized = (name: string) => name.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();

const words = (text: string) => normalized(text).match(/[\p{L}\p{M}\p{N}]+/gu)?.join(" ") ?? "";

function containsConcept(textWords: string, name: string): boolean {
  const phrase = words(name);
  return !!phrase && textWords.includes(` ${phrase} `);
}

export const mentionsConcept = (text: string, name: string) => containsConcept(` ${words(text)} `, name);

function inference(text: string, pair: ConceptComparison): ConceptInference | null {
  try {
    const value: unknown = JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, "$1"));
    if (value === null) return null;
    const proposal = parse<ConceptInference>(inferenceCheck, value, "comparison");
    if (proposal.sourceQuote.trim() === proposal.sourceQuote && proposal.targetQuote.trim() === proposal.targetQuote
      && pair.source.includes(proposal.sourceQuote) && pair.target.includes(proposal.targetQuote)
      && normalized(proposal.sourceConcept) !== normalized(proposal.targetConcept)
      && (!pair.fromConcept || normalized(proposal.sourceConcept) === normalized(pair.fromConcept))) {
      return proposal;
    }
  } catch (err) {
    if (!(err instanceof SyntaxError || err instanceof InvalidPayload)) throw err;
  }
  throw new CommandRejected("unverified_connection", "The tutor did not return a connection with verifiable quotes from both passages.", 422);
}

interface ResolvedSource {
  source: ConceptSource;
  text: string;
  offset: number;
}

function cited({ source, offset, text }: ResolvedSource, quote: string): ConceptSource {
  const start = offset + text.indexOf(quote);
  return source.kind === "message" ? { ...source, range: { start, end: start + quote.length } } : source;
}

export class ConceptStore {
  private readonly pending = new Map<string, { digest: string; result: Promise<Receipt> }>();

  constructor(private readonly store: Store, private readonly turns: TurnService) {}

  private get db() { return this.store.db; }

  studyCandidates(): Pick<ConceptGraph["concepts"][number], "id" | "name">[] {
    return this.db.all(
      `SELECT id, name FROM concepts WHERE id IN (
        SELECT from_concept FROM concept_connections UNION SELECT to_concept FROM concept_connections
      ) ORDER BY id`,
    ).map(({ id, name }) => ({ id: String(id), name: String(name) }));
  }

  /** Give a follow-up a small set of saved appearances for concepts named in the question. */
  tutorCandidates(lessonId: string, question: string): ConceptCitation[] {
    const questionWords = ` ${words(question)} `;
    const candidates: ConceptCitation[] = [];
    for (const concept of this.db.all("SELECT id, name FROM concepts ORDER BY length(name) DESC, id")) {
      const name = String(concept.name);
      if (!containsConcept(questionWords, name)) continue;
      const id = Number(concept.id);
      const appearances = this.db.all(
        `SELECT source_json AS address, source_quote AS quote, title, e.rowid AS saved, source_lesson = ? AS current_lesson
           FROM concept_connections e JOIN lessons ON lessons.id = e.source_lesson WHERE from_concept = ?
         UNION ALL
         SELECT target_json, target_quote, title, e.rowid, target_lesson = ?
           FROM concept_connections e JOIN lessons ON lessons.id = e.target_lesson WHERE to_concept = ?
         ORDER BY current_lesson, saved DESC`, lessonId, id, lessonId, id,
      );
      for (const appearance of appearances) {
        const source = JSON.parse(String(appearance.address)) as ConceptSource;
        if (!this.store.conceptSourceAvailable(source)) continue;
        candidates.push({ source, name, lessonTitle: String(appearance.title), quote: String(appearance.quote) });
        break;
      }
      if (candidates.length === 3) break;
    }
    return candidates;
  }

  private resolve(source: ConceptSource): ResolvedSource {
    if (source.kind === "photo") {
      if (!this.store.conceptSourceAvailable(source)) {
        throw new CommandRejected("not_found", "The photo is no longer available in that lesson.", 404);
      }
      const lines = this.db.all(
        `SELECT json_extract(state_json, '$.text') AS text FROM canvas_objects
          WHERE lesson_id = ? AND deleted = 0 AND json_extract(state_json, '$.anchorId') = ?
            AND json_type(state_json, '$.transcription') = 'object'
          ORDER BY json_extract(state_json, '$.transcription.line'), id`,
        source.lessonId, source.objectId,
      );
      const text = lines.map((line) => String(line.text)).join("\n");
      if (!text.trim()) throw new InvalidPayload("Choose a photo with an editable transcription.");
      return { source, text, offset: 0 };
    }
    if (source.kind === "object") {
      if (!this.store.conceptSourceAvailable(source)) {
        throw new CommandRejected("not_found", "The canvas object is no longer available.", 404);
      }
      const { selectedObject } = resolveSelection(this.store, source.lessonId, source);
      const text = selectedObject!.text;
      if (!text.trim()) throw new InvalidPayload("Use a canvas object with a caption, a label, or a written note.");
      return { source, text, offset: 0 };
    }
    if (source.kind === "notebook") {
      const passage = this.notebookPassage(source, source.revision);
      if (!passage || !this.notebookPassage(source)) {
        throw new CommandRejected("not_found", "The notebook passage is no longer available.", 404);
      }
      if (!passage.text.trim()) throw new InvalidPayload("Use a non-empty notebook passage.");
      return { source, text: passage.text, offset: 0 };
    }
    const row = this.db.get("SELECT text FROM messages WHERE lesson_id = ? AND id = ?", source.lessonId, source.messageId);
    if (!row) throw new CommandRejected("not_found", "Passage not found in that lesson.", 404);
    const body = String(row.text);
    const offset = source.range?.start ?? 0;
    const end = source.range?.end ?? body.length;
    const text = body.slice(offset, end);
    if (end > body.length || !text.trim()) throw new InvalidPayload("Select a non-empty passage in the message.");
    return { source, text, offset };
  }

  private notebookPassage({ lessonId, pageId, blockId }: Extract<ConceptSource, { kind: "notebook" }>, revision?: number) {
    const block = notebookPageAt(this.db, lessonId, pageId, revision)?.blocks.find((entry) => entry.id === blockId);
    return block?.kind === "passage" ? block : undefined;
  }

  graph(lessonId: string | null): ConceptGraph {
    if (lessonId !== null && this.store.latestSequence(lessonId) === null) {
      throw new CommandRejected("not_found", "Lesson not found.", 404);
    }
    const nodes = new Map<string, { id: string; name: string; appearances: Map<string, ConceptEvidence> }>();
    const connections: ConceptConnection[] = [];
    const addAppearance = (id: string, name: string, evidence: ConceptEvidence) => {
      let node = nodes.get(id);
      if (!node) {
        node = { id, name, appearances: new Map() };
        nodes.set(id, node);
      }
      const key = conceptSourceKey(evidence.source);
      if (!node.appearances.has(key)) node.appearances.set(key, evidence);
    };

    const rows = this.db.all(
      `SELECT e.*, f.name AS from_name, t.name AS to_name, s.title AS source_title, l.title AS target_title
         FROM concept_connections e
         JOIN concepts f ON f.id = e.from_concept JOIN concepts t ON t.id = e.to_concept
         JOIN lessons s ON s.id = e.source_lesson JOIN lessons l ON l.id = e.target_lesson
         ${lessonId === null ? "" : "WHERE e.source_lesson = ? OR e.target_lesson = ?"}
         ORDER BY e.rowid`,
      ...(lessonId === null ? [] : [lessonId, lessonId]),
    );
    for (const row of rows) {
      const from = String(row.from_concept), to = String(row.to_concept);
      const source = this.evidence(row, "source"), target = this.evidence(row, "target");
      addAppearance(from, String(row.from_name), source);
      addAppearance(to, String(row.to_name), target);
      connections.push({ id: String(row.id), from, to, relation: row.relation as ConceptConnection["relation"],
        explanation: String(row.explanation), model: String(row.model), source, target });
    }
    const concepts = [...nodes.values()].sort((a, b) => Number(a.id) - Number(b.id)).map(({ appearances, ...node }) => ({
      ...node, referenceCount: appearances.size, appearances: [...appearances.values()],
    }));
    return { concepts, connections };
  }

  private evidence(row: Row, side: "source" | "target"): ConceptEvidence {
    const source = JSON.parse(String(row[`${side}_json`])) as ConceptSource;
    const available = this.store.conceptSourceAvailable(source);
    return { source, quote: String(row[`${side}_quote`]), lessonTitle: String(row[`${side}_title`]), available };
  }

  async connect(command: ConnectConcepts): Promise<Receipt> {
    const { commandId, ...payload } = command;
    const digest = payloadHash("concept.connect", payload);
    const previous = this.store.existingReceipt(commandId, digest);
    if (previous) return previous;
    const pending = this.pending.get(commandId);
    if (pending) {
      if (pending.digest !== digest) throw new CommandRejected("command_id_reused", "This command ID is already in use.", 409);
      return pending.result;
    }
    const result = this.inferAndSave(command, digest);
    this.pending.set(commandId, { digest, result });
    try {
      return await result;
    } finally {
      this.pending.delete(commandId);
    }
  }

  private async inferAndSave({ commandId, source, target, fromConceptId }: ConnectConcepts, digest: string): Promise<Receipt> {
    const left = this.resolve(source), right = this.resolve(target);
    const sourceKey = conceptSourceKey(source), targetKey = conceptSourceKey(target);
    if (sourceKey === targetKey && (
      source.kind !== "message" || target.kind !== "message" ||
      !source.range || !target.range || (source.range.end > target.range.start && target.range.end > source.range.start)
    )) throw new InvalidPayload("Choose two different passages.");

    const origin = fromConceptId ? this.db.get(
      `SELECT c.name FROM concepts c
        WHERE c.id = ? AND EXISTS (SELECT 1 FROM concept_connections
          WHERE (from_concept = c.id AND source_key = ?) OR (to_concept = c.id AND target_key = ?))`,
      fromConceptId, sourceKey, sourceKey,
    ) : undefined;
    if (fromConceptId && !origin) throw new InvalidPayload("Choose one of this concept's appearances.");

    const pair: ConceptComparison = { source: left.text, target: right.text, ...(origin ? { fromConcept: String(origin.name) } : {}) };
    const result = await this.turns.compareConcepts(source.lessonId, pair);
    const proposal = inference(result.text, pair);
    return this.db.write(() => {
      const previous = this.store.existingReceipt(commandId, digest);
      if (previous) return previous;
      const lesson = this.db.get("SELECT last_sequence FROM lessons WHERE id = ?", source.lessonId);
      if (!lesson || !this.db.get("SELECT 1 FROM lessons WHERE id = ?", target.lessonId)) {
        throw new CommandRejected("not_found", "One of the lessons is no longer available.", 404);
      }
      // The photo opens live, so its transcription can change while the tutor is comparing it.
      for (const evidence of [left, right]) {
        const current = this.resolve(evidence.source);
        if (current.text !== evidence.text) {
          throw new CommandRejected("evidence_changed", "The transcription changed. Compare the passages again.", 409);
        }
      }
      let connectionId: string | null = null;
      if (proposal) {
        const from = this.upsertConcept(proposal.sourceConcept), to = this.upsertConcept(proposal.targetConcept);
        const duplicate = this.db.get(
          `SELECT id FROM concept_connections
            WHERE relation = ? AND ((from_concept = ? AND to_concept = ? AND source_key = ? AND target_key = ?)
               OR (? IN ('relates to', 'contrasts with') AND from_concept = ? AND to_concept = ? AND source_key = ? AND target_key = ?))
            LIMIT 1`,
          proposal.relation, from, to, sourceKey, targetKey, proposal.relation, to, from, targetKey, sourceKey,
        );
        connectionId = duplicate ? String(duplicate.id) : newId("connection");
        if (!duplicate) {
          this.db.run(
            `INSERT INTO concept_connections
               (id, from_concept, to_concept, relation, explanation, model, source_lesson, target_lesson,
                source_key, target_key, source_json, target_json, source_quote, target_quote)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            connectionId, from, to, proposal.relation, proposal.explanation.trim(), result.model, source.lessonId, target.lessonId,
            sourceKey, targetKey, JSON.stringify(cited(left, proposal.sourceQuote)), JSON.stringify(cited(right, proposal.targetQuote)),
            proposal.sourceQuote, proposal.targetQuote,
          );
        }
      }
      const receipt: Receipt = { commandId, lessonId: source.lessonId, sequence: Number(lesson.last_sequence), result: { connectionId } };
      this.store.saveReceipt(commandId, source.lessonId, "concept.connect", digest, receipt);
      return receipt;
    });
  }

  private upsertConcept(name: string): number {
    const key = normalized(name);
    this.db.run("INSERT INTO concepts (name, normalized_name) VALUES (?, ?) ON CONFLICT DO NOTHING", name.trim().replace(/\s+/gu, " "), key);
    return Number(this.db.get("SELECT id FROM concepts WHERE normalized_name = ?", key)!.id);
  }
}
