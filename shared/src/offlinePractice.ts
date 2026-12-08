import { WORLD_LIMIT, type CanvasObject, type ObjectGeometry } from "./canvas.ts";
import { parseNumberAnswer, type AnswerCriteria } from "./questions.ts";
import type { Point } from "./viewport.ts";

export const MAX_PRACTICE_CARDS = 12;
export const MAX_PRACTICE_MARKS = 50;
export const MAX_PRACTICE_ANSWER = 2000;
/** Clients opt in when selecting and downloading. Existing outbox entries need no capability. */
export const OPEN_TEXT_PRACTICE_V1 = "open_text_v1";

export interface PracticeChoice {
  cardId: string;
  version: number;
  prompt: string;
  skill: string;
  lesson: string;
  suggested: boolean;
}

export interface PracticeQuestion extends PracticeChoice {
  kind: "numeric" | "diagram_selection" | "open_text" | "single_choice" | "multiple_choice";
  unit?: string;
  explanation: string | null;
  criteria: AnswerCriteria;
  objects: CanvasObject[];
  diagram?: { bounds: ObjectGeometry; uri: string };
  assets: { name: string; hash: string }[];
}

export interface PracticeDownload {
  id: string;
  fingerprint: string;
  goal: string;
  questions: PracticeQuestion[];
  assets: Record<string, string>;
}

export const REVEAL_ORDERS = ["never", "before", "after"] as const;
export type RevealOrder = (typeof REVEAL_ORDERS)[number];
export const REVEAL_ORDER_LABEL: Record<RevealOrder, string> = {
  never: "Explanation unopened",
  before: "Explanation opened before answering",
  after: "Explanation opened after answering",
};

export type PracticeResponse = { text: string } | { marks: Point[] } | { choices: number[] };
export interface PracticeUpload {
  attemptId: string;
  downloadId: string;
  cardId: string;
  questionVersion: number;
  answer: PracticeResponse;
  revealOrder: RevealOrder;
  answeredAt: string;
}

export interface PracticeProgress {
  revealed: boolean;
  upload?: PracticeUpload;
  finished?: boolean;
  synced?: boolean;
  feedback?: string;
}

export interface PracticeFeedback {
  attemptId: string;
  feedback: string;
}

export interface SavedPractice {
  download: PracticeDownload;
  progress: Record<string, PracticeProgress>;
}

export interface PracticeStorage {
  load(): Promise<SavedPractice[]>;
  update(change: (current: SavedPractice[]) => SavedPractice[]): Promise<SavedPractice[]>;
}

export const practiceRemaining = (pack: SavedPractice) =>
  pack.download.questions.filter((q) => !pack.progress[q.cardId]?.finished);
export const practicePending = (pack: SavedPractice) =>
  Object.values(pack.progress).filter((p) => p.upload && !p.synced).length;

export function practicePoint(bounds: ObjectGeometry, x: number, y: number): Point {
  const coord = (u: number, start: number, size: number) => {
    const world = start + size * Math.max(0, Math.min(1, u));
    return Math.round(Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, world)) * 100) / 100;
  };
  return { x: coord(x, bounds.x, bounds.width), y: coord(y, bounds.y, bounds.height) };
}

export function practiceAnswerError(question: Pick<PracticeQuestion, "kind" | "criteria">, answer: PracticeResponse): string | null {
  if (question.kind === "single_choice" || question.kind === "multiple_choice") {
    const criteria = question.criteria;
    if (criteria.kind === question.kind && "choices" in answer
      && answer.choices.length > 0 && (question.kind === "multiple_choice" || answer.choices.length === 1)
      && new Set(answer.choices).size === answer.choices.length
      && answer.choices.every((index) => Number.isSafeInteger(index) && index >= 0 && index < criteria.options.length)) {
      return null;
    }
    return question.kind === "single_choice" ? "Select one option." : "Select one or more valid options.";
  }
  if (question.kind !== "diagram_selection") {
    if (!("text" in answer) || !answer.text.trim()) return "Enter your answer first.";
    if (answer.text.length > MAX_PRACTICE_ANSWER) return "This answer is too long.";
    return question.kind === "open_text" || Number.isFinite(parseNumberAnswer(answer.text))
      ? null : "Enter a number or a fraction such as 3/4.";
  }
  return "marks" in answer && answer.marks.length <= MAX_PRACTICE_MARKS
    && answer.marks.every(({ x, y }) => Math.abs(x) <= WORLD_LIMIT && Math.abs(y) <= WORLD_LIMIT)
    ? null : "Check the marks on the diagram.";
}

/** The outbox and the cached material share a transaction. UI updates after durable writes. */
export class PracticeShelf {
  private current: SavedPractice[] | null = null;
  private readonly listeners = new Set<() => void>();
  private syncing: Promise<void> | null = null;

  constructor(private readonly storage: PracticeStorage) {}
  snapshot = () => this.current;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(packs: SavedPractice[]) {
    this.current = packs;
    for (const listener of this.listeners) listener();
  }

  async load() {
    const previous = this.current;
    const packs = await this.storage.load();
    if (this.current === previous) this.publish(packs);
  }

  private async update(change: (current: SavedPractice[]) => SavedPractice[]) {
    this.publish(await this.storage.update(change));
  }

  add(download: PracticeDownload) {
    return this.update((packs) => packs.some((p) => p.download.id === download.id)
      ? packs : [{ download, progress: {} }, ...packs]);
  }

  remove(id: string) {
    return this.update((packs) => {
      const pack = packs.find((p) => p.download.id === id);
      if (pack && practicePending(pack)) throw new Error("Finish and sync your answers before removing this download.");
      return packs.filter((p) => p.download.id !== id);
    });
  }

  private async change(id: string, cardId: string, transform: (progress: PracticeProgress) => PracticeProgress) {
    await this.update((packs) => {
      const pack = packs.find((candidate) => candidate.download.id === id);
      if (!pack?.download.questions.some((q) => q.cardId === cardId)) {
        throw new Error("This question is no longer on this device.");
      }
      const progress = transform(pack.progress[cardId] ?? { revealed: false });
      return packs.map((candidate) => candidate === pack
        ? { ...pack, progress: { ...pack.progress, [cardId]: progress } } : candidate);
    });
  }

  reveal(id: string, cardId: string) {
    return this.change(id, cardId, (progress) => {
      if (progress.finished || progress.revealed) return progress;
      return {
        ...progress, revealed: true,
        ...(progress.upload ? { upload: { ...progress.upload, revealOrder: "after" } } : {}),
      };
    });
  }

  answer(id: string, question: PracticeQuestion, attemptId: string, answer: PracticeResponse) {
    const error = practiceAnswerError(question, answer);
    if (error) return Promise.reject(new Error(error));
    const answeredAt = new Date().toISOString();
    return this.change(id, question.cardId, (progress) => progress.upload ? progress : {
      ...progress,
      upload: {
        attemptId, downloadId: id, cardId: question.cardId, questionVersion: question.version,
        answer, answeredAt, revealOrder: progress.revealed ? "before" : "never",
      },
    });
  }

  finish(id: string, cardId: string) {
    return this.change(id, cardId, (progress) => progress.upload ? { ...progress, finished: true } : progress);
  }

  async requestFeedback(
    pack: SavedPractice,
    cardId: string,
    send: (downloadId: string, attemptId: string) => Promise<PracticeFeedback>,
  ) {
    const progress = pack.progress[cardId];
    if (!progress?.synced || !progress.upload) throw new Error("Sync this answer before asking for feedback.");
    const receipt = await send(pack.download.id, progress.upload.attemptId);
    if (receipt.attemptId !== progress.upload.attemptId) throw new Error("The Mac returned feedback for another answer.");
    await this.change(pack.download.id, cardId, (latest) => latest.upload?.attemptId === receipt.attemptId
      ? { ...latest, feedback: receipt.feedback } : latest);
  }

  sync(
    fingerprint: string | (() => Promise<string | null | undefined>),
    send: (upload: PracticeUpload) => Promise<{ attemptId: string }>,
  ) {
    if (this.syncing) return this.syncing;
    this.syncing = this.flush(fingerprint, send).finally(() => { this.syncing = null; });
    return this.syncing;
  }

  private async flush(
    fingerprint: string | (() => Promise<string | null | undefined>),
    send: (upload: PracticeUpload) => Promise<{ attemptId: string }>,
  ) {
    let failure: unknown;
    const resolveFingerprint = async () => (typeof fingerprint === "function" ? await fingerprint() : fingerprint);
    await this.load();
    for (const pack of this.current ?? []) {
      const pending = Object.values(pack.progress).filter((p) => p.upload && p.finished && !p.synced);
      if (!pending.length) continue;
      for (const progress of pending) {
        const upload = progress.upload!;
        try {
          const active = await resolveFingerprint();
          if (!active || pack.download.fingerprint !== active) break;
          const receipt = await send(upload);
          if (receipt.attemptId !== upload.attemptId) throw new Error("The Mac returned an acknowledgment for another answer.");
          await this.change(upload.downloadId, upload.cardId, (latest) => latest.upload?.attemptId === receipt.attemptId
            ? { ...latest, synced: true } : latest);
        } catch (error) {
          failure ??= error;
        }
      }
    }
    if (failure) throw failure;
  }
}
