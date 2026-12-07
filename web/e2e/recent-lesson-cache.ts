import type { Page } from "@playwright/test";
import type { RecentLessonData } from "@learnt/protocol";

export async function cachedLessonSummary(page: Page, lessonId: string) {
  return page.evaluate((id) => new Promise<{ messages: number; images: number } | null>((resolve, reject) => {
    const request = indexedDB.open("learnt-recent-lessons", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("cache");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction("cache");
      const record = transaction.objectStore("cache").get("recent");
      record.onsuccess = () => {
        const data = JSON.parse(record.result ?? "null") as RecentLessonData | null;
        const entry = data?.lessons.find((item) => item.snapshot.lesson.id === id);
        resolve(entry ? { messages: entry.snapshot.messages.length, images: Object.keys(entry.assets).length } : null);
      };
      transaction.oncomplete = () => db.close();
    };
  }), lessonId);
}
