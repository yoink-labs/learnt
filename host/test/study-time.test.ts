import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Database, MIGRATIONS } from "../src/db.ts";
import { StudyTimeStore } from "../src/studyTime.ts";
import { startHost, tempDir } from "./harness.ts";

describe("study time", () => {
  it("uses one live clock, excludes gaps, and preserves pause and correction across restart", async () => {
    const dir = tempDir();
    const h = await startHost(dir);
    const lessonId = await h.createLesson();
    const another = await h.createLesson();
    let now = 0;
    const time = new StudyTimeStore(h.host.store, () => now);
    const client = "tab_a";
    expect(time.update(lessonId, { client, kind: "pulse" })).toMatchObject({ activeMs: 0, recording: true });
    now = 5_000;
    expect(time.update(another, { client: "tab_b", kind: "pulse" }).recording).toBe(false);
    expect(time.update(lessonId, { client, kind: "pulse" })).toMatchObject({ activeMs: 5_000, recording: true });
    now = 7_000;
    expect(time.update(lessonId, { client, kind: "stop" })).toMatchObject({ activeMs: 7_000, recording: false });
    now = 130_000;
    expect(time.update(lessonId, { client, kind: "pulse" })).toMatchObject({ activeMs: 7_000, recording: true });
    now = 250_000;
    expect(time.update(lessonId, { client, kind: "pulse" })).toMatchObject({ activeMs: 7_000, recording: true });
    now = 254_000;
    expect(time.update(lessonId, { client, kind: "pause" })).toMatchObject({ activeMs: 11_000, manualPaused: true });
    now = 260_000;
    expect(time.update(lessonId, { client, kind: "pulse" })).toMatchObject({ activeMs: 11_000, recording: false });
    const correction = { client, kind: "correct", expectedRevision: 0, minutes: 12 } as const;
    expect(time.update(lessonId, correction)).toMatchObject({ activeMs: 720_000, revision: 1, manualPaused: true });
    expect(() => time.update(lessonId, { ...correction, minutes: 8 })).toThrow(/corrected elsewhere/);
    expect(h.host.db.all("SELECT previous_ms, corrected_ms FROM study_time_corrections")).toEqual([
      { previous_ms: 11_000, corrected_ms: 720_000 },
    ]);
    await h.stop();

    const reopened = await startHost(dir);
    const restarted = new StudyTimeStore(reopened.host.store, () => now);
    expect(restarted.update(lessonId, { client, kind: "pulse" })).toMatchObject({ manualPaused: true, recording: false });
    expect(restarted.update(lessonId, { client, kind: "resume" })).toMatchObject({ manualPaused: false, recording: true });
    now += 5_000;
    expect(restarted.update(lessonId, { client, kind: "pulse" }).activeMs).toBe(725_000);
  });

  it("audits the live total when another client corrects a recording lesson", async () => {
    const h = await startHost(tempDir());
    const lesson = await h.createLesson();
    let now = 0;
    const time = new StudyTimeStore(h.host.store, () => now);
    time.update(lesson, { client: "owner", kind: "pulse" });
    now = 4_000;
    expect(time.update(lesson, { client: "editor", kind: "correct", expectedRevision: 0, minutes: 1 }))
      .toMatchObject({ activeMs: 60_000, recording: false });
    expect(h.host.db.get("SELECT previous_ms FROM study_time_corrections")).toEqual({ previous_ms: 4_000 });
    now = 5_000;
    expect(time.update(lesson, { client: "owner", kind: "pulse" })).toMatchObject({ activeMs: 61_000, recording: true });
  });

  it("upgrades undated 0030 time and keeps corrections and totals consistent", async () => {
    const dir = tempDir();
    const db = new Database(join(dir, "library.sqlite3"));
    db.migrate(MIGRATIONS.filter(([name]) => !name.startsWith("0033")));
    db.run("INSERT INTO lessons (id, title, created_at, updated_at) VALUES ('old', 'Earlier lesson', '2026-10-12', '2026-10-12')");
    db.run("INSERT INTO study_time VALUES ('old', 720000, 1, 1)");
    db.run("INSERT INTO study_time_corrections VALUES ('old', 1, 480000, 720000, '2026-10-12')");
    db.close();
    const host = await startHost(dir);
    expect((await host.get("/api/v1/settings")).json().learning.time).toEqual([expect.objectContaining({
      lessonId: "old", activeMs: 720_000, days: [{ day: null, activeMs: 720_000 }],
    })]);
    const time = new StudyTimeStore(host.host.store);
    time.update("old", { kind: "correct", client: "settings", minutes: 8, expectedRevision: 1 });
    expect((await host.get("/api/v1/settings")).json().learning.time[0]).toMatchObject({
      activeMs: 480_000, revision: 2, days: [{ day: null, activeMs: 480_000 }],
    });
    expect(host.host.db.all("SELECT previous_ms, corrected_ms FROM study_time_corrections ORDER BY revision")).toEqual([
      { previous_ms: 480_000, corrected_ms: 720_000 },
      { previous_ms: 720_000, corrected_ms: 480_000 },
    ]);
  });

  it("validates and authorizes the study-time endpoint", async () => {
    const h = await startHost(tempDir());
    const lesson = await h.createLesson();
    const endpoint = `/api/v1/lessons/${lesson}/study-time`;
    const update = (body: unknown) => h.request("PUT", endpoint, { headers: { origin: h.origin }, body });
    expect((await update({ kind: "correct", minutes: -1, expectedRevision: 0, client: "tab" })).status).toBe(400);
    expect((await update({ kind: "correct", minutes: 16, expectedRevision: 0, client: "tab" })).json())
      .toMatchObject({ activeMs: 960_000, revision: 1 });
    expect((await h.get(endpoint + "?client=tab")).json()).toMatchObject({ activeMs: 960_000 });
    h.cookie = null;
    expect((await h.get(endpoint + "?client=tab")).status).toBe(401);
    expect((await update({ kind: "pulse", client: "tab" })).status).toBe(401);
  });
});
