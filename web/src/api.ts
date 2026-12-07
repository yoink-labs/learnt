import { API_PREFIX, createHostApi } from "@learnt/protocol";

export { HttpError, newCommandId, type TutorInfo } from "@learnt/protocol";

/** The host API on this origin, authenticated by the session cookie (shared/src/client.ts). */
export const api = createHostApi({ credentials: "same-origin" });

export function libraryApi(library: string | undefined) {
  return library ? createHostApi({ credentials: "same-origin", headers: () => ({ "x-learnt-library": library }) }) : api;
}

export const assetUrl = (hash: string, preview = false) => API_PREFIX + "/assets/" + encodeURIComponent(hash) + (preview ? "?preview=1" : "");

export function eventsUrl(): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}${API_PREFIX}/events`;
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

/**
 * Start a lesson from a question: create it, then send the question. The IDs
 * stay the same across a retry, so a retried start never makes two lessons.
 */
export async function startLesson(text: string, ids: { lesson: string; message: string }): Promise<string> {
  const created = await api.createLesson(titleFromQuestion(text), ids.lesson);
  await api.command(created.lessonId, { commandId: ids.message, kind: "message.send", text });
  return created.lessonId;
}
