import { NativeModules, Platform } from 'react-native';
import { PracticeShelf, practicePending, type HostApi, type SavedPractice } from '@learnt/protocol';

const isPhone = Platform.OS === 'ios';
const native = isPhone ? NativeModules.LearntSecureStore : NativeModules.LearntLaunch;
let writes = Promise.resolve();

const parse = (raw: string | null): SavedPractice[] => raw ? JSON.parse(raw) as SavedPractice[] : [];

export const practiceShelf = new PracticeShelf({
  load: async () => { await writes; return parse(await native.readPractice()); },
  update: (change) => {
    const next = writes.then(async () => {
      for (let i = 0; i < 10; i++) {
        const previous: string | null = await native.readPractice();
        const packs = change(parse(previous));
        const json = JSON.stringify(packs);
        if (isPhone) {
          await native.writePractice(json);
          return packs;
        }
        // A separately launched Mac window may have committed since our read.
        if (await native.writePractice(json, previous)) return packs;
      }
      throw new Error('Another window is updating the downloads. Try again.');
    });
    writes = next.then(() => {}, () => {});
    return next;
  },
});

/** Retry the durable queue while the learner is elsewhere in the app. */
export function syncPracticeInBackground(api: HostApi) {
  let active = true;
  const retry = async () => {
    if (!active || !practiceShelf.snapshot()?.some((pack) => practicePending(pack))) return;
    await practiceShelf.sync(async () => (active ? (await api.session()).fingerprint : null), api.practiceUpload);
  };
  void practiceShelf.load().then(retry).catch(() => {});
  const timer = setInterval(() => { void retry().catch(() => {}); }, 5000);
  return () => { active = false; clearInterval(timer); };
}
