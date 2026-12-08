import { Chess, DEFAULT_POSITION, type Move, type Square } from "chess.js";
import { CHESS_MAX_PLIES, CHESS_MAX_VARIATIONS, type ChessNavigation, type ChessPosition, type ChessSource } from "@learnt/protocol";
import { InvalidPayload } from "./protocol.ts";

export function checkedBoard(fen: string): Chess {
  const fields = fen.trim().split(/\s+/);
  if (fields.length !== 6 || !/^\d{1,6}$/.test(fields[4]!) || !/^[1-9]\d{0,5}$/.test(fields[5]!)) {
    throw new Error("Enter all six FEN fields with valid move counters.");
  }
  const board = new Chess(fields.join(" "));
  const previous = new Chess([fields[0], board.turn() === "w" ? "b" : "w", "-", "-", "0", "1"].join(" "));
  if (previous.isCheck()) throw new Error("The side that just moved is in check.");

  for (const [right, king, rook, color] of [
    ["K", "e1", "h1", "w"], ["Q", "e1", "a1", "w"], ["k", "e8", "h8", "b"], ["q", "e8", "a8", "b"],
  ] as const) {
    if (fields[2]!.includes(right) && (board.get(king)?.type !== "k" || board.get(king)?.color !== color
      || board.get(rook)?.type !== "r" || board.get(rook)?.color !== color)) {
      throw new Error("Castling rights require the king and rook on their starting squares.");
    }
  }
  const enPassant = fields[3]!;
  if (enPassant !== "-") {
    const file = enPassant[0] as Square[0];
    const white = board.turn() === "w";
    const advanced = board.get(`${file}${white ? "5" : "4"}` as Square);
    if (Number(fields[4]) !== 0 || board.get(enPassant as Square)
      || board.get(`${file}${white ? "7" : "2"}` as Square) || advanced?.type !== "p" || advanced.color === board.turn()) {
      throw new Error("The en passant square needs a matching double pawn move.");
    }
  }
  for (const color of ["w", "b"] as const) {
    const pieces = board.board().flat().filter((piece) => piece !== null).filter((piece) => piece.color === color);
    const pawns = pieces.filter((piece) => piece.type === "p").length;
    const bishops = pieces.filter((piece) => piece.type === "b");
    const promotedBishops = bishops.length - new Set(bishops.map((piece) => board.squareColor(piece.square))).size;
    const promotions = (["q", "r", "n"] as const)
      .reduce((count, type) => count + Math.max(0, pieces.filter((piece) => piece.type === type).length - (type === "q" ? 1 : 2)), promotedBishops);
    if (pieces.length > 16 || pawns + promotions > 8) throw new Error("The position has an impossible number of pieces.");
  }
  return board;
}

function outcome(board: Chess): string | null {
  if (board.isCheckmate()) return "Checkmate";
  if (board.isStalemate()) return "Stalemate";
  if (board.isDraw()) return "Draw";
  return null;
}

export function replayChess(startingFen: string, moves: readonly string[]): Chess {
  const board = new Chess(startingFen);
  for (const move of moves) playChessMove(board, move);
  return board;
}

export function playChessMove(board: Chess, move: string): Move {
  if (board.isGameOver()) throw new Error("This line has ended.");
  const played = board.move({ from: move.slice(0, 2), to: move.slice(2, 4), promotion: move[4] });
  if (played.lan !== move) throw new Error("Invalid chess move notation.");
  return played;
}

export function verifyChess(source: ChessSource): ChessPosition {
  try {
    let board = checkedBoard(source.format === "fen" ? source.value : DEFAULT_POSITION);
    if (source.format === "pgn") {
      const game = new Chess();
      game.loadPgn(source.value.trim(), { strict: true });
      const history = game.history({ verbose: true });
      if (history.length > CHESS_MAX_PLIES) throw new Error("Paste a shorter game or the FEN for this position.");
      const initial = game.getHeaders().FEN;
      if (!history.length && !initial) throw new Error("Include a game main line or a SetUp/FEN position.");
      board = checkedBoard(initial ?? DEFAULT_POSITION);
      for (const move of history) playChessMove(board, move.lan);
    }
    const fen = board.fen();
    return {
      startingFen: fen, fen, moves: [], lastMove: null, outcome: outcome(new Chess(fen)),
      source: { format: source.format, citation: source.format === "standard" ? "Standard chess starting position" : source.citation.trim() },
    };
  } catch (error) {
    throw new InvalidPayload(`Position could not be verified. ${error instanceof Error ? error.message : ""}`);
  }
}

export function changeChess(position: ChessPosition, action: string | null | ChessNavigation): ChessPosition {
  const variations = position.variations ?? (position.lastMove ? [{ moves: position.moves, lastMove: position.lastMove }] : []);
  if (typeof action !== "string") {
    const moves = action === null ? [] : action.kind === "undo" ? position.moves.slice(0, -1) : variations[action.index]?.moves;
    if (!moves) throw new InvalidPayload("That saved variation does not exist.");
    const board = replayChess(position.startingFen, moves);
    return { ...position, moves, fen: board.fen(), lastMove: board.history().at(-1) ?? null, outcome: outcome(board), variations };
  }
  if (position.moves.length >= CHESS_MAX_PLIES) {
    throw new InvalidPayload("This variation is full. Return to the starting position to try another line.");
  }
  const board = replayChess(position.startingFen, position.moves);
  let played: Move;
  try {
    played = playChessMove(board, action);
  } catch {
    throw new InvalidPayload("That move is illegal in this position.");
  }
  const moves = [...position.moves, played.lan];
  const saved = variations.some((line) => moves.every((move, ply) => line.moves[ply] === move));
  const next = [...variations];
  if (!saved) {
    // Extend a tip in place. Playing from earlier in a saved line creates a new tip.
    const tip = next.findIndex((line) => line.moves.length === position.moves.length
      && position.moves.every((move, ply) => line.moves[ply] === move));
    if (tip < 0 && next.length >= CHESS_MAX_VARIATIONS) {
      throw new InvalidPayload("This board already has the maximum number of saved variations.");
    }
    next[tip < 0 ? next.length : tip] = { moves, lastMove: played.san };
  }
  return { ...position, moves, fen: board.fen(), lastMove: played.san, outcome: outcome(board), variations: next };
}
