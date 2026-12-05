import { HttpError, type HostApi, type SendMessageCommand } from "@learnt/protocol";
import type { PickedFile } from "./files.ts";

export interface AttachmentIntent {
  lessonId: string;
  command: SendMessageCommand;
  files: PickedFile[];
}

function openOutbox(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("learnt-attachment-outbox", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("pending", { keyPath: "command.commandId" }).createIndex("lesson", "lessonId");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openOutbox();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("pending", mode);
      const request = run(tx.objectStore("pending"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

type StoredFile = Omit<PickedFile, "file"> & {
  bytes: ArrayBuffer;
  type: string;
  lastModified: number;
};
type StoredIntent = Omit<AttachmentIntent, "files"> & { files: (PickedFile | StoredFile)[] };

export const attachmentOutbox = {
  async load(id: string): Promise<AttachmentIntent[]> {
    const entries = await transaction<StoredIntent[]>("readonly", (store) => store.index("lesson").getAll(id));
    return entries.map((entry) => ({
      ...entry,
      files: entry.files.map((stored) => {
        if ("file" in stored) return stored;
        const { bytes, type, lastModified, ...metadata } = stored;
        return { ...metadata, file: new File([bytes], metadata.name, { type, lastModified }) };
      }),
    }));
  },
  async save(intent: AttachmentIntent) {
    // Private WebKit stores bytes in IndexedDB but can reject File values.
    const files = await Promise.all(intent.files.map(async ({ file, ...metadata }) => ({
      ...metadata, bytes: await file.arrayBuffer(), type: file.type, lastModified: file.lastModified,
    })));
    return transaction("readwrite", (store) => store.put({ ...intent, files }));
  },
  remove: (id: string) => transaction("readwrite", (store) => store.delete(id)),
};

export async function deliverAttachments(api: Pick<HostApi, "uploadImage" | "command">, intent: AttachmentIntent) {
  const attachments = [];
  for (const { file, ...metadata } of intent.files) {
    const asset = await api.uploadImage(file);
    attachments.push({ ...metadata, hash: asset.hash });
  }
  return api.command(intent.lessonId, { ...intent.command, attachments });
}

export function retryAttachment(error: unknown): boolean {
  return error instanceof HttpError && (error.status === 0 || error.code === "turn_in_progress" || [502, 503, 504].includes(error.status));
}
