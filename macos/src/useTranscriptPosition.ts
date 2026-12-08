import { useEffect, useRef, useState } from 'react';
import type { TranscriptAnchor } from '@learnt/protocol';
import type { HostConnection } from './host';

type Positions = Map<string, TranscriptAnchor | null>;

/** Only the anchor is window-owned. Drafts still use the Mac composer identity. */
export function useTranscriptPosition(conn: HostConnection, lessonId: string, windowId: string, positions: Positions) {
  const clientId = `macos_${windowId}`;
  const [initial, setInitial] = useState(() => positions.get(lessonId));
  const pending = useRef<{ anchor: TranscriptAnchor; at: number } | undefined>(undefined);
  const clock = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = () => {
    if (timer.current !== undefined) clearTimeout(timer.current);
    const update = pending.current;
    if (!update) return;
    pending.current = undefined;
    void conn.api.saveReading(lessonId, { clientId, anchor: update.anchor, anchorAt: update.at }).catch(() => {});
  };

  useEffect(() => {
    let active = true;
    if (!positions.has(lessonId)) {
      conn.api.reading(lessonId, clientId).then((reading) => {
        if (!active) return;
        clock.current = Math.max(clock.current, reading.anchorAt);
        positions.set(lessonId, reading.anchor);
        setInitial(reading.anchor);
      }).catch(() => { if (active) setInitial(null); });
    }
    return () => { active = false; flush(); };
  }, [conn, lessonId, clientId, positions]);

  const note = (anchor: TranscriptAnchor) => {
    const previous = positions.get(lessonId);
    if (previous?.messageId === anchor.messageId && previous.offset === anchor.offset && previous.atEnd === anchor.atEnd) return;
    positions.set(lessonId, anchor);
    clock.current = Math.max(Date.now(), clock.current + 1);
    pending.current = { anchor, at: clock.current };
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 300);
  };

  return { initial, note, flush };
}
