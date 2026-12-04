import { describe, expect, it, vi } from "vitest";
import { PracticeShelf, practicePending, type PracticeDownload, type PracticeUpload, type SavedPractice } from "@learnt/protocol";
import { syncPracticeIfPending } from "../practice/storage.ts";

function memoryShelf() {
  let persisted = "[]";
  return new PracticeShelf({
    load: async () => JSON.parse(persisted) as SavedPractice[],
    update: async (change) => {
      const next = change(JSON.parse(persisted) as SavedPractice[]);
      persisted = JSON.stringify(next);
      return next;
    },
  });
}

const packFor = (fingerprint: string): PracticeDownload => ({
  id: `download-${fingerprint}`,
  fingerprint,
  goal: "Adding fractions",
  assets: {},
  questions: [
    {
      cardId: "card-1",
      version: 1,
      prompt: "What is 1/2 + 1/4?",
      skill: "Fractions",
      lesson: "Adding fractions",
      suggested: true,
      kind: "numeric",
      explanation: "3/4",
      criteria: { kind: "numeric", value: 0.75, tolerance: 0 },
      objects: [],
      assets: [],
    },
    {
      cardId: "card-2",
      version: 1,
      prompt: "What is 1/3 + 1/6?",
      skill: "Fractions",
      lesson: "Adding fractions",
      suggested: true,
      kind: "numeric",
      explanation: "1/2",
      criteria: { kind: "numeric", value: 0.5, tolerance: 0 },
      objects: [],
      assets: [],
    },
  ],
});

describe("offline practice sync library isolation", () => {
  it("re-checks the live server fingerprint and does not submit prior-library answers after a same-origin switch", async () => {
    const shelf = memoryShelf();
    const pack = packFor("lib-a");
    await shelf.add(pack);
    await shelf.answer(pack.id, pack.questions[0]!, "att-1", { text: "3/4" });
    await shelf.finish(pack.id, pack.questions[0]!.cardId);
    expect(practicePending(shelf.snapshot()![0]!)).toBe(1);

    let activeFingerprint = "lib-b";
    const session = vi.fn(async () => ({ fingerprint: activeFingerprint }));
    const upload = vi.fn(async (attempt: PracticeUpload) => ({ attemptId: attempt.attemptId }));

    await syncPracticeIfPending(shelf, session, upload);
    expect(session).toHaveBeenCalledTimes(1);
    expect(upload).not.toHaveBeenCalled();
    expect(practicePending(shelf.snapshot()![0]!)).toBe(1);

    activeFingerprint = "lib-a";
    await syncPracticeIfPending(shelf, session, upload);
    expect(session).toHaveBeenCalledTimes(2);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]![0]).toMatchObject({ attemptId: "att-1", downloadId: pack.id });
    expect(practicePending(shelf.snapshot()![0]!)).toBe(0);
  });

  it("stops mid-batch if the server switches from library A to B after acknowledging the first of two queued answers", async () => {
    const shelf = memoryShelf();
    const pack = packFor("lib-a");
    await shelf.add(pack);
    await shelf.answer(pack.id, pack.questions[0]!, "att-1", { text: "3/4" });
    await shelf.finish(pack.id, pack.questions[0]!.cardId);
    await shelf.answer(pack.id, pack.questions[1]!, "att-2", { text: "1/2" });
    await shelf.finish(pack.id, pack.questions[1]!.cardId);
    expect(practicePending(shelf.snapshot()![0]!)).toBe(2);

    let activeFingerprint = "lib-a";
    const receivedByB: PracticeUpload[] = [];
    const receivedByA: PracticeUpload[] = [];
    const session = vi.fn(async () => ({ fingerprint: activeFingerprint }));
    const upload = vi.fn(async (attempt: PracticeUpload) => {
      if (activeFingerprint === "lib-b") {
        receivedByB.push(attempt);
        throw new Error("Unexpected upload to library B");
      }
      receivedByA.push(attempt);
      // Simulate same-origin switch from library A to library B right after the first answer is acknowledged.
      if (attempt.attemptId === "att-1") activeFingerprint = "lib-b";
      return { attemptId: attempt.attemptId };
    });

    // Background sync path
    await syncPracticeIfPending(shelf, session, upload);
    expect(receivedByA.map((a) => a.attemptId)).toEqual(["att-1"]);
    expect(receivedByB).toEqual([]);
    expect(practicePending(shelf.snapshot()![0]!)).toBe(1);

    // Manual/direct sync path while still on B must also keep att-2 pending and send nothing to B.
    await shelf.sync(async () => (await session()).fingerprint, upload);
    expect(receivedByB).toEqual([]);
    expect(practicePending(shelf.snapshot()![0]!)).toBe(1);

    // Return to library A: att-2 uploads exactly once and att-1 is not resent.
    activeFingerprint = "lib-a";
    await shelf.sync(async () => (await session()).fingerprint, upload);
    expect(receivedByA.map((a) => a.attemptId)).toEqual(["att-1", "att-2"]);
    expect(receivedByB).toEqual([]);
    expect(practicePending(shelf.snapshot()![0]!)).toBe(0);
  });
});
