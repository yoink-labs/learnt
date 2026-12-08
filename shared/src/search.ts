/**
 * Library search (S14): find remembered work across every lesson.
 *
 * The host keeps a full-text index of lesson titles, messages, question
 * prompts, saved cards and canvas objects (captions, labels, notes and photo
 * transcriptions, plus plain words for each shape so a visual description
 * such as "two overlapping circles" finds rings). Equations are indexed
 * separately by their LaTeX source, whitespace removed, so a query like
 * `$x^2$` finds the page that contains it.
 *
 * Every result names a stable location: the lesson, and the message, the
 * canvas object (with the revision that was indexed) or the saved card.
 * Opening a result goes to that location, not to the last working position.
 *
 * GET /search?q=…&filter=all|lessons|diagrams|cards
 */
import type { CanvasObject } from "./canvas.ts";
import type { NotebookSource } from "./notebook.ts";

export const SEARCH_FILTERS = ["all", "lessons", "diagrams", "cards"] as const;
export type SearchFilter = (typeof SEARCH_FILTERS)[number];

export const SEARCH_QUERY_MAX = 500;
export const SEARCH_LIMIT = 30;

/** What a result is. Lessons, messages and questions are under the "lessons" filter. */
export type SearchHitKind = "lesson" | "message" | "question" | "diagram" | "card" | "notebook" | "asset";

export const FILTER_OF: Record<SearchHitKind, Exclude<SearchFilter, "all">> = {
  lesson: "lessons",
  message: "lessons",
  question: "lessons",
  diagram: "diagrams",
  asset: "diagrams",
  card: "cards",
  notebook: "lessons",
};

/** A stable place in the library: IDs never change, and a revision pins what was found. */
export type SearchLocation =
  | { kind: "lesson"; lessonId: string }
  | { kind: "message"; lessonId: string; messageId: string; attachment?: { hash: string; page: number } }
  | { kind: "question"; lessonId: string; questionId: string; version: number; messageId: string | null }
  | { kind: "object"; lessonId: string; objectId: string; revision?: number }
  | { kind: "notebook"; lessonId: string; pageId: string; blockId?: string; passageRevision?: number }
  | { kind: "card"; lessonId: string; cardId: string; questionVersion: number };

/** The neighbourhood of a diagram hit, current as of the indexed revision, so it can be recognised. */
export interface DiagramPreview {
  focusId: string;
  objects: CanvasObject[];
}

export interface SearchResult {
  /** `kind:id`, unique in one response. */
  key: string;
  kind: SearchHitKind;
  title: string;
  /** Matching text with hits wrapped in SNIPPET_OPEN … SNIPPET_CLOSE (see snippetParts). */
  snippet: string;
  lessonId: string;
  lessonTitle: string;
  location: SearchLocation;
  /** The equation that matched an equation query. */
  equation?: { latex: string; display: boolean };
  /** Diagram results: the object and what is drawn around it. */
  preview?: DiagramPreview;
}

/** Diagram titles use the focused object's text, falling back to its first nonempty label. */
export function literalDiagramTitle(result: SearchResult): boolean {
  if (result.kind !== "diagram" || !result.preview) return false;
  const { focusId, objects } = result.preview;
  const focus = objects.find((object) => object.id === focusId);
  const label = focus?.text.trim() ? focus : objects.find((object) => object.anchorId === focusId && object.text.trim());
  return label?.transcription?.format === "text";
}

export interface SearchResponse {
  query: string;
  filter: SearchFilter;
  results: SearchResult[];
}

export const SNIPPET_OPEN = "\u{E000}";
export const SNIPPET_CLOSE = "\u{E001}";

/** Split a snippet into plain and highlighted runs for rendering without HTML. */
export function snippetParts(snippet: string): Array<{ text: string; hit: boolean }> {
  const parts: Array<{ text: string; hit: boolean }> = [];
  let hit = false;
  let text = "";
  for (const ch of snippet) {
    if (ch === SNIPPET_OPEN || ch === SNIPPET_CLOSE) {
      if (text) parts.push({ text, hit });
      text = "";
      hit = ch === SNIPPET_OPEN;
    } else {
      text += ch;
    }
  }
  if (text) parts.push({ text, hit });
  return parts;
}

/** The web route (hash path) that opens a location. Plain encoding: React Native lacks a full URLSearchParams. */
export function searchLink(location: SearchLocation): string {
  const lesson = `/lessons/${encodeURIComponent(location.lessonId)}`;
  switch (location.kind) {
    case "lesson":
      return lesson;
    case "message": {
      const message = `${lesson}?message=${encodeURIComponent(location.messageId)}`;
      return location.attachment ? `${message}&asset=${encodeURIComponent(location.attachment.hash)}&page=${location.attachment.page}` : message;
    }
    case "question":
      return `${lesson}?question=${encodeURIComponent(location.questionId)}&version=${location.version}${location.messageId ? `&message=${encodeURIComponent(location.messageId)}` : ""}`;
    case "object":
      return `${lesson}?object=${encodeURIComponent(location.objectId)}${location.revision === undefined ? "" : `&rev=${location.revision}`}`;
    case "notebook":
      return `${lesson}?notebook=${encodeURIComponent(location.pageId)}${location.blockId ? `&block=${encodeURIComponent(location.blockId)}` : ""}`;
    case "card":
      return `/bank/${encodeURIComponent(location.cardId)}`;
  }
}

/** Open the exchange alongside the canvas as it was when the tutor composed the material. */
export function notebookSourceLink(lessonId: string, source: Pick<NotebookSource, "messageId" | "canvasSequence">): string {
  return `${searchLink({ kind: "message", lessonId, messageId: source.messageId })}&at=${source.canvasSequence}`;
}

export const HIT_LABEL: Record<SearchHitKind, string> = {
  lesson: "Lesson",
  message: "Chat",
  question: "Question",
  diagram: "Diagram",
  asset: "Photo",
  card: "Card",
  notebook: "Notebook",
};

/** Whether results match the filter (the host filters too; clients reuse this for counts). */
export function inFilter(kind: SearchHitKind, filter: SearchFilter): boolean {
  return filter === "all" || FILTER_OF[kind] === filter;
}

/** The no-match state keeps the query and offers it as a new question. */
export function noMatchText(query: string): string {
  return `Nothing in your library matches “${query.trim()}”.`;
}
