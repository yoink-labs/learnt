import { useEffect, useMemo, useRef, useState } from "react";
import type { DraftSelection, TranscriptAnchor } from "@learnt/protocol";
import { libraryApi } from "./api.ts";
import { clientId, DraftKeeper, sameAnchor, type KeyValueStore } from "./resume.ts";

function localStore(): KeyValueStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** This browser's client ID for per-client view state. */
export const CLIENT_ID = clientId(localStore());

export interface Restored {
  draft: string;
  selection: DraftSelection | null;
  anchor: TranscriptAnchor | null;
}

const ANCHOR_DELAY_MS = 300;

/**
 * Saved draft and reading position for one lesson in this browser. `restored`
 * is null until the host answered (or failed: then the local draft and the end
 * of the transcript). Saves are flushed when the tab hides or closes.
 */
export function useResume(lessonId: string, library?: string) {
  const api = useMemo(() => libraryApi(library), [library]);
  const [restored, setRestored] = useState<Restored | null>(null);
  const keeper = useMemo(
    () =>
      new DraftKeeper({
        lessonId: `${library ?? "legacy"}:${lessonId}`,
        clientId: CLIENT_ID,
        storage: localStore(),
        // Storage events only reach other documents. A receipt can arrive after
        // this tab has unmounted and reopened the same lesson.
        onSent: (key) => window.dispatchEvent(new StorageEvent("storage", { key })),
        save: (update, opts) => api.saveReading(lessonId, update, opts),
      }),
    [lessonId, library],
  );
  const anchor = useRef<{ saved: TranscriptAnchor | null; pending: TranscriptAnchor | null; at: number; timer: ReturnType<typeof setTimeout> | null }>({
    saved: null,
    pending: null,
    at: 0,
    timer: null,
  });

  const anchorKey = `learnt:anchor:${library ?? "legacy"}:${lessonId}`;
  useEffect(() => {
    let cached: { anchor: TranscriptAnchor; at: number } | null = null;
    try {
      cached = JSON.parse(sessionStorage.getItem(anchorKey) ?? "null");
    } catch { /* host copy is still available */ }
    let live = true;
    const a = anchor.current;
    a.saved = null;
    a.pending = null;
    setRestored(null);
    api.reading(lessonId, CLIENT_ID).then(
      (r) => {
        if (!live) return;
        // Each open window retains its own reading position, including a scroll
        // just before a crash. The host supplies the fallback for a new window.
        a.saved = cached?.anchor ?? r.anchor;
        if (cached && cached.at > r.anchorAt) {
          api.saveReading(lessonId, { clientId: CLIENT_ID, anchor: cached.anchor, anchorAt: cached.at }).catch(() => {});
        }
        a.at = Math.max(a.at, r.anchorAt, cached?.at ?? 0);
        setRestored({ draft: keeper.restore(r), selection: keeper.selection, anchor: a.saved });
      },
      () => live && setRestored({ draft: keeper.restore(null), selection: keeper.selection, anchor: cached?.anchor ?? null }),
    );
    // This visit makes the lesson the one Home offers to Continue.
    api.saveReading(lessonId, { clientId: CLIENT_ID, opened: true }).catch(() => {});
    return () => {
      live = false;
    };
  }, [lessonId, keeper]);

  const flushAnchor = (keepalive: boolean) => {
    const a = anchor.current;
    if (a.timer) clearTimeout(a.timer);
    a.timer = null;
    const next = a.pending;
    if (!next) return;
    a.pending = null;
    a.saved = next;
    api.saveReading(lessonId, { clientId: CLIENT_ID, anchor: next, anchorAt: a.at }, { keepalive }).catch(() => {});
  };

  useEffect(() => {
    const hide = () => {
      void keeper.flush({ keepalive: true });
      flushAnchor(true);
    };
    const onVisibility = () => document.visibilityState === "hidden" && hide();
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", onVisibility);
      hide(); // leaving the lesson inside the app
    };
    // flushAnchor only reads refs and lessonId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keeper]);

  /** Record where the learner is reading; saved after a scroll pause. */
  const noteAnchor = (next: TranscriptAnchor) => {
    const a = anchor.current;
    if (sameAnchor(next, a.pending ?? a.saved)) return;
    a.pending = next;
    a.at = Math.max(Date.now(), a.at + 1);
    try {
      sessionStorage.setItem(anchorKey, JSON.stringify({ anchor: next, at: a.at }));
    } catch { /* host save still runs */ }
    if (a.timer) clearTimeout(a.timer);
    a.timer = setTimeout(() => flushAnchor(false), ANCHOR_DELAY_MS);
  };

  return { restored, keeper, noteAnchor };
}
