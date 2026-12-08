import { plainProse } from "@learnt/protocol/markdown";
import { terminalProse } from "./terminalProse.ts";
import { stripVTControlCharacters } from "node:util";
import type { Chess } from "chess.js";
import { checkedBoard } from "./chessRules.ts";
import { layoutObjects, markPoint, QUESTION_KIND_LABEL, questionOptions, ringCircle, type CanvasObject, type Message, type PlacedObject, type QuestionState } from "@learnt/protocol";

// Learner and tutor text can contain terminal escape codes. Preserve line breaks and LaTeX source.
export function terminalText(text: string): string {
  return stripVTControlCharacters(text).replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, "");
}

export function textBlock(label: string, text: string): string {
  return `${label}\n  ${terminalText(text).replaceAll("\n", "\n  ")}`;
}

export function proseBlock(label: string, text: string): string {
  // Clean the input and the rendered text (Markdown character references can decode to controls).
  return textBlock(label, terminalProse(terminalText(text.replaceAll("\t", "    "))));
}

export function transcriptLine(message: Message): string {
  return message.author === "tutor" ? proseBlock("Tutor", message.text) : textBlock("You", message.text);
}

export function questionDescription(state: QuestionState | null): string {
  if (!state) return "Question\n  No question has been asked.";
  const { question, attempts, evidence, draft } = state;
  const kind = question.criteria.kind === "numeric"
    ? `typed answer${question.criteria.unit ? ` in ${terminalText(question.criteria.unit)}` : ""}`
    : question.kind === "diagram_selection" ? "diagram answer" : QUESTION_KIND_LABEL[question.kind];
  const last = attempts.filter((attempt) => attempt.questionVersion === question.version).at(-1);
  const help = evidence.filter((entry) => entry.questionVersion === question.version);
  const hint = help.filter((entry) => entry.kind === "hint").at(-1);
  const reveal = help.filter((entry) => entry.kind === "reveal").at(-1);
  const sections = [proseBlock(`Question (${kind}, version ${question.version})`, question.prompt)];
  questionOptions(question.criteria)?.forEach((option, index) => sections.push(textBlock(`  ${index + 1}.`, option)));
  if (hint) sections.push(proseBlock("Latest hint", hint.text));
  if (reveal) sections.push(proseBlock("Revealed answer", reveal.text));
  if (last) sections.push(proseBlock("Last check", last.result.feedback));
  if (help.some((entry) => entry.kind === "skip")) sections.push("Question skipped.");
  if (draft?.text) sections.push(textBlock("Question discussion draft", draft.text));
  return sections.join("\n");
}

const point = ({ x, y }: { x: number; y: number }) => `(${x}, ${y})`;
const label = (object: CanvasObject) => object.text.trim() ? ` "${terminalText((object.author === "tutor" || object.createdBy === "tutor" || object.sourceMessageId) && !object.transcription ? plainProse(terminalText(object.text)) : object.text).replaceAll("\n", " ")}"` : "";

function chessDescription(fen: string | undefined): string {
  const unavailable = "\n    Saved position unavailable.";
  if (!fen) return unavailable;
  let board: Chess;
  try {
    board = checkedBoard(fen);
  } catch {
    return unavailable;
  }
  const pieces = board.board().flat();
  const pieceNames = [
    ["k", "King"], ["q", "Queen"], ["r", "Rook"], ["b", "Bishop"], ["n", "Knight"], ["p", "Pawn"],
  ] as const;
  const lines = [`${board.turn() === "w" ? "White" : "Black"} to move.`];
  for (const [color, name] of [["w", "White"], ["b", "Black"]] as const) {
    lines.push(`${name} pieces`);
    for (const [type, pieceName] of pieceNames) {
      const squares = pieces.flatMap((piece) => piece?.color === color && piece.type === type ? [piece.square] : []);
      if (squares.length) lines.push(`  ${pieceName}${squares.length > 1 ? "s" : ""} on ${squares.join(", ")}.`);
    }
  }
  return lines.map((line) => `\n    ${line}`).join("");
}

export function diagramDescription(
  objects: readonly CanvasObject[],
  question: Pick<QuestionState, "question"> | null,
  heading = "Diagram",
): string {
  const visible = layoutObjects(objects.filter((object) => !object.deleted));
  if (!visible.length) return `${heading}\n  Empty.`;
  const byId = new Map(visible.map((object, index) => [object.id, { object, number: index + 1 }]));
  const criteria = question?.question.criteria;
  const relevantRings = criteria?.kind === "ring_intersection" ? new Set(criteria.ringIds) : new Set<string>();
  const attachment = (id: string | null | undefined) => {
    const entry = id ? byId.get(id) : undefined;
    return entry ? ` #${entry.number}${label(entry.object)}` : "";
  };
  const describe = (object: PlacedObject): string => {
    const name = label(object);
    switch (object.kind) {
      case "ring": {
        const { cx, cy, r } = ringCircle(object);
        return `Distance ring${name}, center ${point({ x: cx, y: cy })}, radius ${r}${relevantRings.has(object.id) ? " (used in the question)" : ""}`;
      }
      case "mark":
        return `Candidate mark${name} at ${point(markPoint(object))} [${terminalText(object.id)}]`;
      case "arrow": {
        const [start, end] = object.ends!;
        return `Arrow${name} from ${point(start)}${attachment(object.fromId)} to ${point(end)}${attachment(object.toId)}`;
      }
      case "text":
        return `Note${name} at ${point(object)}${object.anchorId ? `, attached to${attachment(object.anchorId)}` : ""}`;
      case "chess":
        return `Chessboard${name} at ${point(object)}, ${object.width} × ${object.height}${chessDescription(object.chess?.fen)}`;
      default: {
        const kind = { rect: "Rectangle", ellipse: "Ellipse", image: "Image", pen: "Freehand stroke" }[object.kind];
        return `${kind}${name} at ${point(object)}, ${object.width} × ${object.height}`;
      }
    }
  };
  return [`${heading} (x increases right, y increases down)`, ...visible.map((object, index) => `  #${index + 1} ${describe(object)}`)].join("\n");
}
