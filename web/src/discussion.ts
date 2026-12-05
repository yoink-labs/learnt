import { selectionPreview, WORLD_LIMIT, type KeepReplyCommand, type SelectionAttachment, type SelectionReference, type Viewport } from "@learnt/protocol";
import type { MessageTop } from "./resume.ts";

export function selectionReference(attachment: SelectionAttachment | null): SelectionReference | undefined {
  if (!attachment) return;
  const { preview: _preview, ...reference } = attachment;
  return reference;
}

export function quotedPassage(messageId: string, text: string, start: number, end: number, displayed = text.slice(start, end)): SelectionAttachment | null {
  const preview = selectionPreview(displayed);
  return preview && start >= 0 && end > start && end <= text.length ? { kind: "passage", messageId, start, end, preview } : null;
}

/** Map a visible text offset through Markdown escapes and character references. */
export function replyTextSourceOffset(source: string, displayed: string, offset: number): number {
  if (source === displayed) return offset;
  if (offset === 0) return 0;
  if (offset >= displayed.length) return source.length;
  let at = 0;
  for (let i = 0; i < offset && at < source.length;) {
    if (source[at] === "\\" && source[at + 1] === displayed[i]) at++;
    const reference = source[at] === "&" && /^&(?:#[0-9]{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/i.exec(source.slice(at));
    if (reference && typeof DOMParser !== "undefined") {
      const decoded = new DOMParser().parseFromString(reference[0], "text/html").body.textContent ?? "";
      if (decoded !== reference[0] && displayed.startsWith(decoded, i)) {
        at += reference[0].length;
        i += decoded.length;
        continue;
      }
    }
    if (source[at] === "\r" && source[at + 1] === "\n" && displayed[i] === "\n") at++;
    at++;
    i++;
  }
  return at;
}

/** Use stored source runs, including atomic equations and code, for passage attachments. */
export function replySelectionRange(root: HTMLElement, range: Range, source: string): { start: number; end: number } {
  const boundary = (container: Node, offset: number, end: boolean): number => {
    const element = container.nodeType === Node.ELEMENT_NODE ? container as HTMLElement : container.parentElement;
    const segment = element?.closest<HTMLElement>("[data-source-start]");
    if (!segment) {
      let previous = 0;
      for (const run of root.querySelectorAll<HTMLElement>("[data-source-start]")) {
        const contents = range.cloneRange();
        contents.selectNodeContents(run);
        if (contents.comparePoint(container, offset) <= 0) return end ? previous : Number(run.dataset.sourceStart);
        previous = Number(run.dataset.sourceEnd);
      }
      return end ? previous : source.length;
    }
    const start = Number(segment.dataset.sourceStart);
    const stop = Number(segment.dataset.sourceEnd);
    if (segment.dataset.sourceKind !== "text") return end ? stop : start;
    const prefix = range.cloneRange();
    prefix.selectNodeContents(segment);
    prefix.setEnd(container, offset);
    const visibleOffset = prefix.toString().length;
    const displayed = segment.textContent ?? "";
    // Browsers can anchor a boundary in the adjacent run, across Markdown delimiters.
    if ((!end && visibleOffset === displayed.length) || (end && visibleOffset === 0)) {
      const runs = Array.from(root.querySelectorAll<HTMLElement>("[data-source-start]"));
      const adjacent = runs[runs.indexOf(segment) + (end ? -1 : 1)];
      if (adjacent) return Number(end ? adjacent.dataset.sourceEnd : adjacent.dataset.sourceStart);
    }
    return start + replyTextSourceOffset(source.slice(start, stop), displayed, visibleOffset);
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
