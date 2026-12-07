import type { Message } from "./host.ts";

/** Short excerpts from the tutor reply that explained a term. */
export interface GlossaryTerm {
  term: string;
  definition: string;
  example: string;
}

export const GLOSSARY_TERMS_PER_REPLY = 12;
export const GLOSSARY_TERM_LENGTH = 120;
export const GLOSSARY_EXCERPT_LENGTH = 500;
export interface GlossaryExchange {
  lessonId: string;
  messageId: string;
  terms: GlossaryTerm[];
}

export function glossaryExchanges(messages: Message[]): GlossaryExchange[] {
  return messages.flatMap(({ id, lessonId, glossary }) => glossary?.length
    ? [{ lessonId, messageId: id, terms: glossary }]
    : []);
}
