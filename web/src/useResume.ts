import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

/** The profile still owns the composer draft and Continue card. */
export const CLIENT_ID = clientId(localStore());

export interface Restored {
  draft: string;
  selection: DraftSelection | null;
  anchor: TranscriptAnchor | null;
}

const ANCHOR_DELAY_MS = 300;

interface AnchorCheckpoint {
  anchor: TranscriptAnchor | null;
  at: number;
  pending?: boolean;
}

function readAnchor(key: string): AnchorCheckpoint | null {
  try { return JSON.parse(sessionStorage.getItem(key) ?? "null"); }
  catch { return null; }
}

function rememberAnchor(key: string, checkpoint: AnchorCheckpoint): boolean {
  try {
    sessionStorage.setItem(key, JSON.stringify(checkpoint));
    return true;
  } catch {
    return false;
  }
}

/**
 * Saved draft and reading position for one lesson in this browser. `restored`
 * is null until the host answered (or failed: then the local draft and the end
 * of the transcript). Saves are flushed when the tab hides or closes.
 */
export function useResume(lessonId: string, viewClient: string, library?: string, persistAnchor = true) {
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
    [api, lessonId, library],
  );
  const anchor = useRef({
    checkpoint: null as AnchorCheckpoint | null,
    inFlight: null as AnchorCheckpoint | null,
    timer: null as ReturnType<typeof setTimeout> | null,
  });
  const anchorKey = `learnt:anchor:${library ?? "legacy"}:${viewClient.startsWith("macview_") ? "embedded:" : ""}${lessonId}`;

  const flushAnchor = useCallback((keepalive: boolean) => {
    const a = anchor.current;
    if (a.timer) clearTimeout(a.timer);
    a.timer = null;
    const next = a.checkpoint;
    if (!next?.pending || a.inFlight === next) return;
    a.inFlight = next;
    void api.saveReading(lessonId, {
      clientId: viewClient, anchor: next.anchor, anchorAt: next.at,
    }, { keepalive }).then((saved) => {
      const current = readAnchor(anchorKey);
      const accepted = { anchor: saved.anchor, at: saved.anchorAt, pending: false };
      if (a.checkpoint === next) a.checkpoint = accepted;
      if (current?.pending && current.at === next.at && sameAnchor(current.anchor, next.anchor)) {
        rememberAnchor(anchorKey, accepted);
      }
    }).catch(() => {
      // Keep the original timestamp for a retry on reconnect or reload.
    }).finally(() => {
      if (a.inFlight === next) a.inFlight = null;
    });
  }, [api, anchorKey, lessonId, viewClient]);

  useEffect(() => {
    const cached = persistAnchor ? readAnchor(anchorKey) : null;
    const legacyKey = `learnt:anchor:${lessonId}`;
    let live = true;
    const a = anchor.current;
    a.checkpoint = cached;
    setRestored(null);
    Promise.allSettled([
      api.reading(lessonId, CLIENT_ID),
      api.reading(lessonId, viewClient),
    ]).then(([draft, position]) => {
      if (!live) return;
      const saved = position.status === "fulfilled" ? position.value : null;
      const profile = draft.status === "fulfilled" ? draft.value : null;
      const legacy = persistAnchor && !cached && profile?.anchorAt && saved ? readAnchor(legacyKey) : null;
      let local = cached ?? legacy;
      // The profile writer used both legacy keys before window-specific anchors.
      // Retry a newer, unmarked local scroll only after verifying the library.
      if (local && local.pending === undefined && saved && profile) {
        local = { ...local, pending: local.anchor !== null && local.at > Math.max(saved.anchorAt, profile.anchorAt) };
      }
      // A new tab seeds from the latest checkpoint without publishing a new position.
      a.checkpoint = local && (!saved || local.at >= saved.anchorAt)
        ? local
        : { anchor: saved?.anchor ?? null, at: saved?.anchorAt ?? 0, pending: false };
      if (persistAnchor && saved) {
        if (rememberAnchor(anchorKey, a.checkpoint) && legacy) {
          try { sessionStorage.removeItem(legacyKey); } catch { /* The scoped position is available. */ }
        }
        flushAnchor(false);
      }
      setRestored({ draft: keeper.restore(profile), selection: keeper.selection, anchor: a.checkpoint?.anchor ?? null });
    });
    api.saveReading(lessonId, { clientId: CLIENT_ID, opened: true }).catch(() => {});
    return () => {
      live = false;
    };
  }, [lessonId, keeper, viewClient, anchorKey, api, flushAnchor, persistAnchor]);

  useEffect(() => {
    const hide = () => {
      void keeper.flush({ keepalive: true });
      flushAnchor(true);
    };
    const retry = () => flushAnchor(false);
    const onVisibility = () => document.visibilityState === "hidden" && hide();
    window.addEventListener("pagehide", hide);
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", onVisibility);
      hide();
    };
  }, [keeper, flushAnchor]);

  /** Record where the learner is reading; saved after a scroll pause. */
  const noteAnchor = (next: TranscriptAnchor) => {
    if (!persistAnchor) return;
    const a = anchor.current;
    if (sameAnchor(next, a.checkpoint?.anchor ?? null)) return;
    const checkpoint: AnchorCheckpoint = { anchor: next, at: Math.max(Date.now(), (a.checkpoint?.at ?? 0) + 1), pending: true };
    a.checkpoint = checkpoint;
    rememberAnchor(anchorKey, checkpoint);
    if (a.timer) clearTimeout(a.timer);
    a.timer = setTimeout(() => flushAnchor(false), ANCHOR_DELAY_MS);
  };

  return { restored, keeper, noteAnchor, flushAnchor };
}
