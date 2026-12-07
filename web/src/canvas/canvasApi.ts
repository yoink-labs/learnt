import { clientId as sharedClientId } from "../resume.ts";
/** Canvas calls to the host. Object commands need the 409 body (`current`), so they don't go through api.command. */
import {
  API_PREFIX,
  type ApiError,
  type Attempt,
  type Question,
  type CanvasAtSequence,
  type CanvasHistory,
  type TutorUndoPreview,
  type CanvasObject,
  type CommandReceipt,
  type HistoryCommand,
  type HistoryCommandResult,
  type LessonQuestions,
  type QuestionDraft,
  type RecordEvidenceCommand,
  type RecordEvidenceResult,
  type SubmitAnswerCommand,
  type SubmitAnswerResult,
  type ObjectCommand,
  type ObjectCommandResult,
  type SaveViewStateRequest,
  type ViewState,
} from "@learnt/protocol";
import { HttpError } from "../api.ts";

/** The host rejected an edit as stale (or the object's deleted state changed); `current` is its latest object. */
export class ConflictError extends HttpError {
  constructor(
    code: string,
    message: string,
    override readonly current: CanvasObject,
  ) {
    super(409, code, message);
  }
}

const lessonPath = (lessonId: string) => `${API_PREFIX}/lessons/${encodeURIComponent(lessonId)}`;

async function send<T>(url: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin", ...init, headers: { "content-type": "application/json", ...init.headers } });
  } catch {
    throw new HttpError(0, "network", "Can't reach the learnt host.");
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiError | null;
    const err = body?.error;
    if (res.status === 409 && err?.current) throw new ConflictError(err.code, err.message, err.current);
    throw new HttpError(res.status, err?.code ?? "http_error", err?.message ?? res.statusText);
  }
  return (await res.json()) as T;
}

export const canvasApi = {
  command: (lessonId: string, command: ObjectCommand) =>
    send<CommandReceipt<ObjectCommandResult>>(`${lessonPath(lessonId)}/commands`, { method: "POST", body: JSON.stringify(command) }),
  historyCommand: (lessonId: string, command: HistoryCommand) =>
    send<CommandReceipt<HistoryCommandResult>>(`${lessonPath(lessonId)}/commands`, { method: "POST", body: JSON.stringify(command) }),
  attempt: (lessonId: string, id: string) =>
    send<{ attempt: Attempt; question: Question; objects: CanvasObject[] }>(`${lessonPath(lessonId)}/attempts/${encodeURIComponent(id)}`, { method: "GET" }),
  questions: (lessonId: string) => send<LessonQuestions>(`${lessonPath(lessonId)}/questions`, { method: "GET" }),
  submitAnswer: (lessonId: string, command: SubmitAnswerCommand) =>
    send<CommandReceipt<SubmitAnswerResult>>(`${lessonPath(lessonId)}/commands`, { method: "POST", body: JSON.stringify(command) }),
  recordEvidence: (lessonId: string, command: RecordEvidenceCommand) =>
    send<CommandReceipt<RecordEvidenceResult>>(`${lessonPath(lessonId)}/commands`, { method: "POST", body: JSON.stringify(command) }),
  saveQuestionDraft: (lessonId: string, questionId: string, text: string) =>
    send<{ draft: QuestionDraft | null }>(`${lessonPath(lessonId)}/questions/${encodeURIComponent(questionId)}/draft`, {
      method: "PUT",
      body: JSON.stringify({ text }),
    }),
  history: (lessonId: string) => send<CanvasHistory>(`${lessonPath(lessonId)}/history`, { method: "GET" }),
  tutorUndoPreview: (lessonId: string, gestureId: string) =>
    send<TutorUndoPreview>(`${lessonPath(lessonId)}/history/tutor-undo?gestureId=${encodeURIComponent(gestureId)}`, { method: "GET" }),
  canvasAt: (lessonId: string, sequence: number) =>
    send<CanvasAtSequence>(`${lessonPath(lessonId)}/canvas?atSequence=${sequence}`, { method: "GET" }),
  view: (lessonId: string, clientId: string, resume: string, library?: string) =>
    send<{ view: ViewState | null }>(`${lessonPath(lessonId)}/views/${encodeURIComponent(clientId)}?resume=${encodeURIComponent(resume)}`, {
      method: "GET",
      headers: library ? { "x-learnt-library": library } : undefined,
    }),
  saveView: (lessonId: string, clientId: string, body: SaveViewStateRequest, keepalive = false, library?: string) =>
    send<{ view: ViewState }>(`${lessonPath(lessonId)}/views/${encodeURIComponent(clientId)}`, {
      method: "PUT",
      body: JSON.stringify(body),
      keepalive,
      headers: library ? { "x-learnt-library": library } : undefined,
    }),
};

/** The browser profile ID also identifies saved canvas positions from older clients. */
export function clientId(storage: Pick<Storage, "getItem" | "setItem"> = localStorage): string {
  return sharedClientId(storage);
}
