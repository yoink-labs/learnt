import type { CanvasObject } from "./canvas.ts";

import type { Question, Attempt } from "./questions.ts";

export interface ObjectReference {
  objectId: string;
  revision: number;
}

/** Passage offsets use the same UTF-16 indices as the browser selection and JS slice. */
export type SelectionReference =
  | ({ kind: "object" } & ObjectReference)
  | { kind: "passage"; messageId: string; start: number; end: number };

export type SelectionAttachment = SelectionReference & { preview: string };

const objectNames: Record<CanvasObject["kind"], string> = {
  text: "Note", rect: "Box", ellipse: "Circle", arrow: "Arrow", pen: "Pen stroke", ring: "GPS ring", mark: "Candidate mark",
};

export function selectionPreview(text: string): string {
  const compact = text.trim().replace(/\s+/gu, " ");
  const chars = [...compact];
  return chars.length > 180 ? chars.slice(0, 179).join("") + "…" : compact;
}

export function objectPreview(object: CanvasObject): string {
  const name = object.anchorId ? "Label" : objectNames[object.kind];
  return selectionPreview(`${name} · rev ${object.revision}${object.text.trim() ? ` · ${object.text}` : ""}`);
}

export interface TutorCanvasContext {
  exercise?: { question: Question; recentAttempts: Pick<Attempt, "id" | "number" | "selected" | "result" | "questionVersion">[] };
  selection: SelectionAttachment | null;
  selectedObject: CanvasObject | null;
  passage?: string;
  changes: CanvasObject[];
}
