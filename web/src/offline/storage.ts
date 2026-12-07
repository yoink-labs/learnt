import { RecentLessonCache, readRecentLessonData, type RecentLessonData, type RecentLessonStorage } from "@learnt/protocol";

export const WEB_LIBRARY = "browser";

async function transact(change?: Parameters<RecentLessonStorage["update"]>[0]): Promise<RecentLessonData> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("learnt-recent-lessons", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("cache");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction("cache", change ? "readwrite" : "readonly");
      const store = transaction.objectStore("cache");
      const request = store.get("recent");
      let data: RecentLessonData;
      request.onsuccess = () => {
        data = readRecentLessonData(request.result ?? null);
        if (change) store.put(JSON.stringify(change(data)), "recent");
      };
      transaction.oncomplete = () => resolve(data);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

export const recentLessons = new RecentLessonCache({ read: () => transact(), update: transact });
