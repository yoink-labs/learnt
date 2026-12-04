import {
  API_PREFIX,
  type ApiError,
  type CommandReceipt,
  type ContinuePreview,
  type CreateLessonResult,
  type EquationMatch,
  type Lesson,
  type LessonCommand,
  type LessonSnapshot,
  type Readiness,
  type ReadingState,
  type ReadingUpdate,
  type SessionInfo,
} from "@learnt/protocol";

const API = API_PREFIX;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      credentials: "same-origin",
      ...init,
      headers: { "content-type": "application/json", ...init?.headers },
    });
  } catch {
    throw new HttpError(0, "network", "Can't reach the learnt host.");
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiError | null;
    throw new HttpError(res.status, body?.error.code ?? "http_error", body?.error.message ?? res.statusText);
  }
  try {
    return (await res.json()) as T;
  } catch {
    // The host may already have committed, even if the receipt body was cut off.
    throw new HttpError(0, "network", "Could not read the host response.");
  }
}

export interface TutorInfo {
  adapter: string;
  readiness: Readiness;
  models: { id: string; label: string; provider: string; demo: boolean }[];
}

export const newCommandId = (): string => `cmd_${crypto.randomUUID()}`;

export const api = {
  session: () => call<SessionInfo>("/session"),
  tutor: () => call<TutorInfo>("/tutor"),
  lessons: () => call<{ lessons: Lesson[] }>("/lessons"),
  createLesson: (title: string, commandId = newCommandId()) =>
    call<CommandReceipt<CreateLessonResult>>("/lessons", {
      method: "POST",
      body: JSON.stringify({ commandId, title }),
    }),
  continuePreview: (client: string) => call<ContinuePreview>(`/continue?client=${encodeURIComponent(client)}`),
  reading: (lessonId: string, client: string) =>
    call<ReadingState>(`/lessons/${encodeURIComponent(lessonId)}/reading?client=${encodeURIComponent(client)}`),
  /** keepalive lets the save finish while the tab closes. */
  saveReading: (lessonId: string, update: ReadingUpdate, opts: { keepalive?: boolean } = {}) =>
    call<ReadingState>(`/lessons/${encodeURIComponent(lessonId)}/reading`, {
      method: "PUT",
      body: JSON.stringify(update),
      keepalive: opts.keepalive ?? false,
    }),
  equations: (lessonId: string, query: string) =>
    call<{ matches: EquationMatch[] }>(`/lessons/${encodeURIComponent(lessonId)}/equations?q=${encodeURIComponent(query)}`),
  snapshot: (lessonId: string) => call<LessonSnapshot>(`/lessons/${encodeURIComponent(lessonId)}/snapshot`),
  command: <R>(lessonId: string, command: LessonCommand) =>
    call<CommandReceipt<R>>(`/lessons/${encodeURIComponent(lessonId)}/commands`, {
      method: "POST",
      body: JSON.stringify(command),
    }),
};

export function eventsUrl(): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}${API}/events`;
}

/** Title for a lesson started from a question: first line, trimmed to a readable length. */
export function titleFromQuestion(question: string, max = 80): string {
  const line = question.trim().split(/\n/)[0]?.replace(/\s+/g, " ").trim() ?? "";
  if (line.length <= max) return line || "Untitled lesson";
  const cut = line.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${space > max * 0.6 ? cut.slice(0, space) : cut}…`;
}

export function relativeTime(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? "yesterday" : `${d} days ago`;
}
