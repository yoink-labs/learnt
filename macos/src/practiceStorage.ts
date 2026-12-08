import { NativeModules, Platform } from 'react-native';
import { PracticeShelf, practicePending, storageSize, type HostApi, type SavedPractice } from '@learnt/protocol';

const isPhone = Platform.OS === 'ios';
const native = isPhone ? NativeModules.LearntSecureStore : NativeModules.LearntLaunch;
let writes = Promise.resolve();

const MB = 1024 ** 2;
export const practiceCacheLimits = [250, 500, 1024, 2048] as const;
export type PracticeCacheLimit = typeof practiceCacheLimits[number];
const cacheKey = 'learnt.practiceCacheLimitMB';

export function utf8Size(text: string): number {
  let bytes = 0;
  for (const symbol of text) {
    const code = symbol.codePointAt(0)!;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

export async function readPracticeCacheLimit(): Promise<PracticeCacheLimit> {
  const value = isPhone ? Number(await native.getItem(cacheKey)) : await native.readPracticeCacheLimit();
  return practiceCacheLimits.find((limit) => limit === value) ?? 500;
}

export function writePracticeCacheLimit(value: PracticeCacheLimit) {
  const next = writes.then(async () => {
    if (isPhone) await native.setItem(cacheKey, String(value));
    else await native.writePracticeCacheLimit(value);
  });
  writes = next.then(() => {}, () => {});
  return next;
}

const parse = (raw: string | null): SavedPractice[] => raw ? JSON.parse(raw) as SavedPractice[] : [];

export const practiceShelf = new PracticeShelf({
  load: async () => { await writes; return parse(await native.readPractice()); },
  update: (change) => {
    const next = writes.then(async () => {
      for (let i = 0; i < 10; i++) {
        const previous: string | null = await native.readPractice();
        const existing = parse(previous);
        const packs = change(existing);
        const json = JSON.stringify(packs);
        if (packs.length > existing.length) {
          const limit = (await readPracticeCacheLimit()) * MB;
          if (utf8Size(json) > limit) {
            throw new Error(`This download would exceed the ${storageSize(limit)} limit. Remove a completed download or increase the limit.`);
          }
        }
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
