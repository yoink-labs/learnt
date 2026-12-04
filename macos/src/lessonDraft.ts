export type LessonDraft = { text: string; at: number };

export function clearSentLessonDraft(current: LessonDraft, sentAt: number): LessonDraft | null {
  if (current.at !== sentAt) return null;
  return { text: '', at: Math.max(Date.now(), sentAt + 1) };
}
