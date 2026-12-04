import { selectionPreview, WORLD_LIMIT, type KeepReplyCommand, type SelectionAttachment, type SelectionReference, type Viewport } from "@learnt/protocol";
import type { MessageTop } from "./resume.ts";

export function selectionReference(attachment: SelectionAttachment | null): SelectionReference | undefined {
  if (!attachment) return;
  const { preview: _preview, ...reference } = attachment;
  return reference;
}

export function quotedPassage(messageId: string, text: string, start: number, end: number): SelectionAttachment | null {
  const preview = selectionPreview(text.slice(start, end));
  return preview && start >= 0 && end <= text.length ? { kind: "passage", messageId, start, end, preview } : null;
}

/** The typesetter displays an escaped dollar as one character. Source offsets include the escape. */
export function replyTextSourceOffset(source: string, displayed: string, offset: number): number {
  if (source === displayed) return offset;
  let at = 0;
  for (let i = 0; i < offset; i++) {
    if (displayed[i] === "$" && source[at] === "\\" && source[at + 1] === "$") at++;
    at++;
  }
  return at;
}

/** A rendered equation is selected as one source expression, including its delimiters. */
export function replySelectionRange(root: HTMLElement, range: Range, source: string): { start: number; end: number } {
  const boundary = (container: Node, offset: number, end: boolean): number => {
    if (container === root) {
      const next = root.childNodes[offset] as HTMLElement | undefined;
      return next?.dataset.sourceStart === undefined ? source.length : Number(next.dataset.sourceStart);
    }
    const element = container.nodeType === Node.ELEMENT_NODE ? container as HTMLElement : container.parentElement;
    const segment = element?.closest<HTMLElement>("[data-source-start]");
    if (!segment) return 0;
    const start = Number(segment.dataset.sourceStart);
    const stop = Number(segment.dataset.sourceEnd);
    if (segment.dataset.sourceKind !== "text") return end ? stop : start;
    const prefix = range.cloneRange();
    prefix.selectNodeContents(segment);
    prefix.setEnd(container, offset);
    return start + replyTextSourceOffset(source.slice(start, stop), segment.textContent ?? "", prefix.toString().length);
  };
  return {
    start: boundary(range.startContainer, range.startOffset, false),
    end: boundary(range.endContainer, range.endOffset, true),
  };
}

export function keepReplyCommand(messageId: string, commandId: string, viewport: Viewport): KeepReplyCommand {
  const clamp = (value: number) => Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, value));
  return {
    kind: "canvas.keep_reply",
    messageId,
    commandId,
    x: clamp(viewport.x + 150 / viewport.zoom),
    y: clamp(viewport.y + 220 / viewport.zoom),
  };
}

export function exchangeTop(messages: MessageTop[], messageId: string): number | undefined {
  const found = messages.find((message) => message.id === messageId);
  return found && Math.max(0, found.top - 12);
}
