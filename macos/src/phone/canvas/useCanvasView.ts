import { useEffect, useRef, useState } from 'react';
import { DEFAULT_VIEWPORT, sanitizeViewport, type SaveViewStateRequest } from '@learnt/protocol';
import type { Session } from '../../App.ios';
import { getJson, setJson } from '../store';

const initial: SaveViewStateRequest = { viewport: DEFAULT_VIEWPORT, selectedObjectId: null, split: null };

export function useCanvasView(session: Session, lessonId: string) {
  const { conn, clientId, paired } = session;
  const key = `canvas-view:${paired.fingerprint}:${clientId}:${lessonId}`;
  const changed = useRef(false);
  const saves = useRef(Promise.resolve());
  const [view, setView] = useState(initial);

  useEffect(() => {
    let active = true;
    changed.current = false;
    const restore = (saved: SaveViewStateRequest | null) => {
      if (!active || changed.current || !saved) return;
      const viewport = sanitizeViewport(saved.viewport);
      if (viewport) setView({ viewport, selectedObjectId: saved.selectedObjectId, split: null });
    };
    void getJson<SaveViewStateRequest>(key).then((local) => {
      if (!active) return;
      restore(local);
      if (!local) void conn.api.canvasView(lessonId, clientId).then(({ view: remote }) => restore(remote), () => {});
    });
    return () => { active = false; };
  }, [clientId, conn, key, lessonId]);

  const save = (next: SaveViewStateRequest) => {
    changed.current = true;
    setView(next);
    void setJson(key, next);
    // Keep PUTs ordered if a second gesture ends before the first write returns.
    saves.current = saves.current.then(async () => {
      await conn.api.saveCanvasView(lessonId, clientId, next);
    }).catch(() => {});
  };

  return { view, save };
}
