import { useEffect, useState } from 'react';
import { captureRecentLesson, openLessonFeed, type LessonFeedState } from '@learnt/protocol';
import type { HostConnection } from './host';
import { recentLessons } from './recentLessonStorage';
import { MAC_CLIENT } from './useLessonDraft';

/** The shared lesson feed (snapshot → subscribe from its sequence → reconcile) as a React hook. */
export function useLessonFeed(
  conn: Pick<HostConnection, 'api' | 'openSocket' | 'recentLibrary'>,
  lessonId: string,
  signedOutMessage = 'Signed out — quit and open the Mac app from the launcher again.',
): LessonFeedState {
  const [feed, setFeed] = useState<LessonFeedState>({ state: null, error: null, connection: 'connecting' });
  useEffect(() => {
    setFeed({ state: null, error: null, connection: 'connecting' });
    const library = conn.recentLibrary;
    const capture = library && captureRecentLesson({
      cache: recentLessons, slot: library.slot, library: library.fingerprint, api: conn.api, asset: library.asset,
      client: MAC_CLIENT, lessonId, newFileReader: () => new FileReader(),
    });
    capture?.refresh();
    const timer = capture ? setInterval(capture.refresh, 10_000) : undefined;
    let sequence: number | undefined;
    let wasLive = false;
    const stop = openLessonFeed({
      lessonId,
      loadSnapshot: (id) => conn.api.snapshot(id),
      openSocket: conn.openSocket,
      onChange: (next) => {
        setFeed(next);
        const live = next.connection === 'live';
        if ((live && !wasLive) || next.state?.sequence !== sequence || next.error) capture?.refresh(live && !wasLive);
        sequence = next.state?.sequence;
        wasLive = live;
      },
      signedOutMessage,
    });
    return () => { if (timer !== undefined) clearInterval(timer); capture?.stop(); stop(); };
  }, [conn, lessonId, signedOutMessage]);
  return feed;
}
