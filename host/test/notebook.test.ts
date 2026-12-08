import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DemoAdapter, gpsIds } from "@learnt/bridge";
import { fromSnapshot, applyEvent, type LessonCommand, type NotebookBlockInput, type SearchResult } from "@learnt/protocol";
import { Database, MIGRATIONS } from "../src/db.ts";
import { lessonCommand, lessonEvent, lessonSnapshot, notebookPage, notebookPosition, searchResponse } from "../src/protocol.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

type Intent = LessonCommand extends infer C ? C extends LessonCommand ? Omit<C, "commandId"> : never : never;
const command = (host: Running, lesson: string, intent: Intent, commandId = cid()) =>
  host.post(`/api/v1/lessons/${lesson}/commands`, { ...intent, commandId });

const passage: NotebookBlockInput = { kind: "passage", id: "p1", text: "Use $r=ct$.\n\n$$r=c(t_2-t_1)$$" };

describe("editable notebook", () => {
  it("migrates an existing library and keeps page order and per-client position after a restart", async () => {
    const dataDir = tempDir();
    const db = new Database(join(dataDir, "library.sqlite3"));
    db.migrate(MIGRATIONS.slice(0, MIGRATIONS.findIndex(([name]) => name === "0016_notebook.sql")));
    db.close();
    const host = await startHost(dataDir);
    const lesson = await host.createLesson();
    const url = `/api/v1/lessons/${lesson}/notebook/position?client=reader`;
    for (const id of ["first", "second"]) {
      const result = await command(host, lesson, { kind: "notebook.compose", pageId: id, title: id, blocks: [passage] });
      expect(result.status, result.text).toBe(200);
      expectValid(notebookPage, result.json().result.page);
    }
    const order = { kind: "notebook.reorder", pageId: "second", direction: -1, expectedOrder: ["first", "second"] } as const;
    const moved = await command(host, lesson, { ...order, expectedOrder: [...order.expectedOrder] });
    expect(moved.json().result.pageIds).toEqual(["second", "first"]);
    expect((await command(host, lesson, { ...order, expectedOrder: [...order.expectedOrder] })).status).toBe(409);
    const position = { pageId: "second", scrollTop: 347 };
    const save = await host.request("PUT", url, { headers: { origin: host.origin }, body: position });
    expect(save.status, save.text).toBe(200);
    expectValid(notebookPosition, save.json().position);
    expect((await host.get(url.replace("reader", "another"))).json().position).toBeNull();

    await host.stop();
    const restarted = await startHost(dataDir);
    const saved = await restarted.snapshot(lesson);
    const equations = await restarted.get(`/api/v1/lessons/${lesson}/equations?q=r%3Dct`);
    expect(equations.json().matches).toHaveLength(2);
    expect(equations.json().matches).toEqual(expect.arrayContaining(["first", "second"].map((id) =>
      ({ kind: "notebook", id, latex: "r=ct", display: false }))));
    expectValid(lessonSnapshot, saved);
    expect(saved.notebook?.map((page) => page.id)).toEqual(["second", "first"]);
    expect(saved.notebook?.[0]?.blocks[0]).toMatchObject(passage);
    const search = (await restarted.get("/api/v1/search?q=r%3Dct&filter=lessons")).json();
    expectValid(searchResponse, search);
    expect(search.results.map((hit: SearchResult) => hit.location)).toEqual(expect.arrayContaining(["first", "second"].map((pageId) =>
      ({ kind: "notebook", lessonId: lesson, pageId, blockId: passage.id, passageRevision: 1 }))));

    expect((await restarted.get(url)).json().position).toEqual(position);
  });

  it("groups tutor edits under a receipt, attributes them, checks stale revisions, and replays undo once", async () => {
    const fake = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor: fake });
    const lesson = await host.createLesson();
    const initial = await host.snapshot(lesson);
    const send = await host.send(lesson, "Compose the page");
    const turnId = send.json().result.turnId;
    await vi.waitFor(() => expect(fake.sinks.has(turnId)).toBe(true));
    const tool = fake.sinks.get(turnId)!.tool!;
    const create = { name: "compose_notebook", actionId: "one-edit", args: { pageId: "notes", title: "Measurements", blocks: [passage] } };
    const first = tool(create);
    expect(first).toMatchObject({ ok: true, value: {
      createdBy: "tutor", revision: 1, source: { turnId, messageId: send.json().result.messageId },
      blocks: [{ author: "tutor", kind: "passage", text: passage.text }],
    } });
    expect(tool(create)).toEqual(first);
    expect(tool({ ...create, args: { ...create.args, title: "Different" } })).toMatchObject({ ok: false, code: "command_id_reused" });
    const second = tool({ ...create, actionId: "two", args: { pageId: "notes", expectedRevision: 1, title: "Ranging" } });
    expect(second).toMatchObject({ ok: true, value: { title: "Ranging", revision: 2 } });
    const stale = await command(host, lesson, { kind: "notebook.compose", pageId: "notes", expectedRevision: 1, blocks: [{ ...passage, text: "My unsaved draft" }] });
    expect(stale.json().error.code).toBe("stale_revision");
    const undoId = cid();
    const undo = { kind: "notebook.undo", pageId: "notes", expectedRevision: 2 } as const;
    const restored = await command(host, lesson, undo, undoId);
    expect(restored.json().result.page).toMatchObject({ revision: 3, title: "Measurements", blocks: [{ author: "tutor" }], author: "learner" });
    expect((await command(host, lesson, undo, undoId)).json()).toEqual(restored.json());
    const revised = await command(host, lesson, { kind: "notebook.compose", pageId: "notes", expectedRevision: 3, blocks: [{ ...passage, text: "My measured range" }] });
    expect(revised.json().result.page.blocks).toMatchObject([{ author: "learner", createdBy: "tutor", source: { turnId } }]);
    expect((await host.get(`/api/v1/lessons/${lesson}/notebook/pages/notes/revisions/1`)).json().page.blocks[0]).toMatchObject(passage);

    const socket = await host.connect();
    const frames = await socket.subscribe(lesson, initial.latestSequence);
    const events = frames.flatMap((frame) => frame.kind === "event" ? [frame.event] : []);
    events.forEach((event) => expectValid(lessonEvent, event));
    expect(events.filter((event) => event.type === "notebook.page_changed")).toHaveLength(4);
    expect(events.reduce(applyEvent, fromSnapshot(initial)).notebook).toEqual((await host.snapshot(lesson)).notebook);
    await socket.close();
  });

  it("undoes a created page durably and will not recreate it on a retry of the same exchange", async () => {
    const dataDir = tempDir();
    const fake = new FakeAdapter({ auto: false });
    const host = await startHost(dataDir, { tutor: fake });
    const lesson = await host.createLesson();
    const before = await host.snapshot(lesson);
    const turnId = (await host.send(lesson, "Save this in my notebook")).json().result.turnId;
    await vi.waitFor(() => expect(fake.sinks.has(turnId)).toBe(true));
    const call = { name: "compose_notebook", actionId: "compose", args: { pageId: "tutor-page", title: "Note", blocks: [passage] } };
    const outcome = fake.sinks.get(turnId)!.tool!(call);
    expect(outcome.ok).toBe(true);
    const socket = await host.connect();
    const initialFrames = await socket.subscribe(lesson, before.latestSequence);
    const initialEvents = initialFrames.flatMap((frame) => frame.kind === "event" ? [frame.event] : []);
    const pageEvents = initialEvents.filter((event) => event.type === "notebook.page_changed");
    expect(pageEvents).toHaveLength(1);
    const client = initialEvents.reduce(applyEvent, fromSnapshot(before));
    expect(client.notebook).toHaveLength(1);
    await socket.close();
    const undoId = cid();
    const undoIntent = { kind: "notebook.undo", pageId: "tutor-page", expectedRevision: 1 } as const;
    await host.stop();
    const reopened = await startHost(dataDir);
    const undo = await command(reopened, lesson, undoIntent, undoId);
    expect(undo.json().result).toEqual({ pageId: "tutor-page", page: null });
    expect((await reopened.get("/api/v1/search?q=r%3Dct")).json().results).toEqual([]);
    await reopened.stop();

    const nextFake = new FakeAdapter({ auto: false });
    const restarted = await startHost(dataDir, { tutor: nextFake });
    const retry = await command(restarted, lesson, { kind: "turn.retry", turnId });
    const nextTurn = retry.json().result.turnId;
    await vi.waitFor(() => expect(nextFake.sinks.has(nextTurn)).toBe(true));
    const sequence = (await restarted.snapshot(lesson)).latestSequence;
    const replay = nextFake.sinks.get(nextTurn)!.tool!;
    expect(replay({ ...call, actionId: "new-transport-id" })).toEqual(outcome);
    expect(replay({ ...call, actionId: "redelivered-again" })).toEqual(outcome);
    expect(replay({
      ...call, actionId: "recreated", args: { ...call.args, pageId: "different-page-id" },
    })).toMatchObject({ ok: false, code: "composition_undone" });
    expect((await command(restarted, lesson, undoIntent, undoId)).json()).toEqual(undo.json());
    const reconnected = await restarted.connect();
    const frames = await reconnected.subscribe(lesson, client.sequence);
    const events = frames.flatMap((frame) => frame.kind === "event" ? [frame.event] : []);
    expect(events.filter((event) => event.type === "notebook.page_changed")).toMatchObject([
      { commandId: undoId, result: { pageId: "tutor-page", page: null } },
    ]);
    const resumed = events.reduce(applyEvent, client);
    expect(resumed.notebook).toEqual([]);
    expect(applyEvent(resumed, pageEvents[0]!).notebook).toEqual([]);
    expect(await restarted.snapshot(lesson)).toMatchObject({ notebook: [], latestSequence: sequence });
    await reconnected.close();
  });

  it("paginates earlier wording for one passage by the revision that introduced it", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const history = `/api/v1/lessons/${lesson}/notebook/pages/notes/passages/p1/history`;
    const compose = { kind: "notebook.compose", pageId: "notes" } as const;
    await command(host, lesson, { ...compose, title: "Before rename", blocks: [passage] });
    const rename = await command(host, lesson, { ...compose, expectedRevision: 1, title: "After rename" });
    expect(rename.status).toBe(200);
    for (let revision = 3; revision <= 13; revision++) {
      const saved = await command(host, lesson, { ...compose, expectedRevision: revision - 1, blocks: [
        { ...passage, text: `Wording at revision ${revision}` },
        { ...passage, id: "other", text: `Neighboring passage ${revision}` },
      ] });
      expect(saved.status, saved.text).toBe(200);
    }
    const firstPage = await host.get(`${history}?revision=13`);
    expect(firstPage.status, firstPage.text).toBe(200);
    expect(firstPage.json()).toEqual({
      beforeRevision: 3,
      versions: Array.from({ length: 10 }, (_, i) => ({
        revision: 12 - i, text: `Wording at revision ${12 - i}`, author: "learner",
      })),
    });
    expect((await host.get(`${history}?revision=13&beforeRevision=3`)).json()).toEqual({
      beforeRevision: null, versions: [{ revision: 1, text: passage.text, author: "learner" }],
    });
    expect((await host.get(`${history}?revision=2`)).json()).toEqual({ beforeRevision: null, versions: [] });
    expect((await host.get(`${history.replace("/p1/", "/other/")}?revision=2`)).status).toBe(404);
  });

  it("keeps live placements linked after renaming a tutor ring and preserves the original attempt and exchange", async () => {
    const host = await startHost(tempDir(), { tutor: new DemoAdapter(1) });
    const lesson = await host.createLesson("GPS");
    await host.send(lesson, "Teach me GPS trilateration");
    const gps = await host.waitSettled(lesson);
    const ids = gpsIds(lesson);
    const original = gps.objects.find((object) => object.id === ids.ring("a"))!;
    const submit = await command(host, lesson, { kind: "question.submit", questionId: ids.step("ab"), questionVersion: 1, markIds: [] });
    expect(submit.status, submit.text).toBe(200);
    const attemptId = submit.json().result.attempt.id;
    await host.send(lesson, "Compose a notebook page");
    const composed = await host.waitSettled(lesson);
    const page = composed.notebook![0]!;
    expect(page).toMatchObject({ author: "tutor", blocks: [
      { kind: "passage", text: expect.stringMatching(/\$r=ct\$[\s\S]*\$\$r=/) },
      { kind: "diagram", objectIds: expect.arrayContaining([original.id]) },
    ] });

    const search = async (query: string) =>
      (await host.get(`/api/v1/search?q=${encodeURIComponent(query)}`)).json().results as SearchResult[];
    const match = (await search("r=ct")).find((hit) => hit.kind === "notebook");
    expect(match?.location).toEqual({
      kind: "notebook", lessonId: lesson, pageId: page.id, blockId: page.blocks[0]!.id, passageRevision: page.revision,
    });

    const rename = await command(host, lesson, {
      kind: "notebook.compose", pageId: page.id, expectedRevision: page.revision, title: "Receiver geometry",
    });
    expect(rename.status, rename.text).toBe(200);
    const renamedLocation = { ...match?.location, passageRevision: page.revision + 1 };
    expect((await search("r=ct")).find((hit) => hit.kind === "notebook")).toMatchObject({
      title: "Receiver geometry", location: renamedLocation,
    });
    const label = await command(host, lesson, { kind: "object.label", objectId: original.id, expectedRevision: original.revision, text: "Calibrated receiver range" });
    expect(label.status, label.text).toBe(200);
    expect(label.json().result.object).toMatchObject({ id: original.id, createdBy: "tutor", author: "learner", text: "Calibrated receiver range" });
    expect((await host.snapshot(lesson)).notebook![0]).toEqual(rename.json().result.page);
    expect((await search("calibrated")).find((hit) => hit.kind === "notebook")).toMatchObject({
      title: "Receiver geometry",
      location: { kind: "notebook", lessonId: lesson, pageId: page.id, blockId: page.blocks[1]!.id },
      preview: { objects: expect.arrayContaining([expect.objectContaining({ id: original.id, text: "Calibrated receiver range" })]) },
    });
    expect((await search("r=ct")).find((hit) => hit.kind === "notebook")?.location).toEqual(renamedLocation);
    const historical = (await host.get(`/api/v1/lessons/${lesson}/attempts/${attemptId}`)).json();
    const fromExchange = (await host.get(`/api/v1/lessons/${lesson}/canvas?atSequence=${page.source!.canvasSequence}`)).json();
    expect(historical.objects.find((object: { id: string }) => object.id === original.id)).toEqual(original);
    expect(fromExchange.objects.find((object: { id: string }) => object.id === original.id)).toEqual(original);
  });

  it("backfills existing notebook passages when applying migration 0029", async () => {
    const dataDir = tempDir();
    const host = await startHost(dataDir);
    const lessonId = await host.createLesson();
    await command(host, lessonId, { kind: "notebook.compose", pageId: "notes", title: "Field recordings", blocks: [
      { kind: "passage", id: "setup", text: "Microphone calibration needs a reference tone." },
    ] });
    await host.stop();

    const db = new Database(join(dataDir, "library.sqlite3"));
    db.write(() => {
      db.conn.exec("DROP TRIGGER search_entries_forget; DROP TABLE search_entries; DROP TABLE search_text; DROP TABLE search_latex;");
      const [, searchSql, populate] = MIGRATIONS.find(([name]) => name === "0018_library_search.sql")!;
      db.conn.exec(searchSql);
      populate?.(db);
      db.run("DELETE FROM schema_migrations WHERE version = 29");
    });
    expect(db.migrate()).toEqual(["0029_notebook_search.sql"]);
    db.close();

    const restarted = await startHost(dataDir);
    const search = (await restarted.get("/api/v1/search?q=microphone")).json();
    expectValid(searchResponse, search);
    expect(search.results[0]).toMatchObject({
      title: "Field recordings", location: { kind: "notebook", lessonId, pageId: "notes", blockId: "setup" },
    });
  });

  it("rejects out-of-lesson placements and rolls back the page and event if the receipt write fails", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const other = await host.createLesson();
    const ring = await command(host, other, { kind: "object.create", object: { kind: "ring", x: 5, y: 5, width: 10, height: 10 } });
    const original = await host.snapshot(lesson);
    expect((await command(host, lesson, {
      kind: "notebook.compose", pageId: "cross-lesson", title: "Diagram",
      blocks: [{ kind: "diagram", id: "placement", objectIds: [ring.json().result.objectId] }],
    })).status).toBe(404);
    const commandId = cid();
    host.host.db.conn.exec(`CREATE TEMP TRIGGER fail_notebook BEFORE INSERT ON command_receipts
      WHEN NEW.kind = 'notebook.compose' BEGIN SELECT RAISE(ABORT, 'test rollback'); END`);
    const create = { kind: "notebook.compose", pageId: "with-math", blocks: [passage] } as const;
    expect((await command(host, lesson, { ...create, blocks: [...create.blocks] }, commandId)).status).toBe(500);
    expect(await host.snapshot(lesson)).toEqual(original);
    host.host.db.conn.exec("DROP TRIGGER fail_notebook");
    expect((await command(host, lesson, { ...create, blocks: [...create.blocks] }, commandId)).status).toBe(200);
  });

  it("rejects authored and malformed client payloads before writing", () => {
    const base = { commandId: "c", kind: "notebook.compose", pageId: "notes", title: "My page" };
    expectValid(lessonCommand, base);
    expect(lessonCommand({ ...base, source: { turnId: "forged" } }, "command")).toMatch(/unexpected field/);
    expect(lessonCommand({ ...base, expectedRevision: 0 }, "command")).toMatch(/≥ 1/);
    expect(lessonCommand({ ...base, blocks: [{ kind: "diagram", id: "diagram", objectIds: [] }] }, "command")).toMatch(/1 to 12/);
    expect(notebookPosition({ pageId: "notes", scrollTop: -1 }, "position")).toMatch(/≥ 0/);
  });
});
