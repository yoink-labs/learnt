import { useEffect, useState, type FormEvent } from "react";
import type { CanvasObject, ChessLine, ChessSource, ObjectCommandResult, SavedChessAnalysis, UpdateObjectCommand } from "@learnt/protocol";
import { api, HttpError, newCommandId } from "../api.ts";
import "./chess.css";

const files = "abcdefgh";
const glyphs: Record<string, string> = { k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟" };
const names: Record<string, string> = { k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" };
const promotions = ["q", "r", "b", "n"];

function squares(fen: string) {
  return fen.split(" ")[0]!.replace(/[1-8]/g, (n) => ".".repeat(Number(n))).replaceAll("/", "").split("");
}

function square(index: number) {
  return `${files[index % 8]}${8 - Math.floor(index / 8)}`;
}

function white(piece: string) {
  return piece !== "." && piece === piece.toUpperCase();
}

function pieceLabel(piece: string) {
  return piece === "." ? "empty" : `${white(piece) ? "White" : "Black"} ${names[piece.toLowerCase()]}`;
}

function sideToMove(fen: string) {
  return fen.split(" ")[1] === "w" ? "White" : "Black";
}

export function ChessDiagram({ object }: { object: CanvasObject }) {
  if (!object.chess) return null;
  const size = Math.min(object.width, object.height) / 8;
  return (
    <g aria-label={`Chess position. ${sideToMove(object.chess.fen)} to move.`}>
      {squares(object.chess.fen).map((piece, index) => {
        const x = object.x + index % 8 * size;
        const y = object.y + Math.floor(index / 8) * size;
        return <g key={index}>
          <rect x={x} y={y} width={size} height={size} stroke="none" fill={(index + Math.floor(index / 8)) % 2 ? "#829981" : "#e7e7d0"} />
          <text x={x + size / 2} y={y + size * 0.78} textAnchor="middle" fontSize={size * 0.8}
            fill={white(piece) ? "#fffdf0" : "#18231d"} stroke={white(piece) ? "#394337" : "none"} strokeWidth={size * 0.02}>
            {glyphs[piece.toLowerCase()]}
          </text>
        </g>;
      })}
    </g>
  );
}

export function ChessSetup({ busy, error, onAdd, onClose }: {
  busy: boolean;
  error: string;
  onAdd(source: ChessSource): void;
  onClose(): void;
}) {
  const [format, setFormat] = useState<ChessSource["format"]>("standard");
  const [value, setValue] = useState("");
  const [citation, setCitation] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onAdd(format === "standard" ? { format } : { format, value: value.trim(), citation });
  };
  return (
    <form className="chess-setup" aria-label="Add a chessboard" onSubmit={submit}>
      <div className="chess-heading"><h3>Add a chessboard</h3><button type="button" className="link-btn" onClick={onClose} disabled={busy}>Close</button></div>
      <label>Starting position
        <select autoFocus value={format} onChange={(event) => { setFormat(event.target.value as ChessSource["format"]); setValue(""); }}>
          <option value="standard">Standard setup</option>
          <option value="fen">Book or study position (FEN)</option>
          <option value="pgn">Game or study main line (PGN)</option>
        </select>
      </label>
      {format !== "standard" && <>
        <label>{format === "fen" ? "Position in FEN" : "Game in PGN"}
          <textarea value={value} onChange={(event) => setValue(event.target.value)} required maxLength={format === "fen" ? 120 : 16000}
            placeholder={format === "fen" ? "Paste the six FEN fields" : "Paste one game to use its final position"} rows={3} />
        </label>
        <label>Source reference
          <input type="text" value={citation} required maxLength={240} onChange={(event) => setCitation(event.target.value)}
            placeholder="Book and page, game, or study URL" />
        </label>
      </>}
      {error && <p className="chess-error" role="alert">{error}</p>}
      <button type="submit" className="btn btn--primary btn--small" disabled={busy}>
        {busy ? "Verifying…" : format === "standard" ? "Add board" : "Verify and add board"}
      </button>
      <a className="link-btn" href="#/catalog">Chess add-on in Catalog ↗</a>
    </form>
  );
}

function scoreText(line: ChessLine) {
  const { kind, value } = line.score;
  if (kind === "mate") {
    if (line.checkmate) return "Checkmate shown in this line";
    return value > 0 ? `Engine predicts mate in ${value}` : `Engine predicts being mated in ${Math.abs(value)}`;
  }
  return `${value > 0 ? "+" : ""}${(value / 100).toFixed(2)} pawns`;
}

export function ChessBoard({ object, readOnly }: { object: CanvasObject & { chess: NonNullable<CanvasObject["chess"]> }; readOnly: boolean }) {
  const { chess, id, lessonId, revision } = object;
  const [commandObject, setCommandObject] = useState(object);
  const current = commandObject.revision > revision ? commandObject : object;
  const position = current.chess;
  const variations = position.variations ?? [];
  const activeVariation = variations.findIndex((variation) => variation.moves.length === position.moves.length
    && position.moves.every((move, ply) => variation.moves[ply] === move));
  const [selection, setSelection] = useState<{ square: string; revision: number } | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<{ move: string; revision: number } | null>(null);
  const source = selection?.revision === current.revision ? selection.square : null;
  const promotion = pendingPromotion?.revision === current.revision ? pendingPromotion.move : null;
  const [moving, setMoving] = useState(false);
  const [searchingRevision, setSearchingRevision] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [searchError, setSearchError] = useState<{ revision: number; message: string } | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const [historyRetry, setHistoryRetry] = useState(0);
  const [capabilityAvailable, setCapabilityAvailable] = useState<boolean | null>(null);
  const playable = !readOnly && capabilityAvailable === true;
  const [searches, setSearches] = useState<Record<number, SavedChessAnalysis>>({});
  const [savedRevision, setSavedRevision] = useState<number | null>(null);
  const [replay, setReplay] = useState<{ revision: number; kind: "recommended" | "played"; ply: number } | null>(null);
  const savedSearches = Object.values(searches).filter((search) => search.revision !== current.revision)
    .sort((a, b) => b.revision - a.revision);
  const displayedRevision = replay?.revision ?? savedRevision ?? current.revision;
  const analysis = readOnly ? null : searches[displayedRevision];
  const line = analysis && replay ? analysis[replay.kind] : null;
  const step = line && replay ? line.moves[replay.ply - 1] : null;
  const fen = line ? step?.fen ?? analysis!.startingFen : readOnly ? chess.fen : position.fen;
  const board = squares(fen);
  const lastUci = line ? step?.uci : (readOnly ? chess : position).moves.at(-1);

  useEffect(() => {
    if (readOnly) return;
    let request = 0;
    const refresh = () => {
      const currentRequest = ++request;
      void api.chessAnalyses(lessonId, id).then(({ analyses, capabilityAvailable }) => {
        if (request !== currentRequest) return;
        setSearches((known) => ({ ...known, ...Object.fromEntries(analyses.map((search) => [search.revision, search])) }));
        setCapabilityAvailable(capabilityAvailable);
        setHistoryError(false);
      }).catch(() => {
        if (request === currentRequest) setHistoryError(true);
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      request++;
      window.removeEventListener("focus", refresh);
    };
  }, [lessonId, id, readOnly, current.revision, historyRetry]);

  const updatePosition = async (patch: UpdateObjectCommand["patch"]) => {
    setMoving(true);
    setError("");
    try {
      const { result: updated } = await api.command<ObjectCommandResult>(lessonId, {
        commandId: newCommandId(), kind: "object.update", objectId: id, expectedRevision: current.revision,
        patch,
      });
      setCommandObject({ ...updated.object, chess: updated.object.chess! });
      setSelection(null);
      setPendingPromotion(null);
      setReplay(null);
      setSavedRevision(null);
    } catch (cause) {
      if (cause instanceof HttpError && cause.code === "package_dependency_unavailable") {
        setCapabilityAvailable(false);
        setSelection(null);
        setPendingPromotion(null);
        setHistoryRetry((count) => count + 1);
      } else setError(cause instanceof Error ? cause.message : "Could not update the chess position.");
    } finally { setMoving(false); }
  };

  const choose = (index: number) => {
    const target = square(index);
    const piece = board[index]!;
    const own = piece !== "." && white(piece) === (sideToMove(fen) === "White");
    setPendingPromotion(null);
    if (own) {
      setError("");
      setSelection(source === target ? null : { square: target, revision: current.revision });
      return;
    }
    if (!source) return;
    const moving = board[board.findIndex((_, i) => square(i) === source)];
    const move = source + target;
    if (moving?.toLowerCase() === "p" && (target[1] === "8" || target[1] === "1")) setPendingPromotion({ move, revision: current.revision });
    else void updatePosition({ chessMove: move });
  };

  const analyze = async () => {
    const revision = current.revision;
    setSearchingRevision(revision);
    setSearchError(null);
    setSelection(null);
    try {
      const search = await api.analyzeChess(lessonId, id, revision);
      setSearches((known) => ({ ...known, [search.revision]: search }));
    } catch (cause) {
      if (cause instanceof HttpError && cause.code === "package_dependency_unavailable") {
        setCapabilityAvailable(false);
        setHistoryRetry((count) => count + 1);
      } else setSearchError({ revision, message: cause instanceof Error ? cause.message : "Could not analyze the position." });
    } finally { setSearchingRevision(null); }
  };

  return (
    <section className="chess-card" aria-label="Chessboard">
      <div className="chess-layout">
        <div className="chess-grid" data-chess-interactive={readOnly ? undefined : ""} role="group" aria-label={`Board. ${sideToMove(fen)} to move.`}>
          {board.map((piece, index) => {
            const coord = square(index);
            const className = `chess-square ${(index + Math.floor(index / 8)) % 2 ? "chess-square--dark" : ""}${coord === source && !line && playable ? " chess-square--selected" : ""}`;
            const recent = lastUci?.slice(0, 2) === coord || lastUci?.slice(2, 4) === coord;
            const attrs = { className: className + (recent ? " chess-square--recent" : ""), "aria-label": `${coord}, ${pieceLabel(piece)}` };
            const content = <>
              {index % 8 === 0 && <small className="chess-rank" aria-hidden="true">{coord[1]}</small>}
              {index >= 56 && <small className="chess-file" aria-hidden="true">{coord[0]}</small>}
              <span className={white(piece) ? "chess-piece chess-piece--white" : "chess-piece"} aria-hidden="true">{glyphs[piece.toLowerCase()]}</span>
            </>;
            return !playable || line
              ? <span key={coord} {...attrs} role={piece === "." ? undefined : "img"} aria-hidden={piece === "." || undefined}>{content}</span>
              : <button key={coord} type="button" {...attrs} aria-pressed={coord === source}
                disabled={moving || !!position.outcome} onClick={() => choose(index)}>{content}</button>;
          })}
        </div>
        <div className="chess-detail" data-chess-interactive="">
          <h3>{object.text || "Chessboard"}</h3>
          <p className="chess-source"><strong>{chess.source.format === "standard" ? "Starting position" : "Verified position"}</strong>{chess.source.citation}</p>
          <p className="chess-turn" role="status">{line
            ? step ? `Replay ${replay!.ply}/${line.moves.length} · ${step.san}` : "Position before the search"
            : (readOnly ? chess.outcome : position.outcome) ?? `${sideToMove(fen)} to move${position.lastMove ? ` · ${position.lastMove} played` : ""}`}</p>
          {!readOnly && <>
            {capabilityAvailable === false && <p className="chess-source">
              Saved position · Read-only preview. <a href="#/catalog">Reinstall a compatible Chess tool</a> to play or analyze.
            </p>}
            {playable && promotion && !line && <div className="chess-actions" role="group" aria-label="Choose a promotion">
              {promotions.map((piece) => <button key={piece} type="button" className="link-btn" disabled={moving}
                onClick={() => void updatePosition({ chessMove: promotion + piece })}>{names[piece]}</button>)}
            </div>}
            {variations.length > 0 && <label className="chess-history">
              <span>Saved variations <span aria-hidden="true">({variations.length})</span></span>
              <select value={activeVariation < 0 ? "" : activeVariation} disabled={!playable || moving || !!line}
                onChange={(event) => void updatePosition({ chessNavigate: { kind: "variation", index: Number(event.target.value) } })}>
                <option value="" disabled>{position.moves.length ? "Earlier in the line" : "Starting position"}</option>
                {variations.map((variation, index) => <option key={index} value={index}>
                  {`Variation ${index + 1} · ${variation.lastMove} · ${variation.moves.length} ${variation.moves.length === 1 ? "move" : "moves"}`}
                </option>)}
              </select>
            </label>}
            {playable && position.moves.length > 0 && !line && <div className="chess-actions">
              <button type="button" className="link-btn" disabled={moving}
                onClick={() => void updatePosition({ chessNavigate: { kind: "undo" } })}>Undo move</button>
              <button type="button" className="link-btn" disabled={moving}
                onClick={() => void updatePosition({ chessMove: null })}>Return to start</button>
            </div>}
            {error && <p className="chess-error" role="alert">{error}</p>}
            {historyError && <p className="chess-error" role="alert">Could not load saved analysis.{" "}
              <button type="button" className="link-btn" onClick={() => setHistoryRetry((count) => count + 1)}>Retry</button></p>}
            {savedSearches.length > 0 && <label className="chess-history">Saved analysis
              <select value={displayedRevision === current.revision ? "" : displayedRevision}
                onChange={(event) => { setSavedRevision(event.target.value ? Number(event.target.value) : null); setReplay(null); }}>
                <option value="">Current position</option>
                {savedSearches.map((search) => <option key={search.revision} value={search.revision}>Position revision {search.revision}</option>)}
              </select>
            </label>}
            {searchError?.revision === current.revision && <p className="chess-error" role="alert">{searchError.message}</p>}
            {playable && !analysis && <button type="button" className="btn btn--secondary btn--small"
              disabled={moving || searchingRevision !== null || (!!position.outcome && !position.moves.length)}
              onClick={() => void analyze()}>{searchingRevision === current.revision ? "Searching…"
                : searchingRevision !== null ? "Searching earlier position…" : position.moves.length ? "Compare last move" : "Find a continuation"}</button>}
            {analysis && <div className="chess-search">
              <p><strong>{analysis.engine}</strong> · WASM {analysis.packageVersion} · Position revision {analysis.revision}</p>
              {(["recommended", "played"] as const).map((kind) => {
                const variation = analysis[kind];
                if (!variation) return null;
                return <button key={kind} type="button" className="chess-line" aria-pressed={replay?.kind === kind}
                  disabled={moving} onClick={() => setReplay({ revision: analysis.revision, kind, ply: 1 })}>
                  <strong>{kind === "recommended" ? "Engine pick" : "Your move"} · {variation.moves[0]?.san}</strong>
                  <span>{scoreText(variation)} · depth {variation.depth}</span>
                </button>;
              })}
              <p className="chess-perspective">Engine scores for {sideToMove(analysis.startingFen)} in this search.</p>
              {line && replay && <div className="chess-actions" role="group" aria-label="Replay controls">
                <button type="button" className="link-btn" disabled={replay.ply === 0} onClick={() => setReplay({ ...replay, ply: replay.ply - 1 })}>Previous</button>
                <button type="button" className="link-btn" disabled={replay.ply === line.moves.length} onClick={() => setReplay({ ...replay, ply: replay.ply + 1 })}>Next</button>
                <button type="button" className="link-btn" onClick={() => setReplay(null)}>End replay</button>
              </div>}
            </div>}
          </>}
        </div>
      </div>
    </section>
  );
}
