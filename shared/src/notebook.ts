import type { MessageAuthor } from "./host.ts";

export const NOTEBOOK_PAGE_LIMIT = 100;
export const NOTEBOOK_BLOCK_LIMIT = 40;
export const NOTEBOOK_TITLE_LIMIT = 160;
export const NOTEBOOK_PASSAGE_LIMIT = 8_000;
export const NOTEBOOK_DIAGRAM_OBJECT_LIMIT = 12;

export type NotebookBlockInput =
  | { id: string; kind: "passage"; text: string }
  | { id: string; kind: "diagram"; objectIds: string[] };

export interface NotebookSource {
  turnId: string;
  messageId: string;
  canvasSequence: number;
}

export type NotebookBlock = NotebookBlockInput & {
  createdBy: MessageAuthor;
  author: MessageAuthor;
  source: NotebookSource | null;
};

export interface NotebookPage {
  id: string;
  title: string;
  blocks: NotebookBlock[];
  revision: number;
  createdBy: MessageAuthor;
  author: MessageAuthor;
  source: NotebookSource | null;
  updatedAt: string;
}

export interface NotebookPassageHistory {
  versions: { revision: number; text: string; author: MessageAuthor }[];
  beforeRevision: number | null;
}

/** Omit expectedRevision for a new page. Blocks, when supplied, are the full ordered list. */
export interface ComposeNotebookCommand {
  commandId: string;
  kind: "notebook.compose";
  pageId: string;
  expectedRevision?: number;
  title?: string;
  blocks?: NotebookBlockInput[];
}

export interface ReorderNotebookCommand {
  commandId: string;
  kind: "notebook.reorder";
  pageId: string;
  direction: -1 | 1;
  expectedOrder: string[];
}

export interface UndoNotebookCommand {
  commandId: string;
  kind: "notebook.undo";
  pageId: string;
  expectedRevision: number;
}

export type NotebookCommand = ComposeNotebookCommand | ReorderNotebookCommand | UndoNotebookCommand;

export interface NotebookPageResult {
  pageId: string;
  /** Null when undo removes a tutor-created page. */
  page: NotebookPage | null;
}

export interface NotebookOrderResult {
  pageIds: string[];
}

export interface NotebookPosition {
  pageId: string;
  scrollTop: number;
}

export function notebookBlockInput(block: NotebookBlock): NotebookBlockInput {
  return block.kind === "passage"
    ? { id: block.id, kind: block.kind, text: block.text }
    : { id: block.id, kind: block.kind, objectIds: block.objectIds };
}

/** A diagram immediately after a passage is displayed alongside that passage. */
export function groupNotebookBlocks(blocks: NotebookBlock[]): NotebookBlock[][] {
  const groups: NotebookBlock[][] = [];
  for (const block of blocks) {
    const previous = groups.at(-1);
    if (block.kind === 'diagram' && previous?.length === 1 && previous[0]?.kind === 'passage') previous.push(block);
    else groups.push([block]);
  }
  return groups;
}

export function notebookEditChanges(page: NotebookPage, before: NotebookPage | null) {
  const previous = new Map(before?.blocks.map((block) => [block.id, block]));
  const changed = page.blocks.filter((block) => {
    const original = previous.get(block.id);
    return !original || JSON.stringify(notebookBlockInput(original)) !== JSON.stringify(notebookBlockInput(block));
  });
  const currentIds = new Set(page.blocks.map((block) => block.id));
  const removed = before?.blocks.filter((block) => !currentIds.has(block.id)) ?? [];
  const commonBefore = before?.blocks.filter((block) => currentIds.has(block.id)) ?? [];
  const reordered = page.blocks.filter((block) => previous.has(block.id))
    .some((block, index) => block.id !== commonBefore[index]?.id);
  return { changed, removed, reordered };
}

export function applyNotebookPage(pages: NotebookPage[], { page, pageId }: NotebookPageResult): NotebookPage[] {
  if (!page) return pages.filter((entry) => entry.id !== pageId);
  return pages.some((entry) => entry.id === pageId)
    ? pages.map((entry) => entry.id === pageId ? page : entry)
    : [...pages, page];
}

export function orderNotebookPages(pages: NotebookPage[], { pageIds }: NotebookOrderResult): NotebookPage[] {
  const byId = new Map(pages.map((page) => [page.id, page]));
  return pageIds.flatMap((id) => {
    const page = byId.get(id);
    return page ? [page] : [];
  });
}
