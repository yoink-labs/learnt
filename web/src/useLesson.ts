import { useEffect, useState } from "react";
import { captureRecentLesson, openLessonFeed, type LessonFeedState } from "@learnt/protocol";
import { api, assetUrl, eventsUrl } from "./api.ts";

import { recentLessons, WEB_LIBRARY } from "./offline/storage.ts";
import { CLIENT_ID } from "./useResume.ts";

export type { Connection } from "@learnt/protocol";

/**
 * Snapshot + event stream for one lesson (the shared lesson feed over LessonSync). On a dropped
 * socket it reconnects with backoff and resubscribes from the last applied sequence; on a gap or
 * reset it reloads the snapshot first.
 */
export function useLesson(lessonId: string): LessonFeedState {
  const [feed, setFeed] = useState<LessonFeedState>({ state: null, error: null, connection: "connecting" });

  useEffect(() => {
    setFeed({ state: null, error: null, connection: "connecting" });
    let active = true;
    let capture: ReturnType<typeof captureRecentLesson> | undefined;
    let sequence: number | undefined;
    let wasLive = false;
    void api.session().then(({ fingerprint }) => {
      if (!active || !fingerprint) return;
      capture = captureRecentLesson({
        cache: recentLessons, slot: WEB_LIBRARY, library: fingerprint, api, client: CLIENT_ID, lessonId,
        asset: (hash, signal) => fetch(assetUrl(hash), { cache: "no-store", signal }),
        newFileReader: () => new FileReader(),
      });
      capture.refresh();
    }).catch(() => {});
    const timer = setInterval(() => capture?.refresh(), 10_000);
    const stop = openLessonFeed({
      lessonId,
      loadSnapshot: (id) => api.snapshot(id),
      openSocket: () => new WebSocket(eventsUrl()),
      onChange: (next) => {
        setFeed(next);
        const live = next.connection === "live";
        if ((live && !wasLive) || next.state?.sequence !== sequence || next.error) capture?.refresh(live && !wasLive);
        sequence = next.state?.sequence;
        wasLive = live;
      },
    });
    return () => {
      active = false;
      clearInterval(timer);
      capture?.stop();
      stop();
    };
  }, [lessonId]);

  return feed;
}
