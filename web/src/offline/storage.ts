import { RecentLessonCache, readRecentLessonData, type RecentLessonData, type RecentLessonStorage } from "@learnt/protocol";

export const WEB_LIBRARY = "browser";

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("learnt-recent-lessons", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("cache");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function browserBindingRevision(): Promise<number> {
  const db = await openDatabase();
  try {
    return await new Promise<number>((resolve, reject) => {
      const request = db.transaction("cache").objectStore("cache").get("bindingRevision");
      request.onsuccess = () => resolve(request.result ?? 0);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

const updates = new BroadcastChannel("learnt-recent-lessons");
export function onRecentLessonsChanged(listener: (event: MessageEvent) => void) {
  updates.addEventListener("message", listener);
  return () => updates.removeEventListener("message", listener);
}

async function transact(change?: Parameters<RecentLessonStorage["update"]>[0]): Promise<RecentLessonData> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction("cache", change ? "readwrite" : "readonly");
      const store = transaction.objectStore("cache");
      const request = store.get("recent");
      let changed = false;
      let rebound = false;
      let removedLesson: string | undefined;
      let data: RecentLessonData;
      request.onsuccess = () => {
        data = readRecentLessonData(request.result ?? null);
        const next = change?.(data);
        if (next && next !== data) {
          changed = true;
          store.put(JSON.stringify(next), "recent");
          rebound = next.bindingRevision !== data.bindingRevision;
          if (rebound) store.put(next.bindingRevision, "bindingRevision");
          else if (next.deleted !== data.deleted) removedLesson = next.deleted?.[0]?.lessonId;
        }
      };
      transaction.oncomplete = () => {
        const previous = data.bindings[WEB_LIBRARY];
        if (previous && (rebound || removedLesson)) {
          try {
            for (const prefix of ["learnt:draft:", "learnt:selection:"]) {
              const scoped = `${prefix}${previous}:`;
              if (removedLesson) localStorage.removeItem(scoped + removedLesson);
              else for (const key of Object.keys(localStorage)) {
                if (key.startsWith(scoped)) localStorage.removeItem(key);
              }
            }
          } catch { /* Local draft storage may be unavailable. */ }
        }
        if (changed) updates.postMessage({ rebound, removedLesson });
        resolve(data);
      };
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export const recentLessons = new RecentLessonCache({ read: () => transact(), update: transact });
