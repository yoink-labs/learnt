import { useEffect, useRef, useState } from "react";
import { applyFrame, fromSnapshot, type LessonViewState, type ServerFrame } from "@learnt/protocol";
import { api, eventsUrl } from "./api.ts";

export type Connection = "connecting" | "live" | "reconnecting";

/**
 * Snapshot + event stream for one lesson. Subscribes from the snapshot's
 * sequence, applies replayed and live events in order, and reloads the
 * snapshot if a gap or reset is reported.
 */
export function useLesson(lessonId: string) {
  const [state, setState] = useState<LessonViewState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connection, setConnection] = useState<Connection>("connecting");
  const stateRef = useRef<LessonViewState | null>(null);
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const connect = () => {
      if (closed) return;
      ws = new WebSocket(eventsUrl());
      ws.onopen = () => {
        attempt = 0;
        ws?.send(JSON.stringify({ kind: "subscribe", lessonId, afterSequence: stateRef.current?.sequence ?? 0 }));
      };
      ws.onmessage = (msg) => {
        if (closed) return;
        let frame: ServerFrame;
        try {
          frame = JSON.parse(String(msg.data)) as ServerFrame;
        } catch {
          return;
        }
        if (frame.kind === "subscribed") setConnection("live");
        const prev = stateRef.current;
        if (!prev) return;
        const next = applyFrame(prev, frame);
        stateRef.current = next;
        setState(next);
        if (next.needsSnapshot) {
          closed = true;
          ws?.close();
          setEpoch((e) => e + 1);
        }
      };
      ws.onclose = (ev) => {
        if (closed) return;
        if (ev.code === 4401) {
          setError("Session expired — reopen learnt from its launcher.");
          return;
        }
        setConnection("reconnecting");
        retry = setTimeout(connect, Math.min(5000, 250 * 2 ** attempt++));
      };
    };

    api
      .snapshot(lessonId)
      .then((snap) => {
        if (closed) return;
        const initial = fromSnapshot(snap);
        stateRef.current = initial;
        setState(initial);
        setError(null);
        connect();
      })
      .catch((err: Error) => !closed && setError(err.message));

    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      ws?.close();
    };
  }, [lessonId, epoch]);

  return { state, error, connection };
}
