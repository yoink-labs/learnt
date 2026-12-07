import type { CanvasObject, ChessAnalysis, SavedChessAnalysis } from "@learnt/protocol";
import type { CanvasStore } from "./canvas.ts";
import type { Database, Row } from "./db.ts";
import type { ChessAnalyzer } from "./stockfish.ts";
import { CommandRejected } from "./store.ts";

function savedAnalysis(row: Row): SavedChessAnalysis {
  return {
    ...JSON.parse(String(row.search_json)) as ChessAnalysis,
    objectId: String(row.object_id),
    revision: Number(row.revision),
  };
}

function requireBoard(board: CanvasObject) {
  if (board.deleted || !board.chess) throw new CommandRejected("not_found", "Chessboard not found in this lesson.", 404);
  return board.chess;
}

export class ChessAnalysisStore {
  private readonly pending = new Map<string, Promise<SavedChessAnalysis>>();

  constructor(
    private readonly db: Database,
    private readonly canvas: CanvasStore,
    private readonly engine: Pick<ChessAnalyzer, "analyze">,
  ) {}

  list(lessonId: string, objectId: string): SavedChessAnalysis[] {
    requireBoard(this.canvas.current(lessonId, objectId));
    return this.db.all("SELECT * FROM chess_analyses WHERE object_id = ? ORDER BY revision DESC", objectId)
      .map(savedAnalysis);
  }

  async analyze(lessonId: string, objectId: string, revision: number): Promise<SavedChessAnalysis> {
    const position = requireBoard(this.canvas.atCurrentRevision(lessonId, objectId, revision));
    const saved = this.db.get("SELECT * FROM chess_analyses WHERE object_id = ? AND revision = ?", objectId, revision);
    if (saved) return savedAnalysis(saved);

    const key = `${objectId}:${revision}`;
    const pending = this.pending.get(key);
    if (pending) return pending;

    const search = this.engine.analyze(position).then((result) => {
      // The live board may have advanced. Save against the revision accepted at request time.
      const row = this.db.get(
        `INSERT INTO chess_analyses (object_id, revision, search_json)
         SELECT object_id, revision, ? FROM object_revisions
         WHERE object_id = ? AND revision = ?
         RETURNING *`,
        JSON.stringify(result), objectId, revision,
      );
      if (!row) throw new CommandRejected("not_found", "Chessboard not found in this lesson.", 404);
      return savedAnalysis(row);
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, search);
    return search;
  }
}
