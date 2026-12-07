/** S05 leave and resume: drafts, transcript anchors, Continue, and a follow-up after restart. */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { makeAdapter } from "@learnt/bridge";
import { clearSentLessonDraft, type ContinuePreview, type ReadingState, type TranscriptAnchor } from "@learnt/protocol";
import { describe, expect, it } from "vitest";
import { CanvasStore } from "../src/canvas.ts";
import { dbPath, makeSettings } from "../src/config.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { ReadingStore } from "../src/reading.ts";
import { Store } from "../src/store.ts";
import { cid, type Running, startHost, tempDir } from "./harness.ts";

const A = "web-a";
const B = "web-b";
const demo = () => makeAdapter("demo", { LEARNT_DEMO_DELAY_MS: "0" });

const reading = async (h: Running, lesson: string, client = A): Promise<ReadingState> => {
  const r = await h.get(`/api/v1/lessons/${lesson}/reading?client=${client}`);
  expect(r.status, r.text).toBe(200);
  return r.json();
};
const put = (h: Running, lesson: string, body: Record<string, unknown>) =>
  h.request("PUT", `/api/v1/lessons/${lesson}/reading`, { body, headers: { origin: h.origin } });
const preview = async (h: Running, client = A): Promise<ContinuePreview> => {
  const r = await h.get(`/api/v1/continue?client=${client}`);
  expect(r.status, r.text).toBe(200);
  return r.json();
};
const sendFrom = (h: Running, lesson: string, text: string, clientId = A, commandId = cid()) =>
  h.post(`/api/v1/lessons/${lesson}/commands`, { commandId, kind: "message.send", text, clientId });

describe("reading state", () => {
  it("keeps saved positions, selections and drafts when populated main upgrades to freeform practice", async () => {
    const directory = tempDir();
    const prior = new Database(dbPath({ dataDir: directory }));
    const draft = { draft: "What happens next?", draftAt: 30, draftSelection: { start: 5, end: 12 } };
    const windows = [{ clientId: "web_window", offset: 8, split: 0.4, x: 10 },
      { clientId: "macos_window", offset: 25, split: 0.6, x: 30 }];
    let saved: {
      snapshot: ReturnType<Store["snapshot"]>;
      positions: { reading: ReadingState; view: ReturnType<CanvasStore["saveView"]> }[];
    };
    try {
      prior.migrate(MIGRATIONS.filter(([name]) => !name.startsWith("0051_")));
      expect(prior.get("SELECT version FROM schema_migrations WHERE version = 53")?.version).toBe(53);
      const store = new Store(prior);
      const read = new ReadingStore(prior);
      const canvas = new CanvasStore(store);
      const lesson = store.createLesson(cid(), "A lesson to resume").receipt.lessonId;
      const turn = store.sendMessage(lesson, { commandId: cid(), kind: "message.send", text: "Why do levers balance?" });
      store.completeTurn(String(turn.receipt.result.turnId), "Compare the torque on either side.", "demo");
      read.update(lesson, { clientId: A, ...draft });
      const positions = windows.map(({ clientId, offset, split, x }) => {
        const object = canvas.apply(lesson, {
          commandId: cid(), kind: "object.create", object: { kind: "rect", x, y: 20, width: 100, height: 60, text: clientId },
        }, { author: "learner" });
        return {
          reading: read.update(lesson, { clientId, anchorAt: offset,
            anchor: { messageId: store.snapshot(lesson).messages[0]!.id, offset, atEnd: false } }),
          view: canvas.saveView(lesson, clientId, {
            viewport: { x, y: -20, zoom: 1 }, selectedObjectId: String(object.receipt.result.objectId), split,
          }),
        };
      });
      saved = { snapshot: store.snapshot(lesson), positions };
    } finally {
      prior.close();
    }

    const host = await startHost(directory);
    const lesson = saved.snapshot.lesson.id;
    expect(host.host.db.all("SELECT version FROM schema_migrations WHERE version IN (49, 51, 53) ORDER BY version")
      .map(({ version }) => version)).toEqual([51, 53]);
    expect(host.host.db.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(await host.snapshot(lesson)).toEqual(saved.snapshot);
    expect(await reading(host, lesson)).toMatchObject(draft);
    for (const state of saved.positions) {
      expect(await reading(host, lesson, state.view.clientId)).toEqual(state.reading);
      const response = await host.get(`/api/v1/lessons/${lesson}/views/${state.view.clientId}`);
      expect(response.status, response.text).toBe(200);
      expect(response.json().view).toEqual(state.view);
    }
  });

  it("upgrades a populated lifecycle library and keeps draft selection through archive and restore", async () => {
    const directory = tempDir();
    const migration = "0046_draft_selection.sql";
    const prior = new Database(dbPath({ dataDir: directory }));
    let lesson: string;
    let untouched: string;
    try {
      prior.migrate(MIGRATIONS.filter(([name]) => name < migration));
      const store = new Store(prior);
      lesson = store.createLesson(cid(), "Draft to manage").receipt.lessonId;
      untouched = store.createLesson(cid(), "Other draft").receipt.lessonId;
      for (const id of [lesson, untouched]) {
        prior.run("INSERT INTO reading_state (client_id, lesson_id, draft, draft_at, updated_at) VALUES (?, ?, ?, ?, ?)",
          A, id, "A saved thought", 10, "2026-01-01T00:00:00.000Z");
      }
    } finally {
      prior.close();
    }

    const host = await startHost(directory);
    expect(await reading(host, lesson)).toMatchObject({ draft: "A saved thought", draftAt: 10, draftSelection: null });
    const draftSelection = { start: 2, end: 7 };
    expect((await put(host, lesson, { clientId: A, draft: "A saved thought", draftAt: 11, draftSelection })).status).toBe(200);
    const saved = await reading(host, lesson);
    for (const [expectedSequence, archived] of [true, false].entries()) {
      const response = await host.post("/api/v1/settings/commands", {
        kind: "learning.lesson_archive", commandId: cid(), expectedSequence, id: lesson, archived,
      });
      expect(response.status, response.text).toBe(200);
      expect(await reading(host, lesson)).toEqual(saved);
    }
    expect(saved.draftSelection).toEqual(draftSelection);

    const path = `/api/v1/library/data/lessons/${lesson}`;
    const preview = await host.get(path);
    expect(preview.status, preview.text).toBe(200);
    const deleted = await host.request("DELETE", path, {
      headers: { origin: host.origin, "if-match": `"${preview.json().confirmation}"` },
    });
    expect(deleted.status, deleted.text).toBe(200);
    expect(host.host.db.get("SELECT 1 FROM reading_state WHERE lesson_id = ?", lesson)).toBeUndefined();
    expect(await reading(host, untouched)).toMatchObject({ draft: "A saved thought", draftAt: 10, draftSelection: null });
  });

  it("keeps a draft and transcript anchor per client and lesson across a host restart", async () => {
    const dir = tempDir();
    const first = await startHost(dir);
    const lesson = await first.createLesson();
    const other = await first.createLesson("Another");
    const anchor: TranscriptAnchor = { messageId: "msg_x", offset: 42, atEnd: false };
    const draftSelection = { start: 5, end: 9 };
    expect((await put(first, lesson, { clientId: A, draft: "Half a thought", draftAt: 10, draftSelection, anchor, anchorAt: 10 })).status).toBe(200);
    expect((await put(first, lesson, { clientId: B, draft: "B's own draft", draftAt: 10 })).status).toBe(200);
    await first.stop();

    const host = await startHost(dir, { cookie: first.cookie });
    expect(await reading(host, lesson)).toMatchObject({ draft: "Half a thought", draftAt: 10, draftSelection, anchor, anchorFromOtherClient: false });
    // B's draft is B's; B has no anchor of its own yet, so it starts where A was reading.
    expect(await reading(host, lesson, B)).toMatchObject({ draft: "B's own draft", draftSelection: null, anchor, anchorFromOtherClient: true });
    // A new client gets the reading position but never another client's draft.
    expect(await reading(host, lesson, "web-new")).toMatchObject({ draft: "", anchor, anchorFromOtherClient: true });
    // Nothing leaks across lessons.
    expect(await reading(host, other)).toMatchObject({ draft: "", draftSelection: null, anchor: null, openedAt: null });
  });

  it("keeps the newest write of each part, so a late save can't bring back older text", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    await put(host, lesson, { clientId: A, draft: "🧭", draftAt: 200, draftSelection: { start: 1, end: 80 } });
    const late = (await put(host, lesson, { clientId: A, draft: "older", draftAt: 100, draftSelection: { start: 0, end: 1 }, anchor: { messageId: null, offset: 0, atEnd: true }, anchorAt: 100 })).json();
    // The draft part is stale and ignored; the anchor part is new and kept.
    expect(late).toMatchObject({ draft: "🧭", draftAt: 200, draftSelection: { start: 1, end: 2 }, anchor: { atEnd: true }, anchorAt: 100 });
    // An older client can write a new revision without carrying the previous range forward.
    expect((await put(host, lesson, { clientId: A, draft: "legacy", draftAt: 201 })).json())
      .toMatchObject({ draft: "legacy", draftAt: 201, draftSelection: null });
  });

  it("persists a cleared native attachment caption without clearing edits made after handoff", async () => {
    const dir = tempDir();
    const first = await startHost(dir);
    const lesson = await first.createLesson();
    const native = "macos";
    const sent = { text: "Photo of my work", at: 1000 };
    await put(first, lesson, { clientId: native, draft: sent.text, draftAt: sent.at });
    expect(await reading(first, lesson, native)).toMatchObject({ draft: sent.text, draftAt: sent.at });

    const cleared = clearSentLessonDraft(sent, sent.at)!;
    expect(cleared.at).toBe(sent.at + 1);
    await put(first, lesson, { clientId: native, draft: cleared.text, draftAt: cleared.at });
    await put(first, lesson, { clientId: native, draft: sent.text, draftAt: sent.at });
    await first.stop();
    const relaunched = await startHost(dir, { cookie: first.cookie });
    expect(await reading(relaunched, lesson, native)).toMatchObject({ draft: "", draftAt: cleared.at });

    const edited = { text: "New draft after picking the photo", at: cleared.at + 1 };
    await put(relaunched, lesson, { clientId: native, draft: edited.text, draftAt: edited.at });
    expect(clearSentLessonDraft(edited, sent.at)).toBeNull();
    await put(relaunched, lesson, { clientId: native, draft: cleared.text, draftAt: cleared.at });
    expect(await reading(relaunched, lesson, native)).toMatchObject({ draft: edited.text, draftAt: edited.at });
  });

  it("clears the sender's draft when its message commits, and only that draft", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const t0 = Date.now() - 1000;
    await put(host, lesson, { clientId: A, draft: "  What about drag?  ", draftAt: t0, draftSelection: { start: 2, end: 6 } });
    await put(host, lesson, { clientId: B, draft: "What about drag?", draftAt: t0 });
    expect((await sendFrom(host, lesson, "What about drag?")).status).toBe(200);
    expect(await reading(host, lesson)).toMatchObject({ draft: "", draftSelection: null });
    expect(await reading(host, lesson, B)).toMatchObject({ draft: "What about drag?" });
    // A debounced save of the sent text that was still in flight is older than the clear.
    await put(host, lesson, { clientId: A, draft: "What about drag?", draftAt: t0 + 1 });
    expect((await reading(host, lesson)).draft).toBe("");
    await host.waitSettled(lesson);

    // A draft that changed since (typed after sending) is not the sent message: it stays.
    await put(host, lesson, { clientId: A, draft: "Something new", draftAt: Date.now() + 5000 });
    await sendFrom(host, lesson, "Different text");
    expect((await reading(host, lesson)).draft).toBe("Something new");

    // Sending before any draft was ever flushed still stamps draft_at so a late save can't resurrect it.
    const fresh = await host.createLesson("Fresh");
    const beforeSend = Date.now() - 50;
    expect((await sendFrom(host, fresh, "Quick question")).status).toBe(200);
    await put(host, fresh, { clientId: A, draft: "Quick question", draftAt: beforeSend });
    expect((await reading(host, fresh)).draft).toBe("");
  });

  it("consumes exactly the submitted revision across delayed saves and receipt replay", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const path = `/api/v1/lessons/${lesson}/commands`;
    const cmd = { commandId: cid(), kind: "message.send", clientId: A, text: "same words", draftAt: 500 };
    await put(host, lesson, { clientId: A, draft: "partial", draftAt: 499 });
    expect((await host.post(path, cmd)).status).toBe(200);
    await put(host, lesson, { clientId: A, draft: cmd.text, draftAt: 500 });
    expect(await reading(host, lesson)).toMatchObject({ draft: "", draftAt: 500 });
    await put(host, lesson, { clientId: A, draft: cmd.text, draftAt: 501 });
    expect((await host.post(path, cmd)).status).toBe(200);
    expect(await reading(host, lesson)).toMatchObject({ draft: cmd.text, draftAt: 501 });
    expect((await host.snapshot(lesson)).messages.filter(m => m.author === "learner")).toHaveLength(1);
  });

  it("survives a crash: the library as it was on disk mid-session still holds the draft", async () => {
    const dir = tempDir();
    const host = await startHost(dir);
    const lesson = await host.createLesson();
    await put(host, lesson, { clientId: A, draft: "typed just before the crash", draftAt: 5, anchor: { messageId: null, offset: 0, atEnd: true }, anchorAt: 5 });
    // Copy the library files while the host is still running (no clean shutdown, no checkpoint).
    const crashed = tempDir();
    const src = dbPath(makeSettings({ dataDir: dir }));
    const dst = dbPath(makeSettings({ dataDir: crashed }));
    mkdirSync(crashed, { recursive: true });
    for (const suffix of ["", "-wal"]) if (existsSync(src + suffix)) copyFileSync(src + suffix, dst + suffix);

    const recovered = await startHost(crashed);
    expect(await reading(recovered, lesson)).toMatchObject({ draft: "typed just before the crash", anchor: { atEnd: true } });
  });

  it("rejects bad input and unknown lessons, and requires a session", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    expect((await host.get(`/api/v1/lessons/${lesson}/reading`)).status).toBe(400);
    expect((await host.get(`/api/v1/lessons/${lesson}/reading?client=not%20ok`)).status).toBe(400);
    expect((await host.get(`/api/v1/continue`)).status).toBe(400);
    expect((await put(host, lesson, { clientId: A, draft: "no clock" })).status).toBe(400);
    expect((await put(host, lesson, { clientId: A, draftSelection: { start: 0, end: 1 } })).status).toBe(400);
    expect((await put(host, lesson, { clientId: A, anchor: { messageId: null, offset: -1, atEnd: false }, anchorAt: 1 })).status).toBe(400);
    expect((await put(host, lesson, { clientId: A, draft: "x".repeat(20_001), draftAt: 1 })).status).toBe(400);
    expect((await put(host, lesson, { clientId: A, extra: 1 })).status).toBe(400);
    expect((await put(host, "lsn_missing", { clientId: A, opened: true })).status).toBe(404);
    expect((await host.get(`/api/v1/lessons/lsn_missing/reading?client=${A}`)).status).toBe(404);
    expect((await host.request("PUT", `/api/v1/lessons/${lesson}/reading`, { body: { clientId: A, opened: true } })).status).toBe(403);
    const path = `/api/v1/lessons/${lesson}/reading`;
    expect((await host.get(`${path}?client=${A}`, { host: "untrusted.example" })).status).toBe(403);
    expect((await host.request("PUT", path, { body: { clientId: A, draft: "foreign", draftAt: 2 }, headers: { origin: "https://untrusted.example" } })).status).toBe(403);
    host.cookie = null;
    expect((await host.get(`${path}?client=${A}`)).status).toBe(401);
    expect((await put(host, lesson, { clientId: A, opened: true })).status).toBe(401);
    expect((await host.get(`/api/v1/continue?client=${A}`)).status).toBe(401);
  });
});

describe("Continue", () => {
  it("offers nothing in an empty library", async () => {
    const host = await startHost(tempDir());
    expect(await preview(host)).toEqual({ lesson: null, lastLearner: null, lastTutor: null, lastTurnStatus: null, lastActivityAt: null, draft: "" });
  });

  it("offers the most recent lesson with its last exchange, and this client's last visit counts as recent", async () => {
    const host = await startHost(tempDir(), { tutor: demo() });
    const older = await host.createLesson("Older lesson");
    await host.send(older, "First question");
    await host.waitSettled(older);
    const newer = await host.createLesson("Newer lesson");

    let p = await preview(host);
    expect(p.lesson?.id).toBe(newer);
    expect(p.lastLearner).toBeNull();

    // Client A reopens the older lesson and leaves a draft: Continue (for A only) points back to it.
    await new Promise((r) => setTimeout(r, 5));
    await put(host, older, { clientId: A, opened: true, draft: "Unsent follow-up", draftAt: Date.now() });
    p = await preview(host);
    expect(p.lesson?.id).toBe(older);
    expect(p.lastLearner?.text).toBe("First question");
    expect(p.lastTutor?.text).toContain("short, concrete start");
    expect(p.lastTurnStatus).toBe("completed");
    expect(p.draft).toBe("Unsent follow-up");
    expect((await preview(host, B)).lesson?.id).toBe(newer);
  });

  it("shows an interrupted reply as the lesson's state", async () => {
    const host = await startHost(tempDir());
    host.fake.auto = false;
    const lesson = await host.createLesson();
    await host.send(lesson, "Cut off");
    const turnId = (await host.snapshot(lesson)).turns[0]!.id;
    await host.post(`/api/v1/lessons/${lesson}/commands`, { commandId: cid(), kind: "turn.cancel", turnId });
    const p = await preview(host);
    expect(p).toMatchObject({ lastLearner: { text: "Cut off" }, lastTutor: null, lastTurnStatus: "interrupted" });
  });
});

describe("leave and resume (demo tutor)", () => {
  it("after a restart, Continue reopens the lesson with draft and position, and the follow-up builds on the saved exchange", async () => {
    const dir = tempDir();
    const first = await startHost(dir, { tutor: demo() });
    const lesson = await first.createLesson("Spinning wheels");
    const question = "Why does flipping a spinning wheel turn the chair?";
    await sendFrom(first, lesson, question);
    const before = await first.waitSettled(lesson);
    const tutorMsg = before.messages[1]!;
    const anchor: TranscriptAnchor = { messageId: tutorMsg.id, offset: 120, atEnd: false };
    const followUp = "So what happens if the wheel spins twice as fast?";
    await put(first, lesson, { clientId: A, opened: true, draft: followUp, draftAt: Date.now(), anchor, anchorAt: Date.now() });
    await first.stop(); // both the host and its in-process tutor runtime stop

    const host = await startHost(dir, { tutor: demo(), cookie: first.cookie });
    const p = await preview(host);
    expect(p.lesson?.id).toBe(lesson);
    expect(p.lastLearner?.text).toBe(question);
    expect(p.draft).toBe(followUp);
    const state = await reading(host, lesson);
    expect(state).toMatchObject({ draft: followUp, anchor });
    expect(await host.snapshot(lesson)).toEqual(before);

    // Sending the restored draft: one new exchange, the tutor builds on the earlier question, the draft clears.
    expect((await sendFrom(host, lesson, state.draft)).status).toBe(200);
    const after = await host.waitSettled(lesson);
    expect(after.messages.map((m) => m.author)).toEqual(["learner", "tutor", "learner", "tutor"]);
    expect(after.messages[3]!.text).toContain(`Earlier you asked “${question}”`);
    expect((await reading(host, lesson)).draft).toBe("");
  });
});
