import { notebookBlockInput, type NotebookBlock, type NotebookPage, type NotebookPosition } from "@learnt/protocol";

export function pageForObject(pages: readonly NotebookPage[], id: string): NotebookPage[] {
  return pages.filter((page) => page.blocks.some((block) => block.kind === "diagram" && block.objectIds.includes(id)));
}

export function groupBlocks(blocks: NotebookBlock[]): NotebookBlock[][] {
  const groups: NotebookBlock[][] = [];
  for (const block of blocks) {
    const previous = groups.at(-1);
    if (block.kind === "diagram" && previous?.length === 1 && previous[0]?.kind === "passage") previous.push(block);
    else groups.push([block]);
  }
  return groups;
}

export type PassageDraft =
  | { kind: "title"; pageId: string; base: string; text: string }
  | { kind: "passage"; pageId: string; id: string; base: string | null; text: string };

export function currentPassage(page: NotebookPage, draft: PassageDraft): string | null {
  if (draft.kind === "title") return page.title;
  const block = page.blocks.find((entry) => entry.id === draft.id);
  return block?.kind === "passage" ? block.text : null;
}

/** Build a narrow edit on the latest page. Unrelated changes are carried forward. */
export function passagePatch(page: NotebookPage, draft: PassageDraft) {
  if (draft.kind === "title") return { title: draft.text.trim() };
  const block = { kind: "passage" as const, id: draft.id, text: draft.text };
  const blocks = page.blocks.map((entry) => entry.id === draft.id ? block : notebookBlockInput(entry));
  if (!page.blocks.some((entry) => entry.id === draft.id)) blocks.push(block);
  return { blocks };
}

export function decodePosition(raw: string | null): NotebookPosition | null {
  try {
    const pos = JSON.parse(raw ?? "null") as NotebookPosition | null;
    return pos && typeof pos.pageId === "string" && Number.isSafeInteger(pos.scrollTop) && pos.scrollTop >= 0 ? pos : null;
  } catch {
    return null;
  }
}
