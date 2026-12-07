import type { CanvasObject, ObjectGeometry } from "./canvas.ts";
import type { CodeRun } from "./codeRuns.ts";

import type { AnswerCriteria, Attempt, Evidence, Question, QuestionSkill, SkillStatus, StatusBasis } from "./questions.ts";

export interface ObjectReference {
  objectId: string;
  revision: number;
}

/** Passage offsets use the same UTF-16 indices as the browser selection and JS slice. */
export type SelectionReference =
  | ({ kind: "object"; intent?: "transcribe" } & ObjectReference)
  | { kind: "passage"; messageId: string; start: number; end: number }
  | { kind: "code_run"; runId: string };

export type SelectionAttachment = SelectionReference & { preview: string };

/** Strip the UI-only preview before sending a selection reference to the host. */
export function selectionReference(attachment: SelectionAttachment | null): SelectionReference | undefined {
  if (!attachment) return;
  const { preview: _preview, ...reference } = attachment;
  return reference;
}

const objectNames: Record<CanvasObject["kind"], string> = {
  text: "Note", rect: "Box", ellipse: "Circle", arrow: "Arrow", pen: "Pen stroke", ring: "GPS ring", mark: "Candidate mark", image: "Photo", chess: "Chessboard",
};

export function selectionPreview(text: string): string {
  const compact = text.trim().replace(/\s+/gu, " ");
  const chars = [...compact];
  return chars.length > 180 ? chars.slice(0, 179).join("") + "…" : compact;
}

export function objectPreview(object: CanvasObject): string {
  const name = object.transcription ? `Transcription line ${object.transcription.line}` : object.anchorId ? "Label" : objectNames[object.kind];
  return selectionPreview(`${name} · rev ${object.revision}${object.text.trim() ? ` · ${object.text}` : ""}`);
}

export interface TutorVisualRegion {
  id: string;
  bounds: ObjectGeometry;
  objects: ObjectReference[];
}

export interface TutorCanvasContext {
  /**
   * The question the learner is on, with its recent submissions. S11 adds the
   * help seen before each submission, the question's other evidence (hints,
   * reveals, skips, clarifications, corrections), its status and every skill's
   * status ("unknown" until tested). Optional fields: older hosts omit them.
   */
  exercise?: {
    question: Question;
    gradingCriteria?: AnswerCriteria;
    recentAttempts: (Pick<Attempt, "id" | "number" | "answer" | "selected" | "result" | "questionVersion"> & Partial<Pick<Attempt, "assistance" | "revisionOf">>)[];
    evidence?: Evidence[];
    status?: StatusBasis;
    skills?: { skill: QuestionSkill; status: SkillStatus; questionIds: string[] }[];
  };
  attachments?: { name: string; page?: number }[];
  visualRegion?: TutorVisualRegion;
  selection: SelectionAttachment | null;
  selectedObject: CanvasObject | null;
  passage?: string;
  /** Exact saved attempt, including learner-authored source, tests and output. */
  codeRun?: CodeRun;
  changes: CanvasObject[];
}
