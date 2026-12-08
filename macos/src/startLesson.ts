import type { HostApi } from '@learnt/protocol';

/** Keep both IDs across a retry of the same question. */
export async function startLesson(api: HostApi, text: string, ids: { lesson: string; message: string }) {
  const title = text.length > 80 ? `${text.slice(0, 79)}…` : text;
  const { lessonId } = await api.createLesson(title, ids.lesson);
  await api.command(lessonId, { commandId: ids.message, kind: 'message.send', text });
  return lessonId;
}
