export const CHESS_CAPABILITY = { id: "chess", minimumVersion: "1.0.0" } as const;
export const CHESS_MAX_PLIES = 512;
export const CHESS_MAX_VARIATIONS = 24;

export type ChessSource =
  | { format: "standard" }
  | { format: "fen" | "pgn"; value: string; citation: string };

export interface ChessVariation {
  moves: string[];
  lastMove: string;
}

export type ChessNavigation = { kind: "undo" } | { kind: "variation"; index: number };

export interface ChessPosition {
  startingFen: string;
  fen: string;
  source: { format: ChessSource["format"]; citation: string };
  /** UCI moves played on this canvas board since its verified starting position. */
  moves: string[];
  lastMove: string | null;
  outcome: string | null;
  /** Saved line tips. The active position can also be at their start or an earlier ply. */
  variations?: ChessVariation[];
}

export interface ChessLine {
  depth: number;
  score: { kind: "cp" | "mate"; value: number };
  moves: { uci: string; san: string; fen: string }[];
  checkmate: boolean;
}

export interface ChessAnalysis {
  engine: string;
  packageVersion: string;
  startingFen: string;
  recommended: ChessLine;
  played: ChessLine | null;
}

/** The board revision supplied to the search. Its replay may start one move earlier. */
export interface SavedChessAnalysis extends ChessAnalysis {
  objectId: string;
  revision: number;
}
