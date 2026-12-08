import { searchLink } from "./search.ts";

/** An address in the library. A selection narrows a message to UTF-16 offsets. */
export type ConceptSource =
  | { kind: "message"; lessonId: string; messageId: string; range?: { start: number; end: number } }
  | { kind: "photo"; lessonId: string; objectId: string }
  | { kind: "object"; lessonId: string; objectId: string; revision: number }
  | { kind: "notebook"; lessonId: string; pageId: string; blockId: string; revision: number };

export interface ConceptEvidence {
  source: ConceptSource;
  lessonTitle: string;
  quote: string;
  /** The saved quote remains visible when its live location is unavailable. */
  available: boolean;
}

/** One saved appearance used in a tutor reply. */
export interface ConceptCitation extends Omit<ConceptEvidence, "available"> {
  name: string;
}

export const CONCEPT_RELATIONS = ["builds on", "explains", "applies", "contrasts with", "illustrates", "relates to"] as const;
export type ConceptRelation = (typeof CONCEPT_RELATIONS)[number];

export interface ConceptNode {
  id: string;
  name: string;
  referenceCount: number;
  appearances: ConceptEvidence[];
}

export interface ConceptConnection {
  id: string;
  from: string;
  to: string;
  relation: ConceptRelation;
  explanation: string;
  model: string;
  source: ConceptEvidence;
  target: ConceptEvidence;
}

export interface ConceptGraph {
  concepts: ConceptNode[];
  connections: ConceptConnection[];
}

export interface ConnectConcepts {
  commandId: string;
  source: ConceptSource;
  target: ConceptSource;
  /** An existing concept when continuing from an appearance on the map. */
  fromConceptId?: string;
}

/** Count each address once per concept. A move or revision does not create another appearance. */
export function conceptSourceKey(source: ConceptSource): string {
  if (source.kind === "notebook") return JSON.stringify([source.kind, source.lessonId, source.pageId, source.blockId]);
  return source.kind === "message"
    ? JSON.stringify([source.kind, source.lessonId, source.messageId])
    : JSON.stringify([source.kind, source.lessonId, source.objectId]);
}

export function conceptSourceLink(source: ConceptSource): string {
  if (source.kind === "notebook") return searchLink(source);
  if (source.kind === "photo") return searchLink({ ...source, kind: "object" });
  const lesson = `/lessons/${encodeURIComponent(source.lessonId)}`;
  if (source.kind === "object") return `${lesson}?object=${encodeURIComponent(source.objectId)}&rev=${source.revision}&citation=1`;
  const range = source.range ? `&start=${source.range.start}&end=${source.range.end}` : "";
  return `${lesson}?message=${encodeURIComponent(source.messageId)}${range}`;
}

export function conceptPath(id: string): string {
  return `/concepts/${encodeURIComponent(id)}`;
}

/** Only the two locations chosen by the learner are sent to the connection model. */
export interface ConceptComparison {
  source: string;
  target: string;
  fromConcept?: string;
}

export interface ConceptInference {
  sourceConcept: string;
  targetConcept: string;
  relation: ConceptRelation;
  explanation: string;
  sourceQuote: string;
  targetQuote: string;
}
