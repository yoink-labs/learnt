import { expect, it, vi } from "vitest";
import type { ChessAnalysis } from "@learnt/protocol";
import { CanvasStore } from "../src/canvas.ts";
import { ChessAnalysisStore } from "../src/chessAnalysis.ts";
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
