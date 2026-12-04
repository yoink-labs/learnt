import { useEffect, useState } from "react";
import { openLessonFeed, type LessonFeedState } from "@learnt/protocol";
import { api, eventsUrl } from "./api.ts";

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
    return openLessonFeed({
      lessonId,
      loadSnapshot: (id) => api.snapshot(id),
      openSocket: () => new WebSocket(eventsUrl()),
      onChange: setFeed,
    });
  }, [lessonId]);

  return feed;
}
