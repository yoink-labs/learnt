import { useEffect, useMemo, useRef, useState } from "react";
import type { TranscriptAnchor } from "@learnt/protocol";
import { api, libraryApi } from "./api.ts";
import { clientId, DraftKeeper, sameAnchor, type KeyValueStore } from "./resume.ts";

function localStore(): KeyValueStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The profile still owns the composer draft and Continue card. */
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
export function useResume(lessonId: string, viewClient: string, library?: string) {
  const positionApi = useMemo(() => libraryApi(library), [library]);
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

  const anchorKey = `learnt:anchor:${library ?? "legacy"}:${viewClient.startsWith("macview_") ? "embedded:" : ""}${lessonId}`;
  useEffect(() => {
    const readAnchor = (key: string): { anchor: TranscriptAnchor | null; at: number } | null => {
      try { return JSON.parse(sessionStorage.getItem(key) ?? "null"); }
      catch { return null; }
    };
    const cached = readAnchor(anchorKey);
    const legacyKey = `learnt:anchor:${lessonId}`;
    let live = true;
    const a = anchor.current;
    a.saved = null;
    a.pending = null;
    setRestored(null);
    Promise.allSettled([
      api.reading(lessonId, CLIENT_ID),
      positionApi.reading(lessonId, viewClient),
    ]).then(([draft, position]) => {
      if (!live) return;
      const saved = position.status === "fulfilled" ? position.value : null;
      const profile = draft.status === "fulfilled" ? draft.value : null;
      // Claim an old tab-local position only if this library has the profile's anchor.
      const legacy = profile?.anchorAt && saved ? readAnchor(legacyKey) : null;
      const local = cached ?? legacy;
      // An untouched initial position still belongs to this tab on its next visit.
      a.saved = local ? local.anchor : saved?.anchor ?? null;
      a.at = Math.max(a.at, saved?.anchorAt ?? 0, local?.at ?? 0);
      if (saved && !cached) {
        try {
          sessionStorage.setItem(anchorKey, JSON.stringify({ anchor: a.saved, at: a.at }));
          if (legacy) sessionStorage.removeItem(legacyKey);
        } catch { /* The host checkpoint is still available. */ }
      }
      setRestored({ draft: keeper.restore(profile), anchor: a.saved });
    });
    // This visit makes the lesson the one Home offers to Continue.
    api.saveReading(lessonId, { clientId: CLIENT_ID, opened: true }).catch(() => {});
    return () => {
      live = false;
    };
  }, [lessonId, keeper, viewClient, anchorKey, positionApi]);

  const flushAnchor = (keepalive: boolean) => {
    const a = anchor.current;
    if (a.timer) clearTimeout(a.timer);
    a.timer = null;
    const next = a.pending;
    if (!next) return;
    a.pending = null;
    a.saved = next;
    positionApi.saveReading(lessonId, { clientId: viewClient, anchor: next, anchorAt: a.at }, { keepalive }).catch(() => {});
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
