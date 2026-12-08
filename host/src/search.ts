/**
 * Library search (S14): a full-text index over the learner's library.
 *
 * Indexed: lesson titles, messages, question prompts, saved cards, and
 * notebook passages and placed captions, and canvas objects (their text, the labels attached to them, photo
 * transcriptions and plain words for each shape), plus lesson asset captions. Equations are indexed by
 * their LaTeX source with whitespace removed. See migration 0018.
 *
 * `indexEvent` runs inside `Store.appendEvent`, so the index changes in the
 * same transaction as the sequenced event that changed the library: a search
 * never sees a half-applied command, and a rolled-back command leaves no
 * trace. `rebuildSearchIndex` derives the same rows from the tables; migration
 * 0018 runs it for libraries created before search existed.
 *
 * Nothing filters by goal: archiving a goal never hides its lessons here.
 */
import {
  FILTER_OF,
  layoutObjects,
  normalizeEquation,
  SEARCH_LIMIT,
  SEARCH_QUERY_MAX,
  SNIPPET_CLOSE,
  SNIPPET_OPEN,
  tokenizeMath,
  type CanvasObject,
  type LessonEvent,
  type NotebookBlock,
  type NotebookPage,
  type ObjectKind,
  type SearchFilter,
  type SearchHitKind,
  type SearchLocation,
  type SearchResponse,
  type SearchResult,
} from "@learnt/protocol";
import type { Database, Row } from "./db.ts";
import { toCanvasObject } from "./canvas.ts";
import { notebookPageAt } from "./notebook.ts";
import { CommandRejected } from "./store.ts";

const s = (v: unknown) => v as string;

/** Plain words for each shape, so a remembered description ("two overlapping circles") finds it. */
const SHAPE_WORDS: Record<ObjectKind, string> = {
  text: "note text label",
  rect: "rectangle box square shape",
  ellipse: "ellipse circle oval round shape",
  arrow: "arrow line pointer",
  pen: "drawing sketch stroke freehand",
  ring: "ring circle distance range radius overlapping intersecting",
  mark: "mark point position candidate",
  image: "photo picture image page",
  chess: "chess chessboard position game",
};

const SHAPE_NAME: Record<ObjectKind, string> = {
  text: "Note",
  rect: "Box",
  ellipse: "Ellipse",
  arrow: "Arrow",
  pen: "Drawing",
  ring: "Ring",
  mark: "Mark",
  image: "Photo",
  chess: "Chessboard",
};

/** Kinds worth a result even without any text: they can be recognised from their preview. */
const DRAWN_KINDS = new Set<ObjectKind>(["rect", "ellipse", "ring", "image"]);

interface Entry {
  kind: SearchHitKind;
  refId: string;
  lessonId: string;
  revision: number;
  /** What the result is called in a list. */
  label: string;
  title: string;
  body: string;
  context: string;
  literalBody?: boolean;
}

const clip = (text: string, max = 80) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The entry's equations, normalized, one per line (a needle never contains whitespace, so it cannot span two). */
function equationsOf(text: string): string {
  return tokenizeMath(text)
    .flatMap((t) => (t.kind === "math" ? [normalizeEquation(t.latex)] : []))
    .filter(Boolean)
    .join("\n");
}

function put(db: Database, entry: Entry): void {
  db.run("DELETE FROM search_entries WHERE kind = ? AND ref_id = ?", entry.kind, entry.refId);
  const row = db.get(
    "INSERT INTO search_entries (kind, ref_id, lesson_id, revision, label) VALUES (?, ?, ?, ?, ?) RETURNING id",
    entry.kind, entry.refId, entry.lessonId, entry.revision, entry.label,
  )!;
  const id = Number(row.id);
  db.run("INSERT INTO search_text (rowid, title, body, context) VALUES (?, ?, ?, ?)", id, entry.title, entry.body, entry.context);
  const latex = entry.literalBody ? "" : equationsOf(entry.body);
  if (latex) db.run("INSERT INTO search_latex (rowid, latex) VALUES (?, ?)", id, latex);
}

function drop(db: Database, kind: SearchHitKind, refId: string): void {
  db.run("DELETE FROM search_entries WHERE kind = ? AND ref_id = ?", kind, refId);
}

// ---------------------------------------------------------------- entries from library rows

function indexLesson(db: Database, lesson: { id: string; title: string }): void {
  put(db, { kind: "lesson", refId: lesson.id, lessonId: lesson.id, revision: 0, label: lesson.title, title: lesson.title, body: "", context: "" });
}

function indexMessage(db: Database, m: { id: string; lessonId: string; author: string; text: string }): void {
  put(db, {
    kind: "message", refId: m.id, lessonId: m.lessonId, revision: 0,
    label: m.author === "tutor" ? "Tutor reply" : "You asked",
    title: "", body: m.text, context: "",
  });
}

function indexQuestion(db: Database, q: { id: string; lessonId: string; version: number; prompt: string; skillLabel: string | null }): void {
  put(db, {
    kind: "question", refId: q.id, lessonId: q.lessonId, revision: q.version,
    label: clip(q.prompt), title: "", body: q.prompt, context: q.skillLabel ?? "",
  });
}

function indexCard(db: Database, cardId: string): void {
  const row = db.get(
    `SELECT c.id, c.lesson_id, c.question_version, c.reason, c.note, q.prompt, q.skill_label
       FROM bank_cards c JOIN questions q ON q.id = c.question_id AND q.version = c.question_version
      WHERE c.id = ?`,
    cardId,
  );
  if (!row) return;
  put(db, {
    kind: "card", refId: s(row.id), lessonId: s(row.lesson_id), revision: Number(row.question_version),
    label: clip(s(row.prompt)), title: "", body: s(row.prompt),
    context: [row.skill_label, row.reason, row.note, "saved card question bank"].filter(Boolean).join("\n"),
  });
}

function assetRef(lessonId: string, hash: string, page: number): string {
  return `${lessonId}/${hash}/${page}`;
}

function putAssetCaption(db: Database, lessonId: string, hash: string, page: number, name: string, caption: string): void {
  put(db, {
    kind: "asset", refId: assetRef(lessonId, hash, page), lessonId, revision: 0,
    label: page ? `${name} · page ${page}` : name, title: "", body: caption, context: "",
  });
}

/** Asset metadata changes outside the lesson event stream, in its own write transaction. */
export function indexAssetCaption(db: Database, lessonId: string, hash: string, page: number): void {
  const asset = db.get(`
    SELECT name, caption FROM lesson_assets
    WHERE lesson_id = ? AND asset_hash = ? AND page = ? AND removed_at IS NULL AND caption <> ''`,
    lessonId, hash, page,
  );
  if (!asset) return drop(db, "asset", assetRef(lessonId, hash, page));
  putAssetCaption(db, lessonId, hash, page, s(asset.name), s(asset.caption));
}

/** One canvas object: its text, plus the labels and transcriptions attached to it and words for its shape. */
function indexObject(db: Database, objectId: string): void {
  const row = db.get("SELECT * FROM canvas_objects WHERE id = ?", objectId);
  if (!row) return drop(db, "diagram", objectId);
  const o = toCanvasObject(row);
  const anchor = o.anchorId ? db.get("SELECT deleted FROM canvas_objects WHERE id = ?", o.anchorId) : undefined;
  // A label without its object is not drawn, so it is not found either.
  if (o.deleted || (o.anchorId && (!anchor || Number(anchor.deleted) === 1))) return drop(db, "diagram", objectId);
  const labels = db
    .all("SELECT state_json FROM canvas_objects WHERE lesson_id = ? AND deleted = 0 AND json_extract(state_json, '$.anchorId') = ? ORDER BY created_at, id", o.lessonId, o.id)
    .map((r) => (JSON.parse(s(r.state_json)) as { text?: string; transcription?: unknown }))
    .filter((l) => l.text?.trim());
  if (!o.text.trim() && !labels.length && !DRAWN_KINDS.has(o.kind)) return drop(db, "diagram", objectId);
  const named = o.text.trim() || labels[0]?.text?.trim() || "";
  const words = [SHAPE_WORDS[o.kind]];
  if (o.transcription) words.push("transcription handwritten written work");
  if (labels.some((l) => l.transcription)) words.push("handwritten written work transcribed");
  put(db, {
    kind: "diagram", refId: o.id, lessonId: o.lessonId, revision: o.revision,
    label: named ? `${SHAPE_NAME[o.kind]} · ${clip(named, 60)}` : SHAPE_NAME[o.kind],
    title: "", body: o.text, context: [...labels.map((l) => l.text!), ...words].join("\n"),
    literalBody: o.transcription?.format === "text",
  });
}

/** An object changed: it, the object it is attached to (now and before) and its own labels. */
function indexObjectAndNeighbours(db: Database, object: CanvasObject): void {
  const ids = new Set([object.id]);
  if (object.anchorId) ids.add(object.anchorId);
  const before = db.get("SELECT json_extract(state_json, '$.anchorId') AS anchor FROM object_revisions WHERE object_id = ? AND revision = ?", object.id, object.revision - 1);
  if (before?.anchor) ids.add(s(before.anchor));
  for (const r of db.all("SELECT id FROM canvas_objects WHERE lesson_id = ? AND json_extract(state_json, '$.anchorId') = ?", object.lessonId, object.id)) ids.add(s(r.id));
  for (const id of ids) indexObject(db, id);
}

// IDs are validated independently and may repeat across pages or lessons.
function notebookRef(lessonId: string, pageId: string, blockId?: string): string {
  return `${lessonId}/${pageId}${blockId ? `/${blockId}` : ""}`;
}

function placedObjects(db: Database, lessonId: string, objectIds: string[]): CanvasObject[] {
  return db.all(
    `SELECT * FROM canvas_objects WHERE lesson_id = ? AND deleted = 0
      AND id IN (${objectIds.map(() => "?").join(", ")}) ORDER BY created_at, id`,
    lessonId, ...objectIds,
  ).map(toCanvasObject);
}

function indexNotebookBlock(db: Database, lessonId: string, page: NotebookPage, block: NotebookBlock): void {
  const refId = notebookRef(lessonId, page.id, block.id);
  const objects = block.kind === "diagram" ? placedObjects(db, lessonId, block.objectIds).filter((object) => object.text) : [];
  const body = block.kind === "passage" ? block.text
    : objects.filter((object) => object.transcription?.format !== "text").map((object) => object.text).join("\n");
  const context = objects.filter((object) => object.transcription?.format === "text").map((object) => object.text).join("\n");
  if (!body.trim() && !context.trim()) return drop(db, "notebook", refId);
  put(db, { kind: "notebook", refId, lessonId, revision: page.revision, label: page.title, title: "", body, context });
}

const CURRENT_NOTEBOOK_PAGES = `FROM notebook_pages p JOIN notebook_revisions r
  ON r.lesson_id = p.lesson_id AND r.page_id = p.id AND r.revision = p.revision
  WHERE p.deleted = 0`;

function indexNotebookPage(db: Database, lessonId: string, pageId: string, page: NotebookPage | null): void {
  const refId = notebookRef(lessonId, pageId);
  db.run("DELETE FROM search_entries WHERE kind = 'notebook' AND (ref_id = ? OR ref_id GLOB ?)", refId, `${refId}/*`);
  if (!page) return;
  put(db, { kind: "notebook", refId, lessonId, revision: page.revision, label: page.title, title: page.title, body: "", context: "" });
  for (const block of page.blocks) indexNotebookBlock(db, lessonId, page, block);
}

function indexPlacementsOf(db: Database, object: CanvasObject): void {
  const pages = db.all(
    `SELECT r.page_json ${CURRENT_NOTEBOOK_PAGES} AND p.lesson_id = ? AND EXISTS (
       SELECT 1 FROM json_each(r.page_json, '$.blocks') AS block,
                     json_each(block.value, '$.objectIds') AS placement
        WHERE placement.value = ?
     )`,
    object.lessonId, object.id,
  );
  for (const row of pages) {
    const page = JSON.parse(s(row.page_json)) as NotebookPage;
    for (const block of page.blocks) {
      if (block.kind === "diagram" && block.objectIds.includes(object.id)) indexNotebookBlock(db, object.lessonId, page, block);
    }
  }
}

/** Bring the index up to date with one sequenced event, inside its transaction. */
export function indexEvent(db: Database, event: LessonEvent): void {
  switch (event.type) {
    case "lesson.created":
      return indexLesson(db, event.result.lesson);
    case "message.committed":
    case "turn.completed":
      return indexMessage(db, event.result.message);
    case "question.opened": {
      const q = event.result.question;
      return indexQuestion(db, { id: q.id, lessonId: q.lessonId, version: q.version, prompt: q.prompt, skillLabel: q.skill?.label ?? null });
    }
    case "card.saved": {
      // The card row is written after its event; index from the event and the question it saved.
      const card = event.result.card;
      const q = db.get("SELECT prompt, skill_label FROM questions WHERE id = ? AND version = ?", card.questionId, card.questionVersion);
      if (!q) return;
      return put(db, {
        kind: "card", refId: card.id, lessonId: card.lessonId, revision: card.questionVersion,
        label: clip(s(q.prompt)), title: "", body: s(q.prompt),
        context: [q.skill_label, card.reason, card.note, "saved card question bank"].filter(Boolean).join("\n"),
      });
    }
    case "notebook.page_changed":
      return indexNotebookPage(db, event.lessonId, event.result.pageId, event.result.page);
    case "object.created":
    case "object.updated":
    case "object.deleted":
    case "object.restored":
      indexObjectAndNeighbours(db, event.result.object);
      return indexPlacementsOf(db, event.result.object);
    default:
      return;
  }
}

/** Derive the whole index from the library tables (migration 0018, and tests). */
export function rebuildSearchIndex(db: Database, { includeNotebook = true, includeAssetCaptions = true } = {}): void {
  db.run("DELETE FROM search_entries");
  db.run("DELETE FROM search_text");
  db.run("DELETE FROM search_latex");
  for (const l of db.all("SELECT id, title FROM lessons")) indexLesson(db, { id: s(l.id), title: s(l.title) });
  for (const m of db.all("SELECT id, lesson_id, author, text FROM messages ORDER BY lesson_id, position")) {
    indexMessage(db, { id: s(m.id), lessonId: s(m.lesson_id), author: s(m.author), text: s(m.text) });
  }
  const latest = db.all(
    `SELECT q.id, q.lesson_id, q.version, q.prompt, q.skill_label FROM questions q
      WHERE q.version = (SELECT MAX(version) FROM questions v WHERE v.id = q.id)`,
  );
  for (const q of latest) {
    indexQuestion(db, { id: s(q.id), lessonId: s(q.lesson_id), version: Number(q.version), prompt: s(q.prompt), skillLabel: (q.skill_label ?? null) as string | null });
  }
  for (const c of db.all("SELECT id FROM bank_cards")) indexCard(db, s(c.id));
  for (const o of db.all("SELECT id FROM canvas_objects WHERE deleted = 0")) indexObject(db, s(o.id));
  if (includeNotebook) {
    for (const row of db.all(`SELECT p.lesson_id, p.id, r.page_json ${CURRENT_NOTEBOOK_PAGES}`)) {
      indexNotebookPage(db, s(row.lesson_id), s(row.id), JSON.parse(s(row.page_json)) as NotebookPage);
    }
  }
  if (includeAssetCaptions) {
    for (const asset of db.all("SELECT lesson_id, asset_hash, page, name, caption FROM lesson_assets WHERE removed_at IS NULL AND caption <> ''")) {
      putAssetCaption(db, s(asset.lesson_id), s(asset.asset_hash), Number(asset.page), s(asset.name), s(asset.caption));
    }
  }
}

// ---------------------------------------------------------------- queries

const STOP_WORDS = new Set(
  "a an and are as at be by can could did do does for from had has have how i in is it my of on or should that the this to was what when where which who why will with would".split(" "),
);

const KINDS_FOR: Record<SearchFilter, SearchHitKind[]> = {
  all: Object.keys(FILTER_OF) as SearchHitKind[],
  lessons: (Object.keys(FILTER_OF) as SearchHitKind[]).filter((k) => FILTER_OF[k] === "lessons"),
  diagrams: (Object.keys(FILTER_OF) as SearchHitKind[]).filter((k) => FILTER_OF[k] === "diagrams"),
  cards: ["card"],
};

/** Words of the query as quoted FTS5 prefix terms. Quoting keeps FTS5 syntax out of learner text. */
function terms(query: string): string[] {
  const words = [...new Set((query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []))].slice(0, 16);
  return words.map((w) => `"${w}"*`);
}

/** Bare LaTeX without delimiters: a backslash command, a super- or subscript, braces or an equals sign. */
const LATEX_ISH = /[\\^_={}]/;

/** The equation a query asks for, normalized, or null when the query reads as words. */
export function equationNeedle(query: string): string | null {
  const tokens = tokenizeMath(query.trim());
  const math = tokens.find((t) => t.kind === "math");
  if (math && math.kind === "math") return normalizeEquation(math.latex) || null;
  if (LATEX_ISH.test(query)) return normalizeEquation(query) || null;
  return null;
}

/** The words of a query outside its equations: an equation is matched as LaTeX, never word by word. */
function wordsOutsideMath(query: string): string {
  const tokens = tokenizeMath(query.trim());
  if (!tokens.some((t) => t.kind === "math") && LATEX_ISH.test(query)) return "";
  return tokens.map((t) => (t.kind === "text" ? t.text : " ")).join(" ");
}

/** GLOB pattern for a literal substring (GLOB is case-sensitive, as LaTeX is). */
function globContaining(needle: string): string {
  return `*${needle.replace(/[*?[]/g, (c) => `[${c}]`)}*`;
}

interface Hit {
  row: Row;
  snippet: string;
  equation?: { latex: string; display: boolean };
}

export class LibrarySearch {
  constructor(readonly db: Database) {}

  search(rawQuery: string, filter: SearchFilter = "all", limit = SEARCH_LIMIT): SearchResponse {
    const query = rawQuery.trim();
    if (!query) throw new CommandRejected("bad_request", "Enter something to search for", 400);
    if ([...rawQuery].length > SEARCH_QUERY_MAX) throw new CommandRejected("bad_request", `Search is limited to ${SEARCH_QUERY_MAX} characters`, 400);
    const kinds = KINDS_FOR[filter];
    return this.db.read(() => {
      const hits = new Map<string, Hit>();
      const needle = equationNeedle(query);
      if (needle) for (const hit of this.equationHits(needle, kinds, limit)) hits.set(`${hit.row.kind}:${hit.row.ref_id}`, hit);
      const words = terms(wordsOutsideMath(query));
      if (words.length) {
        let rows = this.textHits(words.join(" "), kinds, limit);
        // Nothing has every word: rank by any of the meaningful ones.
        if (!rows.length && words.length > 1) {
          const meaningful = words.filter((w) => !STOP_WORDS.has(w.slice(1, -2)));
          if (meaningful.length) rows = this.textHits(meaningful.join(" OR "), kinds, limit);
        }
        for (const row of rows) {
          const key = `${row.kind}:${row.ref_id}`;
          if (!hits.has(key)) hits.set(key, { row, snippet: s(row.snip) });
        }
      }
      const results = [...hits.values()].slice(0, limit).map((hit) => this.result(hit));
      return { query, filter, results };
    });
  }

  private textHits(match: string, kinds: SearchHitKind[], limit: number): Row[] {
    return this.db.all(
      `SELECT e.*, l.title AS lesson_title,
              snippet(search_text, -1, ?, ?, '…', 14) AS snip
         FROM search_text JOIN search_entries e ON e.id = search_text.rowid JOIN lessons l ON l.id = e.lesson_id
        WHERE search_text MATCH ? AND e.kind IN (${kinds.map(() => "?").join(", ")})
        ORDER BY bm25(search_text, 8.0, 4.0, 1.5), e.id DESC
        LIMIT ?`,
      SNIPPET_OPEN, SNIPPET_CLOSE, match, ...kinds, limit,
    );
  }

  private equationHits(needle: string, kinds: SearchHitKind[], limit: number): Hit[] {
    const rows = this.db.all(
      `SELECT e.*, l.title AS lesson_title, t.body AS body
         FROM search_latex x JOIN search_entries e ON e.id = x.rowid
         JOIN search_text t ON t.rowid = e.id JOIN lessons l ON l.id = e.lesson_id
        WHERE x.latex GLOB ? AND e.kind IN (${kinds.map(() => "?").join(", ")})
        ORDER BY e.id DESC
        LIMIT ?`,
      globContaining(needle), ...kinds, limit,
    );
    return rows.flatMap((row) => {
      const token = tokenizeMath(s(row.body)).find((t) => t.kind === "math" && normalizeEquation(t.latex).includes(needle));
      if (!token || token.kind !== "math") return [];
      return [{ row, snippet: clip(s(row.body), 160), equation: { latex: token.latex, display: token.display } }];
    });
  }

  private result({ row, snippet, equation }: Hit): SearchResult {
    const kind = s(row.kind) as SearchHitKind;
    const lessonId = s(row.lesson_id);
    const refId = s(row.ref_id);
    const revision = Number(row.revision);
    let location: SearchLocation;
    let preview: SearchResult["preview"];
    switch (kind) {
      case "lesson":
        location = { kind: "lesson", lessonId };
        break;
      case "message":
        location = { kind: "message", lessonId, messageId: refId };
        break;
      case "question": {
        const turn = this.db.get("SELECT t.id, t.learner_message_id FROM questions q JOIN turns t ON t.id = q.turn_id WHERE q.id = ? AND q.version = ?", refId, revision);
        const reply = turn ? this.db.get("SELECT id FROM messages WHERE turn_id = ? AND author = 'tutor'", s(turn.id)) : undefined;
        location = { kind: "question", lessonId, questionId: refId, version: revision, messageId: reply ? s(reply.id) : turn ? s(turn.learner_message_id) : null };
        break;
      }
      case "diagram":
        location = { kind: "object", lessonId, objectId: refId, revision };
        preview = this.preview(lessonId, refId);
        break;
      case "asset": {
        const [, hash, page] = refId.split("/");
        location = this.assetLocation(lessonId, hash!, Number(page));
        if (location.kind === "object") preview = this.preview(lessonId, location.objectId);
        break;
      }
      case "notebook": {
        const [, pageId, blockId] = refId.split("/");
        location = { kind: "notebook", lessonId, pageId: pageId!, ...(blockId ? { blockId } : {}) };
        if (blockId) {
          const page = notebookPageAt(this.db, lessonId, pageId!, revision);
          const block = page?.blocks.find((item) => item.id === blockId);
          if (block?.kind === "passage") {
            location.passageRevision = revision;
          } else if (block?.kind === "diagram") {
            const objects = placedObjects(this.db, lessonId, block.objectIds);
            if (objects[0]) preview = { focusId: objects[0].id, objects };
          }
        }
        break;
      }
      case "card":
        location = { kind: "card", lessonId, cardId: refId, questionVersion: revision };
        break;
    }
    return {
      key: `${kind}:${refId}`,
      kind,
      title: s(row.label),
      snippet,
      lessonId,
      lessonTitle: s(row.lesson_title),
      location,
      ...(equation ? { equation } : {}),
      ...(preview ? { preview } : {}),
    };
  }

  /** Resolve current placements so moving, deleting or restoring a photo needs no caption reindex. */
  private assetLocation(lessonId: string, hash: string, page: number): SearchLocation {
    const placement = this.db.get(`
      SELECT c.id FROM object_revisions origin JOIN canvas_objects c ON c.id = origin.object_id
      WHERE origin.lesson_id = ? AND origin.asset_hash = ? AND origin.revision = 1 AND c.deleted = 0
        AND COALESCE(json_extract(origin.payload_json, '$.importSource.page'), 0) = ?
      ORDER BY (c.id IN (
        SELECT json_extract(state_json, '$.anchorId') FROM canvas_objects
        WHERE lesson_id = ? AND deleted = 0 AND json_type(state_json, '$.transcription') = 'object'
          AND trim(json_extract(state_json, '$.text')) != ''
      )) DESC, c.created_at, c.id LIMIT 1`, lessonId, hash, page, lessonId);
    if (placement) return { kind: "object", lessonId, objectId: s(placement.id) };
    const message = this.db.get(`
      SELECT m.id FROM messages m
      WHERE m.lesson_id = ? AND EXISTS (
        SELECT 1 FROM json_each(m.attachments_json) a
        WHERE json_extract(a.value, '$.hash') = ? AND COALESCE(json_extract(a.value, '$.page'), 0) = ?
      )
      ORDER BY m.position LIMIT 1`, lessonId, hash, page);
    return message ? { kind: "message", lessonId, messageId: s(message.id), attachment: { hash, page } } : { kind: "lesson", lessonId };
  }

  /** The object, what is attached to it, and whatever is drawn near it: enough to recognise the diagram. */
  private preview(lessonId: string, objectId: string): SearchResult["preview"] {
    const objects = this.db
      .all("SELECT * FROM canvas_objects WHERE lesson_id = ? AND deleted = 0 ORDER BY created_at, id", lessonId)
      .map(toCanvasObject);
    const placed = layoutObjects(objects);
    const focus = placed.filter((o) => o.id === objectId || o.anchorId === objectId);
    if (!focus.length) return undefined;
    const pad = 160;
    const box = {
      x: Math.min(...focus.map((o) => o.x)) - pad,
      y: Math.min(...focus.map((o) => o.y)) - pad,
      right: Math.max(...focus.map((o) => o.x + o.width)) + pad,
      bottom: Math.max(...focus.map((o) => o.y + o.height)) + pad,
    };
    const near = placed.filter((o) => o.x < box.right && o.x + o.width > box.x && o.y < box.bottom && o.y + o.height > box.y);
    const ids = new Set([objectId, ...near.slice(0, 40).map((o) => o.id)]);
    // Keep the label used for the title even when the surrounding diagram is crowded.
    const focusedObject = objects.find((o) => o.id === objectId);
    if (!focusedObject?.text.trim()) {
      const label = objects.find((o) => o.anchorId === objectId && o.text.trim());
      if (label) ids.add(label.id);
    }
    // The photo picker needs a linked transcription even on a crowded canvas.
    if (focusedObject?.kind === "image") {
      const line = objects.find((o) => o.anchorId === objectId && o.transcription && o.text.trim());
      if (line) ids.add(line.id);
    }
    // A label is drawn relative to its object: keep the object with it.
    for (const o of objects) if (ids.has(o.id) && o.anchorId) ids.add(o.anchorId);
    return { focusId: objectId, objects: objects.filter((o) => ids.has(o.id)) };
  }
}
