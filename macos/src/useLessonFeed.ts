import { useEffect, useState } from 'react';
import { openLessonFeed, type LessonFeedState } from '@learnt/protocol';
import type { HostConnection } from './host';

/** The shared lesson feed (snapshot → subscribe from its sequence → reconcile) as a React hook. */
export function useLessonFeed(
  conn: Pick<HostConnection, 'api' | 'openSocket'>,
  lessonId: string,
  signedOutMessage = 'Signed out — quit and open the Mac app from the launcher again.',
): LessonFeedState {
  const [feed, setFeed] = useState<LessonFeedState>({ state: null, error: null, connection: 'connecting' });
  useEffect(() => {
    setFeed({ state: null, error: null, connection: 'connecting' });
    return openLessonFeed({
      lessonId,
      loadSnapshot: (id) => conn.api.snapshot(id),
      openSocket: conn.openSocket,
      onChange: setFeed,
      signedOutMessage,
    });
  }, [conn, lessonId, signedOutMessage]);
  return feed;
}
