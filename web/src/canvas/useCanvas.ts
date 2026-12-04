import { useEffect, useMemo, useState } from "react";
import type { CanvasState } from "@learnt/protocol";
import { api, eventsUrl, newCommandId } from "../api.ts";
import { canvasApi } from "./canvasApi.ts";
import { CanvasSync, type CanvasTransport } from "./canvasSync.ts";

const browserTransport: CanvasTransport = {
  snapshot: (lessonId) => api.snapshot(lessonId),
  command: (lessonId, command) => canvasApi.command(lessonId, command),
  connect({ onOpen, onFrame, onClose }) {
    const ws = new WebSocket(eventsUrl());
    ws.onopen = onOpen;
    ws.onmessage = (msg) => {
      try {
        onFrame(JSON.parse(String(msg.data)));
      } catch {
        /* ignore a malformed frame */
      }
    };
    ws.onclose = onClose;
    return {
      send: (frame) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(frame)),
      close: () => ws.close(),
    };
  },
  newId: (prefix) => (prefix === "cmd" ? newCommandId() : `${prefix}_${crypto.randomUUID().replaceAll("-", "")}`),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** The lesson canvas: committed objects, this client's pending edits and kept drafts. */
export function useCanvas(lessonId: string) {
  const sync = useMemo(() => new CanvasSync(lessonId, browserTransport), [lessonId]);
  const [state, setState] = useState<CanvasState>(sync.state);
  const [, setTick] = useState(0);

  useEffect(() => {
    setState(sync.state);
    const off = sync.subscribe((s) => {
      setState(s);
      setTick((t) => t + 1); // error / lastDeleted live on the sync object
    });
    void sync.start();
    return () => {
      off();
      sync.stop();
    };
  }, [sync]);

  return { sync, state };
}
