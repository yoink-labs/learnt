import { MAX_IMAGE_BYTES } from "./assets.ts";
import type { HostApi } from "./client.ts";
import { SCHEMA_VERSION, type LessonSnapshot } from "./host.ts";
import type { ReadingState } from "./reading.ts";

export interface RecentLesson {
  library: string;
  snapshot: LessonSnapshot;
  reading: ReadingState | null;
  assets: Record<string, string>;
  visitedAt: number;
}

export interface RecentLessonData {
  version: 1;
  revision?: number;
  bindingRevision?: number;
  bindings: Record<string, string>;
  lessons: RecentLesson[];
  deleted?: { library: string; lessonId: string; at: number }[];
}

export interface RecentLessonStorage {
  read(): Promise<RecentLessonData>;
  update(change: (data: RecentLessonData) => RecentLessonData): Promise<unknown>;
}

const MAX_LESSONS = 12;
// Account for the base64 payloads in storage as well as the snapshot and reading record.
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 40 * 1024 * 1024;
const ASSET = /^[a-f0-9]{64}$/;

export function readRecentLessonData(raw: string | null): RecentLessonData {
  try {
    const data = JSON.parse(raw ?? "null") as RecentLessonData | null;
    if (data?.version === 1 && Array.isArray(data.lessons) && data.bindings) return data;
  } catch { /* Start fresh if local storage was damaged. */ }
  return { version: 1, bindings: {}, lessons: [] };
}

export function recentLessonAssets(snapshot: LessonSnapshot): string[] {
  return [...new Set([
    ...snapshot.messages.flatMap((message) => (message.attachments ?? []).map(({ hash }) => hash)),
    ...snapshot.objects.flatMap(({ assetHash }) => assetHash ? [assetHash] : []),
    ...(snapshot.packMaterial?.assets ?? []).map(({ hash }) => hash),
  ])].filter((hash) => ASSET.test(hash));
}

export class RecentLessonCache {
  constructor(private readonly storage: RecentLessonStorage) {}

  async list(slot: string, library?: string): Promise<RecentLesson[]> {
    const data = await this.storage.read();
    const bound = data.bindings[slot];
    if (!bound || (library && library !== bound)) return [];
    return data.lessons.filter((entry) => entry.library === bound && entry.snapshot.schemaVersion === SCHEMA_VERSION);
  }

  async bind(slot: string, library: string | undefined, expectedRevision?: number): Promise<boolean> {
    let accepted = false;
    await this.storage.update((data) => {
      accepted = expectedRevision === undefined || expectedRevision === (data.bindingRevision ?? 0);
      if (!accepted) return data;
      const previous = data.bindings[slot];
      if (previous === library) return data;
      const bindings = { ...data.bindings };
      delete bindings[slot];
      if (library) bindings[slot] = library;
      // Native libraries use a slot per fingerprint. Retain the fixed launch and browser slots.
      const otherSlots = Object.keys(bindings).filter((key) => key.startsWith("library:"));
      for (const key of otherSlots.slice(0, Math.max(0, otherSlots.length - MAX_LESSONS))) delete bindings[key];
      const active = new Set(Object.values(bindings));
      const lessons = data.lessons.filter((entry) => active.has(entry.library));
      const deleted = data.deleted?.filter((entry) => active.has(entry.library));
      return { ...data, bindings, lessons, deleted, revision: (data.revision ?? 0) + 1, bindingRevision: (data.bindingRevision ?? 0) + 1 };
    });
    return accepted;
  }

  async captureState(slot: string, library: string, lessonId: string) {
    const data = await this.storage.read();
    if (data.bindings[slot] !== library) return undefined;
    return {
      revision: data.revision ?? 0,
      bindingRevision: data.bindingRevision ?? 0,
      previous: data.lessons.find((entry) => entry.library === library && entry.snapshot.lesson.id === lessonId),
    };
  }

  async find(slot: string, lessonId: string, library?: string): Promise<RecentLesson | undefined> {
    return (await this.list(slot, library)).find((entry) => entry.snapshot.lesson.id === lessonId);
  }

  async forget(slot: string, library: string, lessonId: string): Promise<void> {
    const at = Date.now();
    await this.storage.update((data) => data.bindings[slot] !== library ? data : {
      ...data,
      revision: (data.revision ?? 0) + 1,
      lessons: data.lessons.filter((entry) => entry.library !== library || entry.snapshot.lesson.id !== lessonId),
      deleted: [{ library, lessonId, at }, ...(data.deleted ?? []).filter((entry) =>
        entry.library !== library || entry.lessonId !== lessonId)].slice(0, MAX_LESSONS * 2),
    });
  }

  async save(slot: string, entry: RecentLesson, revision?: number): Promise<boolean> {
    let saved = false;
    await this.storage.update((data) => {
      saved = false;
      if (revision !== undefined && revision !== (data.revision ?? 0)) return data;
      if (data.bindings[slot] !== entry.library || data.deleted?.some((deleted) =>
        deleted.library === entry.library && deleted.lessonId === entry.snapshot.lesson.id && deleted.at >= entry.visitedAt)) return data;
      const sameLesson = (candidate: RecentLesson) =>
        candidate.library === entry.library && candidate.snapshot.lesson.id === entry.snapshot.lesson.id;
      const previous = data.lessons.find(sameLesson);
      const others = data.lessons.filter((candidate) => !sameLesson(candidate));
      if (previous && previous.visitedAt > entry.visitedAt) return data;
      const newest = [entry, ...others].sort((a, b) => b.visitedAt - a.visitedAt);
      let remaining = MAX_BYTES;
      const lessons = newest.filter((candidate) => {
        const imageChars = Object.values(candidate.assets).reduce((size, asset) => size + asset.length, 0);
        const chars = JSON.stringify(candidate).length;
        const bytes = imageChars * 2 + (chars - imageChars) * 3;
        if (bytes > MAX_ENTRY_BYTES || bytes > remaining) return false;
        remaining -= bytes;
        return true;
      }).slice(0, MAX_LESSONS);
      saved = lessons.includes(entry);
      return { ...data, lessons };
    });
    return saved;
  }
}

/** Check the bounded shelf against authenticated host responses after reconnect. */
export async function pruneMissingRecentLessons(
  cache: RecentLessonCache, slot: string, library: string, api: HostApi, signal: AbortSignal,
): Promise<void> {
  const entries = await cache.list(slot, library);
  await Promise.all(entries.map(async ({ snapshot }) => {
    const id = snapshot.lesson.id;
    if ([401, 403, 404].includes(await api.lessonStatus(id, signal)) && !signal.aborted) await cache.forget(slot, library, id);
  }));
}

interface CaptureOptions {
  cache: RecentLessonCache;
  slot: string;
  library: string;
  api: HostApi;
  client: string;
  lessonId: string;
  asset: (hash: string, signal: AbortSignal) => Promise<Response>;
  newFileReader: () => {
    result: unknown;
    addEventListener: (event: "load" | "error", callback: () => void) => void;
    readAsDataURL: (blob: Blob) => void;
  };
}

/** Refresh only an opened lesson. Coalesce event bursts and keep writes ordered. */
export function captureRecentLesson(opts: CaptureOptions) {
  const { cache, slot, library, api, client, lessonId } = opts;
  let visitedAt = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = false;
  let running = false;
  let verifyAssets = true;
  let lastSaved: RecentLesson | undefined;
  const abort = new AbortController();

  const capture = async () => {
    if (running || stopped) return;
    running = true;
    pending = false;
    const verify = verifyAssets;
    verifyAssets = false;
    visitedAt = Math.max(Date.now(), visitedAt + 1);
    let bindingRevision: number | undefined;
    try {
      const state = await cache.captureState(slot, library, lessonId);
      if (!state || stopped) return;
      bindingRevision = state.bindingRevision;
      const revision = state.revision;
      if ((await api.session(abort.signal)).fingerprint !== library) return;
      const snapshot = await api.snapshot(lessonId);
      const previous = state.previous;
      if (!previous || previous.visitedAt !== lastSaved?.visitedAt) lastSaved = undefined;
      const reading = await api.reading(lessonId, client).catch(() => previous?.reading ?? null);
      const assets: Record<string, string> = {};
      let remaining = (MAX_ENTRY_BYTES - JSON.stringify({ snapshot, reading }).length * 3) / 2;
      for (const hash of recentLessonAssets(snapshot)) {
        if (stopped || remaining <= 0) break;
        const old = previous?.assets[hash];
        if (old && !verify && old.length <= remaining) {
          assets[hash] = old;
          remaining -= old.length;
          continue;
        }
        // Recheck the bytes on reconnect. Archiving an Assets entry on the host leaves immutable references intact.
        const response = await opts.asset(hash, abort.signal).catch(() => null);
        if (!response) {
          if (old && old.length <= remaining) {
            assets[hash] = old;
            remaining -= old.length;
          }
          verifyAssets = true;
          continue;
        }
        if (!response.ok || !/^image\/(png|jpeg|webp)$/.test(response.headers.get("content-type") ?? "")) continue;
        const blob = await response.blob();
        if (blob.size > MAX_IMAGE_BYTES || Math.ceil(blob.size / 3) * 4 + 64 > remaining) continue;
        const data = await new Promise<string | null>((resolve) => {
          const reader = opts.newFileReader();
          reader.addEventListener("load", () => resolve(String(reader.result)));
          reader.addEventListener("error", () => resolve(null));
          reader.readAsDataURL(blob);
        });
        if (data) { assets[hash] = data; remaining -= data.length; }
      }
      if (lastSaved && snapshot.latestSequence === lastSaved.snapshot.latestSequence
        && JSON.stringify(reading) === JSON.stringify(lastSaved.reading)
        && Object.keys(assets).length === Object.keys(lastSaved.assets).length
        && Object.keys(assets).every((hash) => assets[hash] === lastSaved?.assets[hash])) return;
      if (!stopped && (await api.session(abort.signal)).fingerprint === library && !abort.signal.aborted) {
        const entry = { library, snapshot, reading, assets, visitedAt };
        if (await cache.save(slot, entry, revision)) lastSaved = entry;
      }
    } catch (error) {
      verifyAssets ||= verify;
      const status = (error as { status?: number }).status;
      if (!stopped && bindingRevision !== undefined && (status === 401 || status === 403)) {
        await cache.bind(slot, undefined, bindingRevision).catch(() => {});
      } else if (!stopped && status === 404) {
        lastSaved = undefined;
        await cache.forget(slot, library, lessonId).catch(() => {});
      }
    } finally {
      running = false;
      if (pending && !stopped) queue();
    }
  };

  const queue = (verify = false) => {
    pending = true;
    verifyAssets ||= verify;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => { void capture(); }, 250);
  };

  return {
    refresh: queue,
    stop: () => { stopped = true; abort.abort(); if (timer !== undefined) clearTimeout(timer); },
  };
}
