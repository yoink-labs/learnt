import { useEffect, useRef, useState } from 'react';
import { clearSentLessonDraft, type LessonDraft, type TranscriptAnchor } from '@learnt/protocol';
import type { HostConnection } from './host';

export const MAC_CLIENT = 'macos';
const drafts = new Map<string, LessonDraft>();
const pendingDrafts = new Map<string, LessonDraft>();

async function savePendingDraft(conn: HostConnection, lessonId: string, key: string) {
  const draft = pendingDrafts.get(key);
  if (!draft) return;
  await conn.api.saveReading(lessonId, { clientId: MAC_CLIENT, draft: draft.text, draftAt: draft.at });
  if (pendingDrafts.get(key) === draft) pendingDrafts.delete(key);
}

/** Wait for the Mac's debounced composer drafts to commit before a snapshot or switch. */
export async function saveLocalLessonDrafts(conn: HostConnection) {
  const prefix = `${conn.recentLibrary?.fingerprint ?? conn.hostUrl}/`;
  await Promise.all([...pendingDrafts.keys()].filter((key) => key.startsWith(prefix)).map((key) =>
    savePendingDraft(conn, key.slice(prefix.length), key)));
}

export function useLessonDraft(conn: HostConnection, lessonId: string) {
  const key = `${conn.recentLibrary?.fingerprint ?? conn.hostUrl}/${lessonId}`;
  const current = useRef(drafts.get(key) ?? { text: '', at: 0 });
  const [draft, setDraft] = useState(current.current.text);

  const [initialAnchor, setInitialAnchor] = useState<TranscriptAnchor | null>();

  const store = (next: LessonDraft, needsSave = false) => {
    drafts.set(key, next);
    if (needsSave) pendingDrafts.set(key, next);
    else pendingDrafts.delete(key);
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
    const save = () => { void savePendingDraft(conn, lessonId, key).catch(() => {}); };
    const timer = setTimeout(save, 400);
    return () => { clearTimeout(timer); save(); };
  }, [conn, lessonId, key, draft]);

  return {
    draft, initialAnchor,
    savePlace: (anchor: TranscriptAnchor) => conn.api.saveReading(lessonId, {
      clientId: MAC_CLIENT, anchor, anchorAt: Date.now(), draft: current.current.text, draftAt: current.current.at,
    }),
    change: (text: string) => store({ text, at: Math.max(Date.now(), current.current.at + 1) }, true),
    revision: () => current.current.at,
    sent: (at: number) => {
      const cleared = clearSentLessonDraft(current.current, at);
      if (!cleared) return;
      store(cleared, true);
      void savePendingDraft(conn, lessonId, key).catch(() => {});
    },
  };
}
