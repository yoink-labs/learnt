import { useEffect, useRef, useState } from 'react';
import { clearSentLessonDraft, normalizeDraftSelection, sameDraftSelection, type DraftSelection, type LessonDraft, type TranscriptAnchor } from '@learnt/protocol';
import type { HostConnection } from './host';

export const MAC_CLIENT = 'macos';
const drafts = new Map<string, LessonDraft>();
const draftListeners = new Map<string, Set<(draft: LessonDraft) => void>>();
const pendingDrafts = new Map<string, LessonDraft>();

const draftUpdate = (draft: LessonDraft) => ({
  clientId: MAC_CLIENT, draft: draft.text, draftAt: draft.at,
  ...(draft.selection ? { draftSelection: draft.selection } : {}),
});

async function savePendingDraft(conn: HostConnection, lessonId: string, key: string) {
  const draft = pendingDrafts.get(key);
  if (!draft) return;
  await conn.api.saveReading(lessonId, draftUpdate(draft));
  if (pendingDrafts.get(key) === draft) pendingDrafts.delete(key);
}

/** Wait for the Mac's debounced composer drafts to commit before a snapshot or switch. */
export async function saveLocalLessonDrafts(conn: HostConnection) {
  const prefix = `${conn.recentLibrary?.fingerprint ?? conn.hostUrl}/`;
  await Promise.all([...pendingDrafts.keys()].filter((key) => key.startsWith(prefix)).map((key) =>
    savePendingDraft(conn, key.slice(prefix.length), key)));
}

export function useLessonDraft(conn: HostConnection, lessonId: string, connected: boolean) {
  const key = `${conn.recentLibrary?.fingerprint ?? conn.hostUrl}/${lessonId}`;
  const current = useRef(drafts.get(key) ?? { text: '', at: 0 });
  const [draft, setDraft] = useState(current.current);
  const [selectionOverride, setSelectionOverride] = useState(() => current.current.selection ?? undefined);
  const selection = useRef<DraftSelection | null>(current.current.selection ?? null);

  const [initialAnchor, setInitialAnchor] = useState<TranscriptAnchor | null>();

  const store = (next: LessonDraft, needsSave = false) => {
    drafts.set(key, next);
    if (needsSave) pendingDrafts.set(key, next);
    else pendingDrafts.delete(key);
    current.current = next;
    setDraft(next);
    draftListeners.get(key)?.forEach((receive) => receive(next));
  };

  useEffect(() => {
    const listeners = draftListeners.get(key) ?? new Set<(draft: LessonDraft) => void>();
    const receive = (next: LessonDraft) => {
      if (current.current === next) return;
      current.current = next;
      selection.current = next.selection ?? null;
      setSelectionOverride(next.selection ?? { start: next.text.length, end: next.text.length });
      setDraft(next);
    };
    listeners.add(receive);
    draftListeners.set(key, listeners);
    return () => {
      listeners.delete(receive);
      if (!listeners.size) draftListeners.delete(key);
    };
  }, [key]);

  useEffect(() => {
    let live = true;
    const requested = current.current;
    conn.api.reading(lessonId, MAC_CLIENT).then((reading) => {
      if (!live) return;
      setInitialAnchor(reading.anchorFromOtherClient ? null : reading.anchor);
      const previous = current.current;
      if (reading.draftAt < previous.at || (requested !== previous && reading.draftAt === previous.at)) return;
      const matching = reading.draftAt === previous.at && reading.draft === previous.text;
      const range = normalizeDraftSelection(reading.draft,
        matching && reading.draftSelection === undefined ? previous.selection : reading.draftSelection);
      if (matching && sameDraftSelection(previous.selection, range)) return;
      selection.current = range;
      setSelectionOverride(range ?? { start: reading.draft.length, end: reading.draft.length });
      store({ text: reading.draft, at: reading.draftAt, selection: range });
    }).catch(() => { if (live) setInitialAnchor(null); });
    return () => { live = false; };
  }, [conn, lessonId]);

  useEffect(() => {
    const save = () => { void savePendingDraft(conn, lessonId, key).catch(() => {}); };
    const timer = setTimeout(save, 400);
    return () => clearTimeout(timer);
  }, [conn, lessonId, key, draft, connected]);
  useEffect(() => () => { void savePendingDraft(conn, lessonId, key).catch(() => {}); }, [conn, lessonId, key]);

  const change = (text: string, range: DraftSelection | null) => {
    selection.current = normalizeDraftSelection(text, range);
    store({ text, selection: selection.current, at: Math.max(Date.now(), current.current.at + 1) }, true);
  };

  return {
    draft: draft.text, initialAnchor, selection, selectionOverride,
    savePlace: (anchor: TranscriptAnchor) => conn.api.saveReading(lessonId, {
      ...draftUpdate(current.current), anchor, anchorAt: Date.now(),
    }),
    change: (text: string) => {
      const caret = { start: text.length, end: text.length };
      setSelectionOverride(caret);
      change(text, caret);
    },
    edit: (text: string) => {
      setSelectionOverride(undefined);
      // A native edit such as Forward Delete can change the text without moving the caret.
      const previous = current.current.text;
      const afterSelection = previous.length - (selection.current?.end ?? previous.length);
      let suffix = 0;
      while (suffix < afterSelection && suffix < text.length &&
        previous[previous.length - 1 - suffix] === text[text.length - 1 - suffix]) suffix++;
      const caret = text.length - suffix;
      change(text, { start: caret, end: caret });
    },
    select: (range: DraftSelection, save: boolean) => {
      setSelectionOverride(undefined);
      const next = normalizeDraftSelection(current.current.text, range);
      selection.current = next;
      if (save && !sameDraftSelection(current.current.selection, next)) change(current.current.text, next);
    },
    revision: () => current.current.at,
    sent: (at: number, forwarded = false) => {
      if (drafts.get(key)?.at !== at) return;
      const cleared = clearSentLessonDraft(current.current, at);
      if (!cleared) return;
      selection.current = null;
      setSelectionOverride(undefined);
      // The native send transaction already cleared this exact revision on the host.
      // A forwarded attachment used the Web client ID, so its native copy still needs saving.
      store(forwarded ? cleared : { text: '', at }, forwarded);
      if (forwarded) void savePendingDraft(conn, lessonId, key).catch(() => {});
    },
  };
}
