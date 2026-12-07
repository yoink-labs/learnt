import { describe, expect, it } from "vitest";
import { RecentLessonCache, readRecentLessonData, type RecentLesson } from "../src/recentLessons.ts";

function makeCache() {
  let data = readRecentLessonData(null);
  return new RecentLessonCache({
    read: async () => data,
    update: async (change) => { data = change(data); },
  });
}

function lesson(library: string, id: string, visitedAt: number): RecentLesson {
  return {
    library, visitedAt, reading: null, assets: {},
    snapshot: {
      schemaVersion: 1, latestSequence: 1, turns: [], messages: [], objects: [],
      lesson: { id, title: `${library} ${id}`, createdAt: "", updatedAt: "", latestSequence: 1 },
    },
  };
}

describe("recent lessons", () => {
  it("keeps only the most recently visited twelve lessons", async () => {
    const cache = makeCache();
    await cache.bind("browser", "first");
    for (let i = 0; i < 13; i++) await cache.save("browser", lesson("first", String(i), i));
    expect((await cache.list("browser")).map((entry) => entry.snapshot.lesson.id))
      .toEqual(["12", "11", "10", "9", "8", "7", "6", "5", "4", "3", "2", "1"]);
  });

  it("counts image bytes and leaves room for the latest lesson", async () => {
    const cache = makeCache();
    await cache.bind("browser", "first");
    for (let i = 0; i < 3; i++) {
      const entry = lesson("first", String(i), i);
      entry.assets.image = "a".repeat(13 * 1024 * 1024);
      await cache.save("browser", entry);
    }
    expect((await cache.list("browser")).map((entry) => entry.snapshot.lesson.id)).toEqual(["2", "1"]);
  });

  it("keeps identical lesson IDs separate and rejects writes from a replaced host", async () => {
    const cache = makeCache();
    await cache.bind("packaged", "original");
    await cache.bind("library:restored", "restored");
    await cache.save("packaged", lesson("original", "same-id", 1));
    await cache.save("library:restored", lesson("restored", "same-id", 2));
    expect(await cache.find("packaged", "same-id", "restored")).toBeUndefined();
    expect((await cache.find("packaged", "same-id"))?.snapshot.lesson.title).toBe("original same-id");
    await cache.bind("packaged", "new");
    await cache.save("packaged", lesson("original", "same-id", 3));
    expect(await cache.list("packaged")).toEqual([]);
    expect((await cache.find("library:restored", "same-id"))?.snapshot.lesson.title).toBe("restored same-id");
  });

  it("invalidates in-flight captures across rebinding and bounded tombstone eviction", async () => {
    const cache = makeCache();
    await cache.bind("browser", "first", 0);
    const { revision } = (await cache.captureState("browser", "first", "gone"))!;
    const pending = lesson("first", "gone", Date.now());
    for (let i = 0; i < 26; i++) await cache.forget("browser", "first", i ? String(i) : "gone");
    await cache.save("browser", pending, revision);
    expect(await cache.list("browser")).toEqual([]);
    await cache.bind("browser", undefined);
    expect(await cache.bind("browser", "first", 1)).toBe(false);
    await cache.bind("browser", "first");
    await cache.save("browser", pending, revision);
    expect(await cache.list("browser")).toEqual([]);
  });

  it("rejects a stale write after a confirmed deletion and removes copies on sign-out", async () => {
    const cache = makeCache();
    await cache.bind("browser", "first");
    const now = Date.now();
    const previous = lesson("first", "gone", now - 1);
    await cache.save("browser", previous);
    await cache.save("browser", lesson("first", "kept", now));
    await cache.forget("browser", "first", "gone");
    await cache.save("browser", previous);
    expect((await cache.list("browser")).map((entry) => entry.snapshot.lesson.id)).toEqual(["kept"]);
    await cache.bind("browser", undefined);
    expect(await cache.list("browser")).toEqual([]);
    await cache.bind("browser", "first");
    expect(await cache.list("browser")).toEqual([]);
  });
});
