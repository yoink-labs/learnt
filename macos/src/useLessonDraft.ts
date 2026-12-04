import { useEffect, useRef, useState } from 'react';
import { clearSentLessonDraft, type LessonDraft, type TranscriptAnchor } from '@learnt/protocol';
import type { HostConnection } from './host';

export const MAC_CLIENT = 'macos';
const drafts = new Map<string, LessonDraft>();

/** Wait for the Mac's debounced composer drafts to commit before a snapshot or switch. */
export async function saveLocalLessonDrafts(conn: HostConnection) {
  const prefix = `${conn.hostUrl}/`;
  await Promise.all([...drafts].filter(([key]) => key.startsWith(prefix)).map(([key, draft]) =>
    conn.api.saveReading(key.slice(prefix.length), { clientId: MAC_CLIENT, draft: draft.text, draftAt: draft.at })));
}

export function useLessonDraft(conn: HostConnection, lessonId: string) {
  const key = `${conn.hostUrl}/${lessonId}`;
  const current = useRef(drafts.get(key) ?? { text: '', at: 0 });
  const [draft, setDraft] = useState(current.current.text);

  const [initialAnchor, setInitialAnchor] = useState<TranscriptAnchor | null>();

  const store = (next: LessonDraft) => {
    drafts.set(key, next);
    current.current = next;
    setDraft(next.text);
  };

  useEffect(() => {
    let live = true;
    conn.api.reading(lessonId, MAC_CLIENT).then((reading) => {
      if (!live) return;
      setInitialAnchor(reading.anchorFromOtherClient ? null : reading.anchor);
      if (reading.draftAt > current.current.at) store({ text: reading.draft, at: reading.draftAt });
    }).catch(() => { if (live) setInitialAnchor(null); });
    return () => { live = false; };
  }, [conn, lessonId]);

  useEffect(() => {
    const save = () => {
      const { text, at } = current.current;
      if (at) void conn.api.saveReading(lessonId, { clientId: MAC_CLIENT, draft: text, draftAt: at }).catch(() => {});
    };
    const timer = setTimeout(save, 400);
    return () => { clearTimeout(timer); save(); };
  }, [conn, lessonId, draft]);

  return {
    draft, initialAnchor,
    savePlace: (anchor: TranscriptAnchor) => conn.api.saveReading(lessonId, {
      clientId: MAC_CLIENT, anchor, anchorAt: Date.now(), draft: current.current.text, draftAt: current.current.at,
    }),
    change: (text: string) => store({ text, at: Math.max(Date.now(), current.current.at + 1) }),
    revision: () => current.current.at,
    sent: (at: number) => {
      const cleared = clearSentLessonDraft(current.current, at);
      if (!cleared) return;
      store(cleared);
      void conn.api.saveReading(lessonId, { clientId: MAC_CLIENT, draft: cleared.text, draftAt: cleared.at }).catch(() => {});
    },
  };
}
