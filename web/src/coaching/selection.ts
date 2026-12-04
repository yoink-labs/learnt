import { changedSpan } from "@learnt/protocol";

/** Keep the selected text and cursor in place around a remotely applied spelling fix or Undo. */
export function preserveWorkSelection(before: string, after: string, selection: { start: number; end: number }) {
  const { start, end, nextEnd } = changedSpan(before, after);
  const move = (offset: number, includeInsertion = false) => {
    if (offset < start) return offset;
    if (offset === start && includeInsertion) return offset;
    if (offset >= end) return offset + nextEnd - end;
    return Math.min(offset, nextEnd);
  };
  const hasSelection = selection.start !== selection.end;
  return { start: move(selection.start, hasSelection), end: move(selection.end) };
}
