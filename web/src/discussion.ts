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

export function keepReplyCommand(messageId: string, commandId: string, viewport: Viewport): KeepReplyCommand {
  return {
    kind: "canvas.keep_reply",
    messageId,
    commandId,
    x: Math.min(WORLD_LIMIT, viewport.x + 150 / viewport.zoom),
    y: Math.min(WORLD_LIMIT, viewport.y + 220 / viewport.zoom),
  };
}

export function exchangeTop(messages: MessageTop[], messageId: string): number | undefined {
  const found = messages.find((message) => message.id === messageId);
  return found && Math.max(0, found.top - 12);
}
