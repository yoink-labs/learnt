/** Home's text rules, the same as web (web/src/api.ts, web/src/resume.ts). */
import { plainProse } from '@learnt/protocol/markdown';
import type { ContinuePreview } from '@learnt/protocol';

function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${space > max * 0.6 ? cut.slice(0, space) : cut}…`;
}

export function titleFromQuestion(question: string, max = 80): string {
  const line = question.trim().split(/\n/)[0]?.replace(/\s+/g, ' ').trim() ?? '';
  return line ? shorten(line, max) : 'Untitled lesson';
}

export const snippet = (text: string, max = 160) => shorten(text.replace(/\s+/g, ' ').trim(), max);

export function relativeTime(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export interface ContinueCard {
  lessonId: string;
  title: string;
  asked: string | null;
  answer: string | null;
  note: string | null;
  draft: string | null;
  lastActivityAt: string | null;
}

export function continueCard(p: ContinuePreview): ContinueCard | null {
  if (!p.lesson) return null;
  const note =
    p.lastTurnStatus === 'interrupted'
      ? 'The last reply was cut off — Retry is waiting.'
      : p.lastTurnStatus === 'failed'
        ? 'The last reply failed — Retry is waiting.'
        : p.lastTurnStatus === 'streaming'
          ? 'The tutor is replying.'
          : null;
  return {
    lessonId: p.lesson.id,
    title: p.lesson.title,
    asked: p.lastLearner ? snippet(p.lastLearner.text, 140) : null,
    answer: p.lastTutor ? snippet(plainProse(p.lastTutor.text), 220) : null,
    note,
    draft: p.draft.trim() ? snippet(p.draft, 120) : null,
    lastActivityAt: p.lastActivityAt,
  };
}
