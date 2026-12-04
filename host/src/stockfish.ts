import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { CHESS_CAPABILITY, type ChessAnalysis, type ChessLine, type ChessPosition } from "@learnt/protocol";
import { playChessMove, replayChess } from "./chessRules.ts";
import type { PackageStore } from "./packages.ts";
import { CommandRejected } from "./store.ts";

const DEPTH = 10;
const TIMEOUT_MS = 12_000;

// Keep engine work off the host's event loop and give the host a hard stop for failed UCI searches.
const ENGINE_PROCESS = `
const { readFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { createInterface } = require("node:readline");
const wasm = process.argv[1];
(async () => {
  const engine = await require(join(dirname(wasm), "stockfish.js"))({ wasmBinary: readFileSync(wasm) });
  engine.addMessageListener(line => process.stdout.write(line + "\\n"));
  for await (const command of createInterface({ input: process.stdin })) engine.postMessage(command);
})().catch(error => { console.error(error); process.exit(1); });
`;

interface SearchInfo {
  depth: number;
  score: ChessLine["score"];
  moves: string[];
}

function parseInfo(line: string): SearchInfo | null {
  const match = /^info depth (\d+) .*? score (cp|mate) (-?\d+) (?!lowerbound|upperbound).*?\bpv (.+)$/.exec(line);
  if (!match) return null;
  return {
    depth: Number(match[1]),
    score: { kind: match[2] === "cp" ? "cp" : "mate", value: Number(match[3]) },
    moves: match[4]!.trim().split(/ +/),
  };
}

function verifiedLine(info: SearchInfo, startingFen: string, prefix: string[]): ChessLine {
  const board = replayChess(startingFen, prefix);
  const moves = [];
  for (const uci of info.moves) {
    // An engine PV can extend past a draw the learner's board already recognizes.
    if (board.isGameOver()) break;
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new Error("Invalid Stockfish move");
    const move = playChessMove(board, uci);
    moves.push({ uci, san: move.san, fen: board.fen() });
  }
  if (!moves.length) throw new Error("Empty Stockfish continuation");
  return { depth: info.depth, score: info.score, moves, checkmate: board.isCheckmate() };
}

async function search(entry: string, packageVersion: string, position: ChessPosition, signal?: AbortSignal): Promise<ChessAnalysis> {
  const prefix = position.moves.slice(0, -1);
  const candidate = position.moves.at(-1);
  const root = replayChess(position.startingFen, prefix);
  if (root.isGameOver()) throw new CommandRejected("chess_finished", "This position has no continuation to analyze.", 409);
  if (signal?.aborted) throw new Error("Stockfish search cancelled");
  const positionCommand = `position fen ${position.startingFen}${prefix.length ? ` moves ${prefix.join(" ")}` : ""}`;

  const child = spawn(process.execPath, ["-e", ENGINE_PROCESS, entry], {
    stdio: ["pipe", "pipe", "ignore"], env: {},
  });
  const lines = createInterface({ input: child.stdout });
  let failure: Error | null = null;
  let abort: ((error: Error) => void) | null = null;
  let observe: (line: string) => void = () => {};
  const fail = (error: Error) => {
    failure ??= error;
    abort?.(failure);
  };
  lines.on("line", (line) => observe(line));
  child.once("error", fail);
  child.once("exit", () => fail(new Error("Stockfish stopped unexpectedly")));
  child.stdin.on("error", fail);
  const onAbort = () => fail(new Error("Stockfish search cancelled"));
  signal?.addEventListener("abort", onAbort, { once: true });

  let engine = "";
  const exchange = <T>(commands: string[], handle: (line: string) => T | undefined) => new Promise<T>((resolve, reject) => {
    if (failure) return reject(failure);
    abort = reject;
    observe = (line) => {
      try {
        const result = handle(line);
        if (result !== undefined) {
          abort = null;
          resolve(result);
        }
      } catch (error) {
        abort = null;
        reject(error);
      }
    };
    child.stdin.write(commands.join("\n") + "\n");
  });

  const run = async (forced?: string) => {
    await exchange(["ucinewgame", "isready"], (line) => line === "readyok" ? true : undefined);
    let info: SearchInfo | null = null;
    return exchange([positionCommand, `go depth ${DEPTH}${forced ? ` searchmoves ${forced}` : ""}`], (line) => {
      info = parseInfo(line) ?? info;
      if (!line.startsWith("bestmove ")) return;
      const best = line.split(" ")[1];
      if (!info || info.moves[0] !== best || (forced && forced !== best)) throw new Error("Stockfish returned no matching line");
      return verifiedLine(info, position.startingFen, prefix);
    });
  };

  const timer = setTimeout(() => fail(new Error("Stockfish timed out")), TIMEOUT_MS);
  try {
    await exchange(["uci"], (line) => {
      if (line.startsWith("id name ")) engine = line.slice(8);
      return line === "uciok" ? true : undefined;
    });
    if (!engine.startsWith("Stockfish")) throw new Error("Stockfish did not identify itself");
    await exchange(["setoption name Contempt value 0", "isready"], (line) => line === "readyok" ? true : undefined);
    const recommended = await run();
    const played = candidate ? (candidate === recommended.moves[0]?.uci ? recommended : await run(candidate)) : null;
    return { engine, packageVersion, startingFen: root.fen(), recommended, played };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    lines.close();
    child.kill("SIGKILL");
  }
}

export class ChessAnalyzer {
  private active: AbortController | null = null;

  constructor(private readonly packages: PackageStore) {}

  close(): void {
    this.active?.abort();
    this.active = null;
  }

  async analyze(position: ChessPosition): Promise<ChessAnalysis> {
    if (this.active) throw new CommandRejected("chess_busy", "Stockfish is running another search. Try again in a moment.", 429);
    const controller = new AbortController();
    this.active = controller;
    try {
      const { engine, manifest } = this.packages.resolveCapability(CHESS_CAPABILITY);
      if (!engine || !manifest.engine || manifest.tool !== CHESS_CAPABILITY.id) throw new Error("Missing chess engine");
      return await search(engine.entry, manifest.engine.version, position, controller.signal);
    } catch (error) {
      if (error instanceof CommandRejected) throw error;
      console.warn("[learnt] Stockfish analysis failed", error);
      throw new CommandRejected("chess_engine_unavailable", "Stockfish could not complete the search on this host. Try again.", 503);
    } finally {
      if (this.active === controller) this.active = null;
    }
  }
}
