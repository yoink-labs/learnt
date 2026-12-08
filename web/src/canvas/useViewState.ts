import { useCallback, useEffect, useRef, useState } from "react";
import { DEFAULT_VIEWPORT, sanitizeViewport, type SaveViewStateRequest, type Viewport } from "@learnt/protocol";
import { canvasApi } from "./canvasApi.ts";
import { CLIENT_ID } from "../useResume.ts";

interface ClassroomView extends SaveViewStateRequest {
  selectedQuestionId: string | null;
}

const SAVE_DELAY_MS = 400;
const initial: ClassroomView = { viewport: DEFAULT_VIEWPORT, selectedObjectId: null, selectedQuestionId: null, split: null };

function cached(storage: () => Storage, key: string): ClassroomView | null {
  try {
    const v = JSON.parse(storage().getItem(key) ?? "null") as Partial<ClassroomView> | null;
    const viewport = sanitizeViewport(v?.viewport);
    if (!v || !viewport) return null;
    const split = typeof v.split === "number" && v.split > 0 && v.split < 1 ? v.split : null;
    return {
      viewport,
      selectedObjectId: typeof v.selectedObjectId === "string" ? v.selectedObjectId : null,
      selectedQuestionId: typeof v.selectedQuestionId === "string" ? v.selectedQuestionId : null,
      split,
    };
  } catch {
    return null;
  }
}

function remember(storage: () => Storage, key: string, view: ClassroomView) {
  try { storage().setItem(key, JSON.stringify(view)); }
  catch { /* The open tab and host can still keep the position. */ }
}

const macStore = () => localStorage;
const tabStore = () => sessionStorage;

/** A tab's own position wins. The host supplies a starting point on its first visit. */
export function useViewState(lessonId: string, client: string, library?: string, persist = true) {
  const embedded = client.startsWith("macview_");
  const storage = embedded ? macStore : tabStore;
  const key = `learnt:view:${embedded ? `${client}:` : ""}${library ?? "legacy"}:${lessonId}`;
  const [view, setView] = useState<ClassroomView>(() => cached(storage, key) ?? initial);
  const [restored, setRestored] = useState(false);
  const dirty = useRef(false);
  const edited = useRef(false);
  const latest = useRef(view);

  useEffect(() => {
    const own = cached(storage, key);
    if (own) {
      setRestored(true);
      return;
    }
    let live = true;
    canvasApi.view(lessonId, client, CLIENT_ID, library).then(({ view: saved }) => {
      if (!live || edited.current) return;
      const next = saved ? {
        viewport: saved.viewport, selectedObjectId: saved.selectedObjectId,
        selectedQuestionId: saved.selectedQuestionId ?? null, split: saved.split,
      } : initial;
      latest.current = next;
      setView(next);
      if (persist) remember(storage, key, next);
    }).catch(() => {}).finally(() => { if (live) setRestored(true); });
    return () => { live = false; };
  }, [lessonId, client, key, library, storage, persist]);

  const save = useCallback(
    (keepalive = false) => {
      if (!dirty.current) return;
      dirty.current = false;
      canvasApi.saveView(lessonId, client, latest.current, keepalive, library).catch(() => {
        dirty.current = true;
      });
    },
    [lessonId, client, library],
  );

  useEffect(() => {
    if (!dirty.current) return;
    const timer = setTimeout(() => save(), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [view, save]);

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
    dirty.current = persist;
    const next = { ...latest.current, ...patch };
    latest.current = next;
    if (persist) remember(storage, key, next);
    setView(next);
  }, [key, storage, persist]);

  return {
    view,
    restored,
    setViewport: useCallback((viewport: Viewport) => update({ viewport }), [update]),
    setSelected: useCallback((selectedObjectId: string | null) => update({ selectedObjectId }), [update]),
    setSelectedQuestion: useCallback((selectedQuestionId: string | null) => update({ selectedQuestionId }), [update]),
    setSplit: useCallback((split: number) => update({ split }), [update]),
  };
}
