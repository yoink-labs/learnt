import { useEffect, useRef, useState } from "react";
import type { LessonViewState, ServerFrame } from "@learnt/protocol";
import { api, eventsUrl } from "./api.ts";
import { LessonSync } from "./lessonSync.ts";

export type Connection = "connecting" | "live" | "reconnecting";

/**
 * Snapshot + event stream for one lesson (see LessonSync). On a dropped socket
 * it reconnects with backoff and resubscribes from the last applied sequence;
 * on a gap or reset it reloads the snapshot first.
 */
export function useLesson(lessonId: string) {
  const [state, setState] = useState<LessonViewState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connection, setConnection] = useState<Connection>("connecting");
  const sync = useRef(new LessonSync(lessonId));

  useEffect(() => {
    sync.current = new LessonSync(lessonId);
    const lesson = sync.current;
    let closed = false;
    let ws: WebSocket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;

    const later = (fn: () => void) => {
      if (closed) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(fn, Math.min(5000, 250 * 2 ** attempt++));
    };

    const load = () => {
      api
        .snapshot(lessonId)
        .then((snap) => {
          if (closed) return;
          setState(lesson.load(snap));
          setError(null);
          connect();
        })
        .catch((err: Error & { status?: number }) => {
          if (closed) return;
          if (err.status === 404 || err.status === 401) return setError(err.message);
          setConnection("reconnecting");
          later(load);
        });
    };

    const connect = () => {
      if (closed) return;
      const socket = new WebSocket(eventsUrl());
      ws = socket;
      socket.onopen = () => socket.send(JSON.stringify(lesson.subscribeFrame()));
      socket.onmessage = (msg) => {
        if (closed || ws !== socket) return;
        let frame: ServerFrame;
        try {
          frame = JSON.parse(String(msg.data)) as ServerFrame;
        } catch {
          return;
        }
        if (frame.kind === "subscribed") {
          attempt = 0;
          setConnection("live");
        }
        const out = lesson.receive(frame);
        if (out.changed && out.state) setState(out.state);
        if (out.reload) {
          ws = null;
          socket.close();
          load();
        }
      };
      socket.onclose = (ev) => {
        if (closed || ws !== socket) return;
        ws = null;
        if (ev.code === 4401) {
          setError("Session expired — reopen learnt from its launcher.");
          return;
        }
        setConnection("reconnecting");
        later(connect);
      };
    };

    setConnection("connecting");
    load();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, [lessonId]);

  return { state, error, connection };
}
