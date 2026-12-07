import { NativeModules } from 'react-native';
import { RecentLessonCache, readRecentLessonData } from '@learnt/protocol';

export const PACKAGED_LIBRARY = 'packaged';
const native = NativeModules.LearntLaunch;
let writes: Promise<unknown> = Promise.resolve();

export const recentLessons = new RecentLessonCache({
  read: async () => {
    await writes;
    return readRecentLessonData(await native.readRecentLessons());
  },
  update: (change) => {
    const next = writes.then(async () => {
      for (let attempt = 0; attempt < 10; attempt++) {
        const previous: string | null = await native.readRecentLessons();
        const json = JSON.stringify(change(readRecentLessonData(previous)));
        if (json === previous || await native.writeRecentLessons(json, previous)) return;
      }
    });
    writes = next.catch(() => {});
    return next;
  },
});
