import { useEffect, useRef, useState } from "react";
import type { NotebookPosition } from "@learnt/protocol";
import { api } from "../api.ts";
import { CLIENT_ID } from "../useResume.ts";
import { decodePosition } from "./model.ts";

export function useNotebookPosition(lessonId: string) {
  const key = `learnt:notebook-position:${lessonId}`;
  const [initial, setInitial] = useState<NotebookPosition | null | undefined>(undefined);
  const pending = useRef<NotebookPosition>();
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const saving = useRef(false);

  const flush = (keepalive = false) => {
    clearTimeout(timer.current);
    if (!pending.current || saving.current) return;
    const position = pending.current;
    pending.current = undefined;
    saving.current = true;
    void api.saveNotebookPosition(lessonId, CLIENT_ID, position, keepalive).catch(() => {
      // The browser's copy is already saved. A later scroll or visit can write it back.
    }).finally(() => {
      saving.current = false;
      if (pending.current) flush(keepalive);
    });
  };

  useEffect(() => {
    let cached = null;
    try { cached = decodePosition(localStorage.getItem(key)); } catch { /* host fallback */ }
    let active = true;
    if (cached) setInitial(cached);
    else {
      void api.notebookPosition(lessonId, CLIENT_ID).then(
        ({ position }) => { if (active && !pending.current) setInitial(position); },
        () => { if (active) setInitial(null); },
      );
    }
    const hide = () => { if (document.visibilityState === "hidden") flush(true); };
    const leave = () => flush(true);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      flush(true);
    };
  }, [key, lessonId]);

  const save = (position: NotebookPosition) => {
    pending.current = position;
    try { localStorage.setItem(key, JSON.stringify(position)); } catch { /* host save still runs */ }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => flush(), 250);
  };

  return { initial, save };
}
