import { PracticeShelf, practicePending, type PracticeStorage, type PracticeUpload, type SavedPractice } from "@learnt/protocol";

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("learnt-practice", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("practice");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact(change?: Parameters<PracticeStorage["update"]>[0]): Promise<SavedPractice[]> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("practice", change ? "readwrite" : "readonly");
      const store = tx.objectStore("practice");
      let packs: SavedPractice[] = [];
      let error: unknown;
      const request = store.get("downloads");
      request.onsuccess = () => {
        try {
          packs = request.result ?? [];
          if (change) {
            packs = change(packs);
            store.put(packs, "downloads");
          }
        } catch (cause) {
          error = cause;
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve(packs);
      tx.onabort = () => reject(error ?? tx.error);
    });
  } finally {
    db.close();
  }
}

export const practiceShelf = new PracticeShelf({ load: () => transact(), update: transact });

/** Re-check the active server fingerprint before each queued answer upload. */
export async function syncPracticeIfPending(
  shelf: PracticeShelf,
  session: () => Promise<{ fingerprint?: string | null }>,
  upload: (attempt: PracticeUpload) => Promise<{ attemptId: string }>,
  isActive: () => boolean = () => true,
) {
  if (!isActive() || !(shelf.snapshot() ?? []).some((pack) => practicePending(pack))) return;
  await shelf.sync(async () => (isActive() ? (await session()).fingerprint : null), upload);
}
