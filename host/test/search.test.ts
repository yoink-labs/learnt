/**
 * S14: find remembered work. The library index follows sequenced events in
 * their own transaction; search accepts words, remembered descriptions and
 * equations; results name stable locations (IDs plus revisions) and diagram
 * results carry a preview to recognise them by.
 */
import { describe, expect, it } from "vitest";
import { searchLink, snippetParts, SNIPPET_OPEN, type SearchResponse, type SearchResult } from "@learnt/protocol";
import { CanvasStore, LEARNER, type Actor } from "../src/canvas.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { searchResponse } from "../src/protocol.ts";
import { equationNeedle, LibrarySearch, rebuildSearchIndex } from "../src/search.ts";
import { lessonAssets, removeLessonAsset, updateLessonAsset } from "../src/lessonAssets.ts";
import { Store } from "../src/store.ts";
import { QuestionStore } from "../src/questions.ts";
import { BankStore } from "../src/bank.ts";
import { cid, expectValid, startHost, tempDir } from "./harness.ts";

const HASH = "a".repeat(64);

function library() {
  const db = new Database(":memory:");
  db.migrate();
  const store = new Store(db);
  const canvas = new CanvasStore(store);
  const questions = new QuestionStore(store, canvas);
  const bank = new BankStore(store, canvas);
  const search = new LibrarySearch(db);
  const find = (q: string, filter: Parameters<LibrarySearch["search"]>[1] = "all"): SearchResponse => {
    const r = search.search(q, filter);
    expectValid(searchResponse, r);
    return r;
  };
  const lesson = (title: string) => store.createLesson(cid(), title).receipt.lessonId;
  const create = (lessonId: string, object: Record<string, unknown>, objectId?: string, actor: Actor = LEARNER) =>
    canvas.apply(lessonId, { kind: "object.create", commandId: cid(), ...(objectId ? { objectId } : {}), object } as never, actor).receipt.result.object as { id: string; revision: number };
  const update = (lessonId: string, objectId: string, expectedRevision: number, patch: Record<string, unknown>) =>
    canvas.apply(lessonId, { kind: "object.update", commandId: cid(), objectId, expectedRevision, patch } as never, LEARNER).receipt.result.object as { id: string; revision: number };
  const remove = (lessonId: string, objectId: string, expectedRevision: number) =>
    canvas.apply(lessonId, { kind: "object.delete", commandId: cid(), objectId, expectedRevision } as never, LEARNER);
  const restore = (lessonId: string, objectId: string, expectedRevision: number) =>
    canvas.apply(lessonId, { kind: "object.restore", commandId: cid(), objectId, expectedRevision } as never, LEARNER);
  /** A tutor turn to author tutor-only objects (questions, transcriptions). */
  const tutorTurn = (lessonId: string, text = "Show me") => {
    const turnId = store.sendMessage(lessonId, { commandId: cid(), kind: "message.send", text } as never).receipt.result.turnId as string;
    return { author: "tutor", turnId } as Actor;
  };
  return { db, store, canvas, questions, bank, find, lesson, create, update, remove, restore, tutorTurn };
}

const keys = (r: SearchResponse) => r.results.map((x) => x.key);
const only = (r: SearchResponse, key: string): SearchResult => {
  const hit = r.results.find((x) => x.key === key);
  expect(hit, `${key} in ${keys(r).join(", ")}`).toBeDefined();
  return hit!;
};

/** Two overlapping distance rings with captions, in a GPS lesson. */
function gpsDiagram(l: ReturnType<typeof library>) {
  const lesson = l.lesson("How GPS finds you");
  const a = l.create(lesson, { kind: "ring", x: 0, y: 0, width: 200, height: 200, text: "Satellite A" }, "ring_a");
  const b = l.create(lesson, { kind: "ring", x: 120, y: 40, width: 200, height: 200, text: "Satellite B" }, "ring_b");
  const label = l.create(lesson, { kind: "text", x: 10, y: -30, width: 180, height: 24, text: "clock drift widens this range", anchorId: "ring_a" }, "label_a");
  const far = l.create(lesson, { kind: "rect", x: 5000, y: 5000, width: 80, height: 40, text: "unrelated box far away" }, "far_box");
  return { lesson, a, b, label, far };
}

describe("indexing titles, captions, question text and cards", () => {
  it("finds a lesson by its title and a message by its text, each at its stable location", () => {
    const l = library();
    const lesson = l.lesson("Why do bridges sway?");
    const sent = l.store.sendMessage(lesson, { commandId: cid(), kind: "message.send", text: "Tell me about resonance in suspension decks" } as never);
    const messageId = sent.receipt.result.messageId as string;

    const byTitle = only(l.find("bridges"), `lesson:${lesson}`);
    expect(byTitle).toMatchObject({ kind: "lesson", title: "Why do bridges sway?", lessonTitle: "Why do bridges sway?", location: { kind: "lesson", lessonId: lesson } });
    expect(snippetParts(byTitle.snippet).some((p) => p.hit && /bridges/i.test(p.text))).toBe(true);

    const byText = only(l.find("resonance suspension"), `message:${messageId}`);
    expect(byText).toMatchObject({ kind: "message", lessonTitle: "Why do bridges sway?", location: { kind: "message", lessonId: lesson, messageId } });
    expect(searchLink(byText.location)).toBe(`/lessons/${lesson}?message=${messageId}`);
  });

  it("indexes a tutor reply when its turn completes", () => {
    const l = library();
    const lesson = l.lesson("Tides");
    const turn = l.tutorTurn(lesson, "Why are there two tides?") as { turnId: string };
    l.store.completeTurn(turn.turnId, "The Moon's gravity raises a bulge on both sides of the Earth.", null);
    const reply = l.find("bulge gravity").results.find((r) => r.kind === "message");
    expect(reply).toMatchObject({ title: "Tutor reply", location: { kind: "message", lessonId: lesson } });
  });

  it("finds a diagram by its caption and by an attached label, with its revision and a preview of what surrounds it", () => {
    const l = library();
    const { lesson, a, b } = gpsDiagram(l);

    const byCaption = only(l.find("satellite A"), "diagram:ring_a");
    expect(byCaption.location).toEqual({ kind: "object", lessonId: lesson, objectId: "ring_a", revision: a.revision });
    expect(byCaption.title).toBe("Ring · Satellite A");
    expect(searchLink(byCaption.location)).toBe(`/lessons/${lesson}?object=ring_a&rev=1`);

    // The label is attached to ring A: describing what it says finds the ring and the label itself.
    const byLabel = l.find("clock drift");
    expect(keys(byLabel)).toEqual(expect.arrayContaining(["diagram:ring_a", "diagram:label_a"]));

    // Preview: the ring, its label and the overlapping ring B, but not a box drawn far away.
    const preview = byCaption.preview!;
    expect(preview.focusId).toBe("ring_a");
    expect(preview.objects.map((o) => o.id).sort()).toEqual(["label_a", "ring_a", "ring_b"]);
    expect(preview.objects.find((o) => o.id === "ring_b")?.revision).toBe(b.revision);
  });

  it("finds a diagram by a remembered visual description even without the exact words", () => {
    const l = library();
    const { lesson } = gpsDiagram(l);
    const r = l.find("two overlapping circles");
    expect(keys(r).slice(0, 2).sort()).toEqual(["diagram:ring_a", "diagram:ring_b"]);
    expect(r.results.every((x) => x.lessonId === lesson)).toBe(true);
    expect(r.results.find((x) => x.key === "diagram:ring_b")?.preview?.objects.length).toBeGreaterThan(1);
  });

  it("indexes question text and saved cards, and filters to lessons, diagrams or cards", () => {
    const l = library();
    const { lesson } = gpsDiagram(l);
    const tutor = l.tutorTurn(lesson);
    l.questions.apply(lesson, {
      kind: "question.open", commandId: cid(), questionId: "q_rings",
      prompt: "Where do the satellite rings intersect?",
      criteria: { kind: "numeric", value: 2, tolerance: 0 },
    } as never, tutor);
    l.store.completeTurn((tutor as { turnId: string }).turnId, "Have a look at the rings.", null);
    const question = only(l.find("intersect"), "question:q_rings");
    expect(question.location).toMatchObject({ kind: "question", lessonId: lesson, questionId: "q_rings", version: 1 });
    expect((question.location as { messageId: string | null }).messageId).toMatch(/^msg_/);

    const saved = l.bank.apply(lesson, { kind: "card.save", commandId: cid(), questionId: "q_rings", reason: "Ambiguous crossing points" } as never, LEARNER);
    const cardId = (saved.receipt.result as { card: { id: string } }).card.id;
    const card = only(l.find("ambiguous crossing"), `card:${cardId}`);
    expect(card.location).toEqual({ kind: "card", lessonId: lesson, cardId, questionVersion: 1 });
    expect(searchLink(card.location)).toBe(`/bank/${cardId}`);

    const all = keys(l.find("satellite rings intersect"));
    expect(all).toEqual(expect.arrayContaining(["question:q_rings", `card:${cardId}`]));
    expect(l.find("intersect", "cards").results.map((x) => x.kind)).toEqual(["card"]);
    expect(new Set(l.find("intersect", "lessons").results.map((x) => x.kind))).toEqual(new Set(["question"]));
    expect(new Set(l.find("satellite", "diagrams").results.map((x) => x.kind))).toEqual(new Set(["diagram"]));
    expect(l.find("bridges", "lessons").results).toEqual([]);
  });
});

describe("the index follows sequenced events in their transaction", () => {
  it("relabels, deletes, restores and re-attaches labels", () => {
    const l = library();
    const { lesson, label } = gpsDiagram(l);
    const renamed = l.update(lesson, "ring_a", 1, { text: "Satellite Alpha" });
    expect(keys(l.find("alpha"))).toContain("diagram:ring_a");
    expect(only(l.find("alpha"), "diagram:ring_a").location).toMatchObject({ revision: renamed.revision });

    // Moving the label to ring B: ring A no longer matches it, ring B does.
    l.update(lesson, "label_a", label.revision, { anchorId: "ring_b" });
    const drift = keys(l.find("clock drift"));
    expect(drift).toContain("diagram:ring_b");
    expect(drift).not.toContain("diagram:ring_a");

    // Deleting ring B hides it and its label (a label is not drawn without its object); restore brings both back.
    const deleted = l.remove(lesson, "ring_b", 1).receipt.result.object as { revision: number };
    expect(keys(l.find("clock drift"))).toEqual([]);
    l.restore(lesson, "ring_b", deleted.revision);
    expect(keys(l.find("clock drift"))).toEqual(expect.arrayContaining(["diagram:ring_b", "diagram:label_a"]));
  });

  it("leaves no trace of an event whose transaction rolls back", () => {
    const l = library();
    const lesson = l.lesson("Rollbacks");
    expect(() =>
      l.db.write(() => {
        l.store.appendEvent(lesson, "lesson.created", null, { lesson: { id: lesson, title: "Phantom zebra title" } });
        throw new Error("abort");
      }),
    ).toThrow("abort");
    expect(l.find("zebra").results).toEqual([]);
  });

  it("matches what a full rebuild derives from the library tables", () => {
    const l = library();
    gpsDiagram(l);
    const before = l.db.all("SELECT kind, ref_id, lesson_id, revision, label FROM search_entries ORDER BY kind, ref_id");
    const text = l.db.all("SELECT e.kind, e.ref_id, t.body, t.context FROM search_entries e JOIN search_text t ON t.rowid = e.id ORDER BY e.kind, e.ref_id");
    l.db.write(() => rebuildSearchIndex(l.db));
    expect(l.db.all("SELECT kind, ref_id, lesson_id, revision, label FROM search_entries ORDER BY kind, ref_id")).toEqual(before);
    expect(l.db.all("SELECT e.kind, e.ref_id, t.body, t.context FROM search_entries e JOIN search_text t ON t.rowid = e.id ORDER BY e.kind, e.ref_id")).toEqual(text);
  });
});

describe("equations and photo transcriptions", () => {
  it("finds stored LaTeX in messages and canvas text by any part of it, ignoring whitespace", () => {
    const l = library();
    const lesson = l.lesson("Quadratics");
    const sent = l.store.sendMessage(lesson, { commandId: cid(), kind: "message.send", text: "Why is $x^2 + 2x + 1 = (x+1)^2$ true?" } as never);
    l.create(lesson, { kind: "text", x: 0, y: 0, width: 200, height: 40, text: "Area: $$\\pi r^2$$" }, "area");

    const msg = only(l.find("$x^2+2x$"), `message:${sent.receipt.result.messageId}`);
    expect(msg.equation).toEqual({ latex: "x^2 + 2x + 1 = (x+1)^2", display: false });
    expect(only(l.find("\\pi r^2"), "diagram:area").equation).toEqual({ latex: "\\pi r^2", display: true });
    // LaTeX is case-sensitive: \Pi is not \pi.
    expect(keys(l.find("$\\Pi r$"))).not.toContain("diagram:area");
    expect(equationNeedle("clock drift")).toBeNull();
    expect(equationNeedle("$a + b$")).toBe("a+b");
    expect(equationNeedle("x^2 + y")).toBe("x^2+y");
  });

  it("finds the photographed page by an equation in its corrected transcription", () => {
    const l = library();
    const lesson = l.lesson("Handwritten algebra");
    l.db.write(() => l.db.run("INSERT INTO assets (hash, mime, size, width, height, created_at) VALUES (?, 'image/png', 10, 80, 120, 'now')", HASH));
    // Older objects can fill the neighborhood preview before the transcription.
    for (let i = 0; i < 40; i++) {
      l.create(lesson, { kind: "text", x: 10, y: 10, width: 80, height: 30, text: "Nearby note" }, `near_${i}`);
    }
    l.create(lesson, { kind: "image", x: 0, y: 0, width: 80, height: 120, assetHash: HASH, text: "" }, "photo");
    const tutor = l.tutorTurn(lesson, "Transcribe this");
    const line = l.create(lesson, { kind: "text", x: 90, y: 0, width: 160, height: 30, text: "$$2x=13$$", anchorId: "photo", transcription: { photoRevision: 1, line: 2 } }, "line2", tutor);
    l.update(lesson, "line2", line.revision, { text: "$$2x = 12$$" });

    const r = l.find("$2x=12$");
    expect(only(r, "diagram:line2").equation).toEqual({ latex: "2x = 12", display: true });
    expect(keys(l.find("2x=13"))).toEqual([]);
    // The photo itself is found by its transcription and by describing it.
    expect(keys(l.find("handwritten photo"))).toContain("diagram:photo");
    l.update(lesson, "photo", 1, { text: "Worksheet" });
    const preview = only(l.find("Worksheet"), "diagram:photo").preview;
    expect(preview?.objects.map((o) => o.id)).toEqual(expect.arrayContaining(["line2", "photo"]));
    // Deleting the photo hides its transcription too.
    l.remove(lesson, "photo", 2);
    expect(keys(l.find("2x=12"))).toEqual([]);
  });
});

describe("queries", () => {
  it("keeps the query when nothing matches, and rejects a blank or overlong query", () => {
    const l = library();
    gpsDiagram(l);
    const lesson = l.lesson("Why do snowflakes have six sides?");
    l.tutorTurn(lesson, "Why do snowflakes have six sides?");
    expect(l.find("Why do sand dunes sing?").results).toEqual([]);
    const none = l.find("  why is the sky blue  ");
    expect(none).toEqual({ query: "why is the sky blue", filter: "all", results: [] });
    expect(() => l.find("   ")).toThrow(/Enter something/);
    expect(() => l.find("x".repeat(501))).toThrow(/500 characters/);
  });

  it("treats FTS syntax in learner text as plain words", () => {
    const l = library();
    gpsDiagram(l);
    expect(() => l.find('satellite" OR NEAR(* -')).not.toThrow();
    expect(keys(l.find('"satellite" AND'))).toEqual(expect.arrayContaining(["diagram:ring_a"]));
  });

  it("snippets mark the matched words", () => {
    const l = library();
    gpsDiagram(l);
    expect(only(l.find("drift"), "diagram:label_a").snippet).toContain(`${SNIPPET_OPEN}drift`);
  });
});

describe("GET /search", () => {
  it("serves signed-in clients, validates the filter and keeps results across a restart", async () => {
    const dir = tempDir();
    let host = await startHost(dir);
    const lesson = await host.createLesson("Orbital mechanics");
    const created = await host.post(`/api/v1/lessons/${lesson}/commands`, {
      commandId: cid(), kind: "object.create", objectId: "orbit", object: { kind: "ellipse", x: 0, y: 0, width: 300, height: 180, text: "Kepler orbit" },
    });
    expect(created.status, created.text).toBe(200);

    const r = await host.get("/api/v1/search?q=kepler&filter=diagrams");
    expect(r.status, r.text).toBe(200);
    expectValid(searchResponse, r.json());
    expect(r.json().results[0]).toMatchObject({ key: "diagram:orbit", location: { kind: "object", lessonId: lesson, objectId: "orbit", revision: 1 } });

    expect((await host.get("/api/v1/search?q=kepler&filter=planets")).status).toBe(400);
    expect((await host.get("/api/v1/search?q=")).status).toBe(400);
    const signedOut = await startHost(dir === "" ? tempDir() : tempDir(), { signedIn: false });
    expect((await signedOut.get("/api/v1/search?q=kepler")).status).toBe(401);

    await host.stop();
    host = await startHost(dir);
    expect((await host.get("/api/v1/search?q=orbit")).json().results.map((x: SearchResult) => x.key)).toEqual(
      expect.arrayContaining([`lesson:${lesson}`, "diagram:orbit"]),
    );
  });
});

describe("lesson asset captions", () => {
  it("opens a caption at its transcribed placement when the same photo was placed twice", () => {
    const l = library();
    const lesson = l.lesson("Worksheet copies");
    l.db.run("INSERT INTO assets (hash, mime, size, width, height, created_at) VALUES (?, 'image/png', 10, 80, 120, 'now')", HASH);
    const photo = { kind: "image", x: 0, y: 0, width: 80, height: 120, assetHash: HASH };
    l.create(lesson, photo, "first");
    l.create(lesson, photo, "second");
    const tutor = l.tutorTurn(lesson);
    l.create(lesson, { kind: "text", x: 90, y: 0, width: 80, height: 30, text: "$$x=2$$",
      anchorId: "second", transcription: { photoRevision: 1, line: 1 } }, "line", tutor);
    updateLessonAsset(l.store, lesson, HASH, 0, { caption: "Algebra exercise" });
    const location = () => l.find("Algebra exercise", "diagrams").results[0]?.location;
    expect(location()).toEqual({ kind: "object", lessonId: lesson, objectId: "second" });
    l.remove(lesson, "line", 1);
    expect(location()).toEqual({ kind: "object", lessonId: lesson, objectId: "first" });
  });

  it("keeps identical PDF page images distinct through placement, deletion, restoration and reindexing", () => {
    const l = library();
    const lessonId = l.lesson("Worksheet");
    l.db.write(() => l.db.run("INSERT INTO assets (hash, mime, size, width, height, created_at) VALUES (?, 'image/png', 10, 80, 120, 'now')", HASH));
    const attachment = { hash: HASH, name: "Worksheet", source: "web" as const };
    const sent = l.store.sendMessage(lessonId, {
      commandId: cid(), kind: "message.send", text: "",
      attachments: [{ ...attachment, page: 1 }, { ...attachment, page: 2 }],
    });
    const messageId = sent.receipt.result.messageId as string;
    const placed = l.canvas.apply(lessonId, {
      commandId: cid(), kind: "asset.place", hash: HASH, page: 2, x: 0, y: 0,
    }, LEARNER);
    const objectId = (placed.receipt.result.object as { id: string }).id;
    updateLessonAsset(l.store, lessonId, HASH, 1, { caption: "Basalt" });
    updateLessonAsset(l.store, lessonId, HASH, 2, { caption: "Quartz" });
    const first = { kind: "message", lessonId, messageId, attachment: { hash: HASH, page: 1 } };
    const second = { kind: "object", lessonId, objectId };
    expect(l.find("basalt").results[0]?.location).toEqual(first);
    expect(l.find("quartz", "diagrams").results[0]?.location).toEqual(second);

    const asset = lessonAssets(l.store, lessonId).find(({ page }) => page === 2)!;
    removeLessonAsset(l.store, lessonId, HASH, 2, asset.confirmation);
    expect(l.find("quartz").results).toEqual([]);
    expect(l.find("basalt").results[0]?.location).toEqual(first);

    l.remove(lessonId, objectId, 1);
    l.store.completeTurn(sent.receipt.result.turnId as string, "Let's look at the worksheet.", null);
    l.store.sendMessage(lessonId, { commandId: cid(), kind: "message.send", text: "", attachments: [{ ...attachment, page: 2 }] });
    expect(l.find("quartz").results[0]?.location).toEqual({ ...first, attachment: { hash: HASH, page: 2 } });
    l.restore(lessonId, objectId, 2);
    expect(l.find("quartz").results[0]?.location).toEqual(second);
    l.db.write(() => rebuildSearchIndex(l.db));
    expect(l.find("quartz").results[0]?.location).toEqual(second);
    updateLessonAsset(l.store, lessonId, HASH, 2, { caption: "" });
    expect(l.find("quartz").results).toEqual([]);
  });

  it.each([
    { version: "0053", pending: ["0058_selected_question.sql", "0059_asset_captions.sql", "0060_bank_objective_lesson.sql", "0061_remote_devices.sql"] },
    { version: "0058", pending: ["0059_asset_captions.sql", "0060_bank_objective_lesson.sql", "0061_remote_devices.sql"] },
  ])("upgrades a populated $version library with its asset names, search entries and view state intact", ({ version, pending }) => {
    const db = new Database(":memory:");
    try {
      db.migrate(MIGRATIONS.filter(([name]) => name.slice(0, 4) <= version));
      const store = new Store(db);
      const canvas = new CanvasStore(store);
      const lessonId = store.createLesson(cid(), "Archimedes").receipt.lessonId;
      const clientId = "web_lever";
      const view = { viewport: { x: 10, y: 20, zoom: 1.5 }, selectedObjectId: null, split: 0.4 };
      db.write(() => {
        db.run("INSERT INTO assets (hash, mime, size, width, height, created_at) VALUES (?, 'image/png', 10, 80, 120, 'now')", HASH);
        db.run("INSERT INTO lesson_assets (lesson_id, asset_hash, name, source, added_at) VALUES (?, ?, 'Lever drawing', 'web', 'now')", lessonId, HASH);
        db.run(`INSERT INTO view_states (client_id, lesson_id, viewport_x, viewport_y, viewport_zoom, split, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'now')`, clientId, lessonId, view.viewport.x, view.viewport.y, view.viewport.zoom, view.split);
      });
      if (version === "0058") canvas.saveView(lessonId, clientId, { ...view, selectedQuestionId: "lever-step" });

      expect(db.migrate()).toEqual(pending);
      expect(db.migrate()).toEqual([]);
      expect(canvas.view(lessonId, clientId)).toMatchObject({
        ...view, selectedQuestionId: version === "0058" ? "lever-step" : null,
      });
      expect(lessonAssets(store, lessonId)[0]).toMatchObject({ name: "Lever drawing", caption: "" });
      const search = new LibrarySearch(db);
      expect(search.search("archimedes").results[0]?.key).toBe(`lesson:${lessonId}`);
      updateLessonAsset(store, lessonId, HASH, 0, { caption: "Counterweight" });
      expect(search.search("counterweight").results[0]?.title).toBe("Lever drawing");
    } finally {
      db.close();
    }
  });
});

describe("migration 0018", () => {
  it("rebuilds the index for a library made before search", async () => {
    const dir = tempDir();
    const host = await startHost(dir);
    const lesson = await host.createLesson("Old library lesson about pendulums");
    await host.post(`/api/v1/lessons/${lesson}/commands`, {
      commandId: cid(), kind: "object.create", objectId: "bob", object: { kind: "ellipse", x: 0, y: 0, width: 40, height: 40, text: "pendulum bob $T=2\\pi\\sqrt{L/g}$" },
    });
    await host.stop();

    // Remove the derived search tables as if this library predated search.
    const db = new Database(`${dir}/library.sqlite3`);
    try {
      db.write(() => {
        db.conn.exec("DROP TRIGGER search_entries_forget; DROP TABLE search_text; DROP TABLE search_latex; DROP TABLE search_entries; ALTER TABLE lesson_assets DROP COLUMN caption;");
        db.run("DELETE FROM schema_migrations WHERE version IN (18, 29, 59)");
      });
      expect(db.migrate()).toEqual(["0018_library_search.sql", "0029_notebook_search.sql", "0059_asset_captions.sql"]);
      const search = new LibrarySearch(db);
      expect(search.search("pendulums").results.map((x) => x.key)).toEqual(expect.arrayContaining([`lesson:${lesson}`, "diagram:bob"]));
      expect(search.search("\\sqrt{L/g}").results[0]).toMatchObject({ key: "diagram:bob", equation: { latex: "T=2\\pi\\sqrt{L/g}" } });
      expect(db.migrate()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("applies over the question bank migration with the foreign keys intact", () => {
    const db = new Database(":memory:");
    try {
      db.migrate(MIGRATIONS.filter(([name]) => !["0018_library_search.sql", "0029_notebook_search.sql", "0059_asset_captions.sql"].includes(name)));
      expect(db.migrate()).toEqual(["0018_library_search.sql", "0029_notebook_search.sql", "0059_asset_captions.sql"]);
      expect(db.get("SELECT COUNT(*) AS n FROM search_entries")?.n).toBe(0);
    } finally {
      db.close();
    }
  });
});
