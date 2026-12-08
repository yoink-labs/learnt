import { HttpError, type DraftSelection, type HostApi, type PhotoAnswerTarget, type Point, type SelectionAttachment, type SendMessageCommand } from "@learnt/protocol";
import type { PickedFile } from "./files.ts";

export interface AttachmentIntent {
  lessonId: string;
  library?: string;
  command: SendMessageCommand;
  files: PickedFile[];
}

export interface PausedComposerDraft {
  files: PickedFile[];
  text: string;
  selection: DraftSelection | null;
  attachment: SelectionAttachment | null;
  mathAnswer: boolean;
  photoTarget?: PhotoAnswerTarget;
}

export interface CanvasPhotoIntent {
  commandId: string;
  point: Point;
  file: PickedFile;
}

// A copied tab can restore a released draft during this grace period.
const PAUSED_DRAFT_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

function openOutbox(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("learnt-attachment-outbox", 4);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("pending")) {
        db.createObjectStore("pending", { keyPath: "command.commandId" }).createIndex("lesson", "lessonId");
      }
      const parked = db.objectStoreNames.contains("paused-composer")
        ? request.transaction!.objectStore("paused-composer")
        : db.createObjectStore("paused-composer");
      if (!parked.indexNames.contains("releasedAt")) parked.createIndex("releasedAt", "releasedAt");
      if (!db.objectStoreNames.contains("canvas-photos")) {
        const photos = db.createObjectStore("canvas-photos", { autoIncrement: true });
        photos.createIndex("scope", "scope");
        photos.createIndex("commandId", "commandId", { unique: true });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>, name = "pending"): Promise<T> {
  const db = await openOutbox();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(name, mode);
      const request = run(tx.objectStore(name));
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
type StoredComposer = Omit<PausedComposerDraft, "files"> & { files: StoredFile[]; releasedAt?: number };
type StoredCanvasPhoto = Omit<CanvasPhotoIntent, "file"> & { scope: string; file: StoredFile };

function storedFiles(files: PickedFile[]): Promise<StoredFile[]> {
  // Private WebKit stores bytes in IndexedDB but can reject File values.
  return Promise.all(files.map(async ({ file, ...metadata }) => ({
    ...metadata, bytes: await file.arrayBuffer(), type: file.type, lastModified: file.lastModified,
  })));
}

function restoreFile(stored: PickedFile | StoredFile): PickedFile {
  if ("file" in stored) return stored;
  const { bytes, type, lastModified, ...metadata } = stored;
  return { ...metadata, file: new File([bytes], metadata.name, { type, lastModified }) };
}

async function digest(bytes: ArrayBuffer | string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const attachmentOutbox = {
  async load(id: string): Promise<AttachmentIntent[]> {
    const entries = await transaction<StoredIntent[]>("readonly", (store) => store.index("lesson").getAll(id));
    return entries.map((entry) => ({
      ...entry,
      files: entry.files.map(restoreFile),
    }));
  },
  async save(intent: AttachmentIntent) {
    const files = await storedFiles(intent.files);
    return transaction("readwrite", (store) => store.put({ ...intent, files }));
  },
  remove: (id: string) => transaction("readwrite", (store) => store.delete(id)),
};

export const canvasPhotoOutbox = {
  async load(scope: string) {
    const entries = await transaction<StoredCanvasPhoto[]>("readonly", (store) => store.index("scope").getAll(scope), "canvas-photos");
    return entries.map(({ file, ...entry }) => ({ ...entry, file: restoreFile(file) }));
  },
  async save(scope: string, intents: CanvasPhotoIntent[]) {
    const files = await storedFiles(intents.map((intent) => intent.file));
    const [first, ...rest] = intents.map((intent, index) => ({ ...intent, scope, file: files[index]! }));
    if (!first) return;
    await transaction("readwrite", (store) => {
      const write = store.add(first);
      for (const entry of rest) store.add(entry);
      return write;
    }, "canvas-photos");
  },
  remove(commandId: string) {
    return transaction("readwrite", (store) => {
      const read = store.index("commandId").getKey(commandId);
      read.onsuccess = () => {
        if (read.result !== undefined) store.delete(read.result);
      };
      return read;
    }, "canvas-photos");
  },
};

export const pausedComposer = {
  async load(id: string): Promise<PausedComposerDraft | undefined> {
    const saved = await transaction<StoredComposer | undefined>("readonly", (store) => store.get(id), "paused-composer");
    return saved && { ...saved, files: saved.files.map(restoreFile) };
  },
  async save(scope: string, draft: PausedComposerDraft): Promise<string> {
    const files = await storedFiles(draft.files);
    const fingerprints = await Promise.all(files.map(async ({ bytes, ...metadata }) => ({ ...metadata, hash: await digest(bytes) })));
    const id = await digest(JSON.stringify({ scope, ...draft, files: fingerprints }));
    await transaction("readwrite", (store) => {
      const write = store.put({ ...draft, files }, id);
      const expired = store.index("releasedAt").openKeyCursor(IDBKeyRange.upperBound(Date.now() - PAUSED_DRAFT_GRACE_MS));
      expired.onsuccess = () => {
        const cursor = expired.result;
        if (!cursor) return;
        store.delete(cursor.primaryKey);
        cursor.continue();
      };
      return write;
    }, "paused-composer");
    return id;
  },
  release(id: string) {
    return transaction("readwrite", (store) => {
      const read = store.get(id);
      read.onsuccess = () => {
        if (read.result) store.put({ ...read.result, releasedAt: Date.now() }, id);
      };
      return read;
    }, "paused-composer");
  },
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
