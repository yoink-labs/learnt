import { Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { CHESS_MAX_VARIATIONS, type ChessAnalysis, type ChessSource, type ObjectCommandResult, type PackagePreview, type UpdateObjectCommand } from "@learnt/protocol";
import { CanvasStore, LEARNER } from "../src/canvas.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { Store } from "../src/store.ts";
import { changeChess, verifyChess } from "../src/chessRules.ts";
import { canvasObject } from "../src/protocol.ts";
import { runTerminal } from "../src/terminal.ts";
import { connectTerminal, listenForTerminal } from "../src/terminalLaunch.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

const api = "/api/v1";
const source = { type: "catalog", kind: "capability", id: "chess", version: "1.0.0" };
const fenSource = (value: string): ChessSource => ({ format: "fen", value, citation: "Practice study, chapter 1" });
const mate = "7k/5Q2/6K1/8/8/8/8/8 w - - 0 1";

async function installChess(host: Running) {
  const preview = await host.post(api + "/catalog/preview", source);
  expect(preview.status, preview.text).toBe(200);
  const { token, issues, manifest } = preview.json() as PackagePreview;
  expect(issues).toEqual([]);
  expect(manifest).toMatchObject({ engine: { kind: "npm-wasm", package: "stockfish.wasm", version: "0.10.0" } });
  const installed = await host.post(api + "/catalog/install", { kind: "package.install", commandId: cid(), source, previewToken: token });
  expect(installed.status, installed.text).toBe(200);
}

function addBoard(host: Running, lessonId: string, chessSource: ChessSource = { format: "standard" }) {
  return host.post(`${api}/lessons/${lessonId}/commands`, {
    kind: "object.create", commandId: cid(), chessSource, object: { kind: "chess", x: 12, y: 54, width: 550, height: 400 },
  });
}

describe("verified chess on the canvas", () => {
  it("migrates existing canvas objects, revisions and foreign key references", () => {
    const db = new Database(":memory:");
    try {
      db.migrate(MIGRATIONS.filter(([name]) => name !== "0022_chess.sql"));
      const store = new Store(db, "demo");
      const lessonId = store.createLesson(cid(), "Older classroom").receipt.lessonId;
      const canvas = new CanvasStore(store);
      const added = canvas.apply(lessonId, {
        kind: "object.create", commandId: cid(), object: { kind: "text", x: 0, y: 0, width: 200, height: 60, text: "Existing note" },
      }, LEARNER);
      const id = String(added.receipt.result.objectId);
      db.run("INSERT INTO coaching_sessions VALUES (?, ?, ?, ?)", lessonId, id, "{}", "{}");
      const revisions = canvas.revisions(lessonId, id);
      expect(db.migrate()).toEqual(["0022_chess.sql"]);
      expect(canvas.revisions(lessonId, id)).toEqual(revisions);
      expect(canvas.current(lessonId, id).text).toBe("Existing note");
      expect(db.get("SELECT object_id FROM coaching_sessions WHERE lesson_id = ?", lessonId)?.object_id).toBe(id);
    } finally {
      db.close();
    }
  });

  it("rejects impossible positions, verifies a PGN main line, and supports legal special moves", () => {
    expect(() => verifyChess(fenSource("8/8/8/8/8/8/8/8 w - - 0 1"))).toThrow("could not be verified");
    expect(() => verifyChess(fenSource("8/8/8/8/8/6k1/8/4K3 w K - 0 1"))).toThrow("Castling");
    expect(() => verifyChess(fenSource("8/8/8/8/8/6k1/8/4K3 w - e6 0 1"))).toThrow("en passant");
    expect(() => verifyChess(fenSource("8/8/8/8/8/6k1/7P/7K w - - 0 1"))).toThrow("side that just moved");
    expect(() => verifyChess({ format: "pgn", value: "1. e4 e5 2. Qh9", citation: "Study" })).toThrow("could not be verified");
    const imported = verifyChess({ format: "pgn", value: "1. e4 e5 2. Nf3 Nc6 *", citation: "Study chapter 2" });
    expect(imported.fen).toBe("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3");
    expect(imported.source.citation).toBe("Study chapter 2");
    expect(() => verifyChess(fenSource("4k3/8/8/8/8/4B3/PPPPPPPP/2B1K3 w - - 0 1"))).toThrow("impossible number of pieces");
    expect(verifyChess(fenSource("4k3/8/8/8/8/4B3/PPPP1PPP/2B1K3 w - - 0 1")).outcome).toBeNull();
    const castle = verifyChess(fenSource("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1"));
    expect(changeChess(castle, "e1g1").lastMove).toBe("O-O");
    const promotion = verifyChess(fenSource("7k/P7/8/8/8/8/8/4K3 w - - 0 1"));
    expect(changeChess(promotion, "a7a8r").lastMove).toBe("a8=R+");
    const enPassant = verifyChess(fenSource("7k/8/8/3pP3/8/8/8/K7 w - d6 0 1"));
    expect(changeChess(enPassant, "e5d6").lastMove).toBe("exd6");
    expect(() => changeChess(verifyChess({ format: "standard" }), "e2e4q")).toThrow("illegal");
  });

  it("requires installation, commits only legal moves, and restores exact positions through history and restart", async () => {
    const directory = tempDir();
    const host = await startHost(directory);
    const lessonId = await host.createLesson("Chess variations");
    const commands = `${api}/lessons/${lessonId}/commands`;
    expect((await addBoard(host, lessonId)).json().error.code).toBe("package_dependency_unavailable");
    await installChess(host);
    expect((await addBoard(host, lessonId, fenSource("bad FEN"))).status).toBe(400);
    const added = await addBoard(host, lessonId, fenSource(mate));
    expect(added.status, added.text).toBe(200);
    const { object } = added.json().result as ObjectCommandResult;
    expectValid(canvasObject, object);
    const update = (patch: UpdateObjectCommand["patch"], expectedRevision: number) => ({
      kind: "object.update", commandId: cid(), objectId: object.id, expectedRevision, patch,
    });
    const move = (chessMove: string | null, expectedRevision: number) => update({ chessMove }, expectedRevision);
    expect((await host.post(commands, move("f7f1", 0))).status).toBe(400);
    expect((await host.post(commands, move("f7a8", 1))).status).toBe(400);
    const legal = move("f7g7", 1);
    const played = await host.post(commands, legal);
    expect(played.status, played.text).toBe(200);
    expect(played.json().result.object.chess).toMatchObject({ moves: ["f7g7"], outcome: "Checkmate" });
    expect((await host.post(commands, legal)).json()).toEqual(played.json());
    expect((await host.post(commands, move(null, 1))).json().error.code).toBe("stale_revision");
    const reset = await host.post(commands, move(null, 2));
    expect(reset.json().result.object.chess).toEqual({
      ...object.chess, variations: [{ moves: ["f7g7"], lastMove: "Qg7#" }],
    });
    const undo = await host.post(commands, { kind: "canvas.undo", commandId: cid() });
    expect(undo.json().result.objects[0].chess).toEqual(played.json().result.object.chess);
    const navigate = (index: number, revision: number) => update({ chessNavigate: { kind: "variation", index } }, revision);
    expect((await host.post(commands, navigate(1, 4))).status).toBe(400);
    expect((await host.post(commands, navigate(0, 3))).json().error.code).toBe("stale_revision");
    expect((await host.post(commands, update({ chessMove: null, chessNavigate: { kind: "undo" } }, 4))).status).toBe(400);
    await host.stop();
    const reopened = await startHost(directory);
    expect((await reopened.snapshot(lessonId)).objects[0]?.chess).toEqual(played.json().result.object.chess);
  });

  it("keeps the legacy line and branches from a shared intermediate position", () => {
    const start = verifyChess({ format: "standard" });
    const { variations: _, ...legacy } = changeChess(changeChess(start, "e2e4"), "e7e5");
    const earlier = changeChess(legacy, { kind: "undo" });
    expect(earlier).toMatchObject({ moves: ["e2e4"], lastMove: "e4" });
    expect(() => changeChess(earlier, "e4e5")).toThrow("illegal");
    const branch = changeChess(earlier, "c7c5");
    expect(branch.variations).toEqual([
      { moves: ["e2e4", "e7e5"], lastMove: "e5" },
      { moves: ["e2e4", "c7c5"], lastMove: "c5" },
    ]);
    const original = changeChess(branch, { kind: "variation", index: 0 });
    expect(original).toEqual({ ...legacy, variations: branch.variations });
    const reset = changeChess(original, null);
    expect(reset).toEqual({ ...start, variations: branch.variations });
    const replayed = changeChess(changeChess(reset, "e2e4"), "e7e5");
    expect(replayed).toEqual(original);
    expect(changeChess(replayed, "g1f3").variations).toEqual([
      { moves: ["e2e4", "e7e5", "g1f3"], lastMove: "Nf3" }, branch.variations?.[1],
    ]);

    // Bound saved variations while still allowing extending a tip or replaying a saved prefix.
    const openingMoves = [
      "a2a3", "a2a4", "b2b3", "b2b4", "c2c3", "c2c4", "d2d3", "d2d4",
      "e2e3", "e2e4", "f2f3", "f2f4", "g2g3", "g2g4", "h2h3", "h2h4",
      "b1a3", "b1c3", "g1f3", "g1h3",
    ];
    let bounded = verifyChess({ format: "standard" });
    for (const move of openingMoves) {
      bounded = changeChess(changeChess(bounded, move), null);
    }
    const blackReplies = ["a7a6", "a7a5", "b7b6", "b7b5", "c7c6"];
    let afterE4 = changeChess(bounded, "e2e4");
    afterE4 = changeChess(afterE4, blackReplies[0]!); // extends the existing e2e4 tip in place
    for (let i = 1; i < CHESS_MAX_VARIATIONS - openingMoves.length + 1; i++) {
      afterE4 = changeChess(changeChess(afterE4, { kind: "undo" }), blackReplies[i]!);
    }
    expect(afterE4.variations).toHaveLength(CHESS_MAX_VARIATIONS);
    const shared = changeChess(afterE4, { kind: "undo" });
    expect(() => changeChess(shared, "d7d5")).toThrow("maximum number of saved variations");
    // Replaying an already-saved line and extending its tip in place still works at the cap.
    const tip = changeChess(shared, blackReplies[0]!);
    expect(changeChess(tip, "g1f3").variations).toHaveLength(CHESS_MAX_VARIATIONS);
  });

  it("describes saved chess positions in the terminal with piece names, squares and the side to move", async () => {
    const directory = tempDir();
    const host = await startHost(directory);
    await installChess(host);
    const lessonId = await host.createLesson("Chess practice");
    const standard = await addBoard(host, lessonId);
    expect(standard.status, standard.text).toBe(200);
    const sparse = await addBoard(host, lessonId, fenSource(mate));
    expect(sparse.status, sparse.text).toBe(200);
    const close = await listenForTerminal(directory, host.port, host.host.auth);
    try {
      const terminal = async () => {
        let transcript = "";
        const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
        await runTerminal(await connectTerminal(directory, host.port), Readable.from([":quit\n"]), output);
        return transcript;
      };
      const before = await terminal();
      expect(before).toContain([
        "Chessboard at (12, 54), 550 × 400",
        "    White to move.",
        "    White pieces",
        "      King on e1.",
        "      Queen on d1.",
        "      Rooks on a1, h1.",
        "      Bishops on c1, f1.",
        "      Knights on b1, g1.",
        "      Pawns on a2, b2, c2, d2, e2, f2, g2, h2.",
        "    Black pieces",
        "      King on e8.",
        "      Queen on d8.",
        "      Rooks on a8, h8.",
        "      Bishops on c8, f8.",
        "      Knights on b8, g8.",
        "      Pawns on a7, b7, c7, d7, e7, f7, g7, h7.",
      ].join("\n"));
      expect(before).toContain("White pieces\n      King on g6.\n      Queen on f7.\n    Black pieces\n      King on h8.");
      expect(before).not.toMatch(/[\x1b\u2654-\u265f]/);

      const { object } = standard.json().result as ObjectCommandResult;
      const played = await host.post(`${api}/lessons/${lessonId}/commands`, {
        kind: "object.update", commandId: cid(), objectId: object.id, expectedRevision: object.revision, patch: { chessMove: "e2e4" },
      });
      expect(played.status, played.text).toBe(200);
      const after = await terminal();
      expect(after).toContain("Black to move.\n    White pieces");
      expect(after).toContain("Pawns on e4, a2, b2, c2, d2, f2, g2, h2.");
      expect(after).not.toContain("Pawns on a2, b2, c2, d2, e2");

      // Simulate damaged saved data that the normal create command would reject.
      for (const fen of ["", "bad FEN", "7k/5Q2/6K1/8/8/8/8/8 b", "8/8/8/8/8/6k1/7P/7K w - - 0 1"]) {
        host.host.db.run("UPDATE canvas_objects SET state_json = json_set(state_json, '$.chess.fen', ?) WHERE id = ?",
          fen, sparse.json().result.object.id);
        const restored = await terminal();
        expect(restored).toContain("Saved position unavailable.");
        expect(restored).not.toContain("Queen on f7.");
        expect(restored).toContain("Black to move.\n    White pieces");
      }
    } finally {
      await close();
    }
  });

  it("runs real host Stockfish and verifies both the recommendation and forced learner line", async () => {
    const host = await startHost(tempDir());
    await installChess(host);
    const lessonId = await host.createLesson("Mate practice");
    const board = (await addBoard(host, lessonId, fenSource(mate))).json().result.object;
    const played = await host.post(`${api}/lessons/${lessonId}/commands`, {
      kind: "object.update", commandId: cid(), objectId: board.id, expectedRevision: board.revision, patch: { chessMove: "f7f6" },
    });
    expect(played.status, played.text).toBe(200);
    const route = `${api}/lessons/${lessonId}/chess-analysis`;
    expect((await host.post(route, { objectId: board.id, revision: 1 })).status).toBe(409);
    const analysis = await host.post(route, { objectId: board.id, revision: 2 });
    expect(analysis.status, analysis.text).toBe(200);
    const result = analysis.json() as ChessAnalysis;
    expect(result.engine).toContain("Stockfish");
    expect(result.packageVersion).toBe("0.10.0");
    expect(result.startingFen).toBe(mate);
    expect(result.recommended).toMatchObject({ score: { kind: "mate", value: 1 }, checkmate: true });
    expect(result.played?.moves[0]).toMatchObject({ uci: "f7f6", san: "Qf6+" });
    for (const line of [result.recommended, result.played!]) {
      let current = verifyChess(fenSource(result.startingFen));
      for (const move of line.moves) {
        current = changeChess(current, move.uci);
        expect({ fen: current.fen, san: current.lastMove }).toEqual({ fen: move.fen, san: move.san });
      }
    }
  }, 20_000);
});
