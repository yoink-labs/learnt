import { expect, it, vi } from "vitest";
import type { ChessAnalysis } from "@learnt/protocol";
import { CanvasStore, LEARNER } from "../src/canvas.ts";
import { ChessAnalysisStore } from "../src/chessAnalysis.ts";
import { dbPath } from "../src/config.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { PackageStore } from "../src/packages.ts";
import { CommandRejected, Store } from "../src/store.ts";
import { cid, startHost, tempDir } from "./harness.ts";

it("persists a delayed search at its accepted revision and coalesces duplicate requests", async () => {
  const directory = tempDir();
  const host = await startHost(directory);
  const db = host.host.db;
  const canvas = new CanvasStore(new Store(db, "demo"));
  const lessonId = await host.createLesson("Chess study");
  const otherLesson = await host.createLesson("Other study");
  const lessonPath = `/api/v1/lessons/${lessonId}`;
  const source = { type: "catalog", kind: "capability", id: "chess", version: "1.0.0" };
  const preview = await host.post("/api/v1/catalog/preview", source);
  const install = await host.post("/api/v1/catalog/install", {
    kind: "package.install", commandId: cid(), source, previewToken: preview.json().token,
  });
  expect(install.status, install.text).toBe(200);
  const createBoard = async () => {
    const response = await host.post(`${lessonPath}/commands`, {
      kind: "object.create", commandId: cid(), chessSource: { format: "standard" },
      object: { kind: "chess", x: 10, y: 10, width: 550, height: 400 },
    });
    expect(response.status, response.text).toBe(200);
    return String(response.json().result.objectId);
  };
  const objectId = await createBoard();
  const otherBoard = await createBoard();
  let completeSearch!: (result: ChessAnalysis) => void;
  const promise = new Promise<ChessAnalysis>((resolve) => { completeSearch = resolve; });
  const analyze = vi.fn().mockReturnValueOnce(promise);
  const analyses = new ChessAnalysisStore(db, canvas, { analyze });
  const original = canvas.current(lessonId, objectId).chess!;
  const first = analyses.analyze(lessonId, objectId, 1);
  const duplicate = analyses.analyze(lessonId, objectId, 1);
  expect(analyze.mock.calls).toEqual([[original]]);
  await expect(analyses.analyze(otherLesson, objectId, 1)).rejects.toMatchObject({ code: "not_found" });

  const move = await host.post(`${lessonPath}/commands`, {
    kind: "object.update", commandId: cid(), objectId, expectedRevision: 1, patch: { chessMove: "e2e4" },
  });
  expect(move.status, move.text).toBe(200);
  await expect(analyses.analyze(lessonId, objectId, 1)).rejects.toMatchObject({ code: "stale_revision" });
  analyze.mockRejectedValueOnce(new CommandRejected("chess_busy", "Search in progress", 429));
  await expect(analyses.analyze(lessonId, objectId, 2)).rejects.toMatchObject({ code: "chess_busy" });
  expect(analyses.list(lessonId, objectId)).toEqual([]);

  const search: ChessAnalysis = {
    engine: "Stockfish test result", packageVersion: "0.10.0", startingFen: original.fen,
    recommended: {
      score: { kind: "cp", value: 12 }, depth: 10, checkmate: false,
      moves: [{ uci: "e2e4", san: "e4", fen: canvas.current(lessonId, objectId).chess!.fen }],
    },
    played: null,
  };
  completeSearch(search);
  const saved = { ...search, objectId, revision: 1 };
  expect(await Promise.all([first, duplicate])).toEqual([saved, saved]);
  expect(analyses.list(lessonId, otherBoard)).toEqual([]);

  const comparison = { ...search, played: search.recommended };
  analyze.mockResolvedValueOnce(comparison);
  expect(await analyses.analyze(lessonId, objectId, 2)).toEqual({ ...comparison, objectId, revision: 2 });
  expect(await analyses.analyze(lessonId, objectId, 2)).toEqual({ ...comparison, objectId, revision: 2 });
  expect(analyze).toHaveBeenCalledTimes(3);

  await host.stop();
  const reopened = await startHost(directory);
  const history = await reopened.request("GET", `${lessonPath}/chess-analysis?objectId=${objectId}`);
  expect(history.status, history.text).toBe(200);
  expect(history.json()).toEqual({ analyses: [{ ...comparison, objectId, revision: 2 }, saved], capabilityAvailable: true });
  expect((await reopened.request("GET", `/api/v1/lessons/${otherLesson}/chess-analysis?objectId=${objectId}`)).status).toBe(404);
  expect((await reopened.snapshot(lessonId)).objects.find((board) => board.id === objectId)?.revision).toBe(2);
});

const chessMigration = "0043_chess_analysis.sql";
const lifecycleMigration = "0045_learning_lifecycle.sql";
const chessPackage = { type: "catalog", kind: "capability", id: "chess", version: "1.0.0" } as const;

it.each([
  { installed: chessMigration, pending: lifecycleMigration },
  { installed: lifecycleMigration, pending: chessMigration },
])("upgrades a populated library with $installed and preserves chess across the lesson lifecycle", async ({ installed, pending }) => {
  const directory = tempDir();
  const before = new Database(dbPath({ dataDir: directory }));
  const seed = async () => {
    before.migrate(MIGRATIONS.filter(([name]) => name !== pending));
    const store = new Store(before, "demo");
    const packages = new PackageStore(before);
    packages.install({ kind: "package.install", commandId: cid(), source: chessPackage, previewToken: packages.preview(chessPackage).token });
    const canvas = new CanvasStore(store, packages);
    const addBoard = (title: string) => {
      const lessonId = store.createLesson(cid(), title).receipt.lessonId;
      const added = canvas.apply(lessonId, {
        kind: "object.create", commandId: cid(), chessSource: { format: "standard" },
        object: { kind: "chess", x: 0, y: 0, width: 500, height: 400 },
      }, LEARNER);
      return { lessonId, boardId: String(added.receipt.result.objectId) };
    };
    const owned = addBoard("Chess to manage");
    const unrelated = addBoard("Independent chess lesson");
    const board = canvas.current(owned.lessonId, owned.boardId);
    const search: ChessAnalysis = {
      engine: "Fixture engine", packageVersion: "0.10.0", startingFen: board.chess!.fen,
      recommended: { score: { kind: "cp", value: 12 }, depth: 10, checkmate: false, moves: [] },
      played: null,
    };
    if (installed === chessMigration) {
      const analyses = new ChessAnalysisStore(before, canvas, { analyze: async () => search });
      await analyses.analyze(owned.lessonId, owned.boardId, 1);
      await analyses.analyze(unrelated.lessonId, unrelated.boardId, 1);
    } else {
      before.run("UPDATE lessons SET archived_at = ? WHERE id = ?", "2026-01-01T00:00:00.000Z", owned.lessonId);
    }
    return { owned, unrelated, board, search };
  };
  const { owned, unrelated, board, search } = await seed().finally(() => before.close());
  const host = await startHost(directory);
  const db = host.host.db;
  expect(db.all("SELECT name FROM schema_migrations WHERE version IN (43, 45) ORDER BY version").map(({ name }) => name))
    .toEqual([chessMigration, lifecycleMigration]);
  expect(db.all("PRAGMA foreign_key_check")).toEqual([]);

  const archives = (archived: boolean, expectedSequence: number) => host.post("/api/v1/settings/commands", {
    kind: "learning.lesson_archive", commandId: cid(), expectedSequence, id: owned.lessonId, archived,
  });
  const lessons = async () => (await host.get("/api/v1/lessons")).json().lessons.map(({ id }: { id: string }) => id);
  const history = async ({ lessonId, boardId }: typeof owned) =>
    (await host.get(`/api/v1/lessons/${lessonId}/chess-analysis?objectId=${boardId}`)).json().analyses;
  const saved = { ...search, objectId: owned.boardId, revision: 1 };
  const canvas = new CanvasStore(new Store(db));
  const analyses = new ChessAnalysisStore(db, canvas, { analyze: async () => search });

  if (installed === chessMigration) {
    expect(await history(owned)).toEqual([saved]);
    expect((await archives(true, 0)).status).toBe(200);
  } else {
    expect(await lessons()).toEqual([unrelated.lessonId]);
    expect(await history(owned)).toEqual([]);
    await analyses.analyze(owned.lessonId, owned.boardId, 1);
    await analyses.analyze(unrelated.lessonId, unrelated.boardId, 1);
  }
  expect(await history(owned)).toEqual([saved]);
  expect(await lessons()).toEqual([unrelated.lessonId]);
  expect((await archives(false, installed === chessMigration ? 1 : 0)).status).toBe(200);
  expect(await lessons()).toContain(owned.lessonId);
  expect((await host.snapshot(owned.lessonId)).objects).toContainEqual(board);
  expect(await history(owned)).toEqual([saved]);
  const unrelatedHistory = await history(unrelated);
  expect(unrelatedHistory).toEqual([{ ...search, objectId: unrelated.boardId, revision: 1 }]);

  const deletionPath = (lessonId: string) => `/api/v1/library/data/lessons/${lessonId}`;
  const remove = (lessonId: string, confirmation: string) => host.request("DELETE", deletionPath(lessonId), {
    headers: { origin: host.origin, "if-match": `"${confirmation}"` },
  });
  const move = await host.post(`/api/v1/lessons/${owned.lessonId}/commands`, {
    kind: "object.update", commandId: cid(), objectId: owned.boardId, expectedRevision: 1, patch: { chessMove: "e2e4" },
  });
  expect(move.status, move.text).toBe(200);
  const preview = (await host.get(deletionPath(owned.lessonId))).json();
  expect(preview).toMatchObject({ blocked: null, chessAnalyses: 1 });
  const lastSequence = (await host.snapshot(owned.lessonId)).latestSequence;
  await analyses.analyze(owned.lessonId, owned.boardId, 2);
  expect((await host.snapshot(owned.lessonId)).latestSequence).toBe(lastSequence);
  expect((await remove(owned.lessonId, preview.confirmation)).json().error.code).toBe("lesson_changed");
  const current = (await host.get(deletionPath(owned.lessonId))).json();
  expect(current).toMatchObject({ blocked: null, chessAnalyses: 2 });
  expect((await remove(unrelated.lessonId, current.confirmation)).json().error.code).toBe("lesson_changed");
  expect((await remove(owned.lessonId, current.confirmation)).status).toBe(200);
  expect((await host.get(`/api/v1/lessons/${owned.lessonId}/snapshot`)).status).toBe(404);
  expect(db.all("SELECT object_id, revision FROM chess_analyses")).toEqual([{ object_id: unrelated.boardId, revision: 1 }]);
  expect(await history(unrelated)).toEqual(unrelatedHistory);
  expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
});
