import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_VIEWPORT, sanitizeViewport, type SaveViewStateRequest, type Viewport } from "@learnt/protocol";
import { canvasApi, clientId } from "./canvasApi.ts";

export interface ClassroomView {
  viewport: Viewport;
  selectedObjectId: string | null;
  /** Chat pane share, or null for the default. */
  split: number | null;
}

const SAVE_DELAY_MS = 400;
const cacheKey = (lessonId: string) => `learnt:view:${lessonId}`;

function cached(lessonId: string): ClassroomView | null {
  try {
    const v = JSON.parse(localStorage.getItem(cacheKey(lessonId)) ?? "null") as Partial<ClassroomView> | null;
    const viewport = sanitizeViewport(v?.viewport);
    if (!v || !viewport) return null;
    const split = typeof v.split === "number" && v.split > 0 && v.split < 1 ? v.split : null;
    return { viewport, selectedObjectId: typeof v.selectedObjectId === "string" ? v.selectedObjectId : null, split };
  } catch {
    return null;
  }
}

/**
 * Viewport, selection and pane split for this client and lesson. The host is
 * the source of truth (restored after reload or restart); a local copy paints
 * the first frame without a jump. Changes are saved after a short pause and
 * flushed when the page is hidden.
 */
export function useViewState(lessonId: string) {
  const client = useRef(clientId()).current;
  const [view, setView] = useState<ClassroomView>(
    () => cached(lessonId) ?? { viewport: DEFAULT_VIEWPORT, selectedObjectId: null, split: null },
  );
  const [restored, setRestored] = useState(false);
  const dirty = useRef(false);
  const edited = useRef(false);
  const latest = useRef(view);
  latest.current = view;

  useEffect(() => {
    let live = true;
    dirty.current = false;
    edited.current = false;
    setRestored(false);
    setView(cached(lessonId) ?? { viewport: DEFAULT_VIEWPORT, selectedObjectId: null, split: null });
    canvasApi
      .view(lessonId, client)
      .then(({ view: saved }) => {
        if (!live || !saved || edited.current) return;
        setView({ viewport: saved.viewport, selectedObjectId: saved.selectedObjectId, split: saved.split });
      })
      .catch(() => {})
      .finally(() => live && setRestored(true));
    return () => {
      live = false;
    };
  }, [lessonId, client]);

  const save = useCallback(
    (keepalive = false) => {
      if (!dirty.current) return;
      dirty.current = false;
      const v = latest.current;
      const body: SaveViewStateRequest = { viewport: v.viewport, selectedObjectId: v.selectedObjectId, split: v.split };
      canvasApi.saveView(lessonId, client, body, keepalive).catch(() => {
        dirty.current = true; // try again with the next change or on hide
      });
    },
    [lessonId, client],
  );

  useEffect(() => {
    if (!dirty.current) return;
    localStorage.setItem(cacheKey(lessonId), JSON.stringify(view));
    const timer = setTimeout(() => save(), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [view, lessonId, save]);

  useEffect(() => {
    const flush = () => save(true);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [save]);

  const update = useCallback((patch: Partial<ClassroomView>) => {
    edited.current = true;
    dirty.current = true;
    setView((v) => ({ ...v, ...patch }));
  }, []);

  return {
    view,
    restored,
    setViewport: useCallback((viewport: Viewport) => update({ viewport }), [update]),
    setSelected: useCallback((selectedObjectId: string | null) => update({ selectedObjectId }), [update]),
    setSplit: useCallback((split: number) => update({ split }), [update]),
  };
}
