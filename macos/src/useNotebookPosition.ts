import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import type { NotebookPosition } from '@learnt/protocol';
import type { HostConnection } from './host';
import { MAC_CLIENT } from './useLessonDraft';

interface PositionSave {
  latest?: NotebookPosition;
  pending?: NotebookPosition;
  saving?: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

// Keep one writer per lesson across view remounts, so an older request cannot
// finish after a newer position.
const byConnection = new WeakMap<HostConnection, Map<string, PositionSave>>();

export function useNotebookPosition(conn: HostConnection, lessonId: string, active: boolean) {
  let lessons = byConnection.get(conn);
  if (!lessons) {
    lessons = new Map();
    byConnection.set(conn, lessons);
  }
  let writer = lessons.get(lessonId);
  if (!writer) {
    writer = {};
    lessons.set(lessonId, writer);
  }
  const position = writer;
  const [initial, setInitial] = useState<NotebookPosition | null | undefined>(position.latest);

  const flush = () => {
    if (position.timer !== undefined) clearTimeout(position.timer);
    position.timer = undefined;
    if (!position.pending || position.saving) return;
    const saving = position.pending;
    position.pending = undefined;
    position.saving = true;
    void conn.api.saveNotebookPosition(lessonId, MAC_CLIENT, saving).catch(() => {
      // Keep the in-memory position and retry on the next scroll or visit.
      position.pending ??= saving;
    }).finally(() => {
      position.saving = false;
      if (position.pending !== saving) flush();
    });
  };

  useEffect(() => {
    if (!active) return;
    let current = true;
    if (position.latest) setInitial(position.latest);
    else void conn.api.notebookPosition(lessonId, MAC_CLIENT).then(
      (result) => {
        if (!current) return;
        position.latest ??= result.position ?? undefined;
        setInitial(position.latest ?? null);
      },
      () => { if (current) setInitial(position.latest ?? null); },
    );
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') flush();
    });
    return () => {
      current = false;
      subscription.remove();
      flush();
    };
  }, [conn, lessonId, active, position]);

  const save = (next: NotebookPosition) => {
    const previous = position.latest;
    if (previous?.pageId === next.pageId && previous.scrollTop === next.scrollTop) {
      if (position.pending && !position.timer) flush();
      return;
    }
    position.latest = next;
    position.pending = next;
    if (position.timer !== undefined) clearTimeout(position.timer);
    if (previous?.pageId !== next.pageId) flush();
    else position.timer = setTimeout(flush, 250);
  };

  return { initial, save };
}
