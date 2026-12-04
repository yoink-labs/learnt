import { useEffect, useMemo, useRef, useState } from "react";
import type { TranscriptAnchor } from "@learnt/protocol";
import { api } from "./api.ts";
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
  anchor: TranscriptAnchor | null;
}

const ANCHOR_DELAY_MS = 300;

/**
 * Saved draft and reading position for one lesson in this browser. `restored`
 * is null until the host answered (or failed: then the local draft and the end
 * of the transcript). Saves are flushed when the tab hides or closes.
 */
export function useResume(lessonId: string) {
  const [restored, setRestored] = useState<Restored | null>(null);
  const keeper = useMemo(
    () =>
      new DraftKeeper({
        lessonId,
        clientId: CLIENT_ID,
        storage: localStore(),
        save: (update, opts) => api.saveReading(lessonId, update, opts),
      }),
    [lessonId],
  );
  const anchor = useRef<{ saved: TranscriptAnchor | null; pending: TranscriptAnchor | null; at: number; timer: ReturnType<typeof setTimeout> | null }>({
    saved: null,
    pending: null,
    at: 0,
    timer: null,
  });

  useEffect(() => {
    let live = true;
    const a = anchor.current;
    a.saved = null;
    a.pending = null;
    setRestored(null);
    api.reading(lessonId, CLIENT_ID).then(
      (r) => {
        if (!live) return;
        a.saved = r.anchor;
        a.at = Math.max(a.at, r.anchorAt);
        setRestored({ draft: keeper.restore(r), anchor: r.anchor });
      },
      () => live && setRestored({ draft: keeper.restore(null), anchor: null }),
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
    a.at = Math.max(Date.now(), a.at + 1);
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
    if (a.timer) clearTimeout(a.timer);
    a.timer = setTimeout(() => flushAnchor(false), ANCHOR_DELAY_MS);
  };

  return { restored, keeper, noteAnchor };
}
