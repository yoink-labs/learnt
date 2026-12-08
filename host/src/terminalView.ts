import { plainProse } from "@learnt/protocol/markdown";
import { terminalProse } from "./terminalProse.ts";
import { stripVTControlCharacters } from "node:util";
import type { Chess } from "chess.js";
import { checkedBoard } from "./chessRules.ts";
import { isNumericResult, isQuestionOpen, layoutObjects, markPoint, QUESTION_KIND_LABEL, questionOptions, ringCircle, STATUS_TEXT, type Attempt, type CanvasObject, type Message, type PlacedObject, type QuestionState } from "@learnt/protocol";

// Learner and tutor text can contain terminal escape codes. Preserve line breaks and LaTeX source.
export function terminalText(text: string, preserveTabs = false): string {
  const controls = preserveTabs ? /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g : /[\x00-\x09\x0b-\x1f\x7f-\x9f]/g;
  return stripVTControlCharacters(text).replace(controls, "");
}

export function textBlock(label: string, text: string, preserveTabs = false): string {
  return `${label}\n  ${terminalText(text, preserveTabs).replaceAll("\n", "\n  ")}`;
}

export function proseBlock(label: string, text: string): string {
  // Clean the input and the rendered text (Markdown character references can decode to controls).
  return textBlock(label, terminalProse(terminalText(text.replaceAll("\t", "    "))));
}

export function transcriptLine(message: Message, sourceNumber?: number): string {
  if (message.author !== "tutor") return textBlock("You", message.text);
  const reply = proseBlock("Tutor", message.text);
  if (!message.relatedLesson || sourceNumber === undefined) return reply;
  const title = terminalText(message.relatedLesson.lessonTitle).replaceAll("\n", " ");
  return [
    reply,
    `  Earlier material · ${title} · :source ${sourceNumber}`,
    `  Resume lesson · :resume-lesson ${sourceNumber}`,
  ].join("\n");
}

function submittedAnswer({ answer, result, selected }: Attempt): string {
  if (answer !== null) return answer.replaceAll("\t", "    ");
  if ("labels" in result) return result.labels.join(", ");
  if ("attachments" in result) return result.attachments.map(({ name }) => name).join(", ");
  if (isNumericResult(result)) return result.given;
  return selected.map(point).join(", ") || "No marks submitted.";
}

export function answerHistory({ attempts, evidence }: QuestionState): string {
  if (!attempts.length) return "";
  const attemptNumbers = new Map(attempts.map(({ id, number }) => [id, number]));
  const evidenceById = new Map(evidence.map((entry) => [entry.id, entry]));
  const sections = attempts.map((attempt) => {
    const title = attempt.offline ? "Downloaded answer" : attempt.revisionOf ? "Revised answer" : "First answer";
    const help = attempt.assistance.map((entry) => {
      switch (entry.kind) {
        case "feedback": {
          const number = attemptNumbers.get(entry.attemptId);
          return `  ${number === undefined ? "Earlier feedback" : `Feedback on attempt ${number}`} (${STATUS_TEXT[entry.status]})`;
        }
        case "coaching":
          return "  Watch along coaching";
        case "hint":
        case "reveal":
        case "clarification": {
          const label = entry.kind === "hint" ? `Hint ${entry.level}` : entry.kind === "reveal" ? "Revealed answer" : "Clarification";
          const recorded = evidenceById.get(entry.evidenceId);
          if (recorded?.kind !== entry.kind) return `  ${label}`;
          const block = entry.kind === "clarification" ? textBlock(label, recorded.text) : proseBlock(label, recorded.text);
          return block.replace(/^/gm, "  ");
        }
      }
    });
    return [
      textBlock(`${title} (attempt ${attempt.number}, version ${attempt.questionVersion})`, submittedAnswer(attempt)),
      proseBlock("Check", attempt.result.feedback),
      "Help before submission",
      ...(help.length ? help : ["  None recorded."]),
    ].join("\n");
  });
  return ["Answer history", ...sections].join("\n\n");
}

export function questionDescription(state: QuestionState | null): string {
  if (!state) return "Question\n  No question has been asked.";
  const { question, evidence, draft, answerDraft } = state;
  const kind = question.criteria.kind === "numeric"
    ? `typed answer${question.criteria.unit ? ` in ${terminalText(question.criteria.unit)}` : ""}`
    : question.kind === "diagram_selection" ? "diagram answer" : QUESTION_KIND_LABEL[question.kind];
  const help = evidence.filter((entry) => entry.questionVersion === question.version);
  const hint = help.filter((entry) => entry.kind === "hint").at(-1);
  const reveal = help.filter((entry) => entry.kind === "reveal").at(-1);
  const sections = [proseBlock(`Question (${kind}, version ${question.version})`, question.prompt)];
  questionOptions(question.criteria)?.forEach((option, index) => sections.push(textBlock(`  ${index + 1}.`, option)));
  if (answerDraft && "choices" in answerDraft && answerDraft.choices.length && isQuestionOpen(state)) {
    const choices = answerDraft.choices.map((index) => index + 1).join(", ");
    sections.push(`Saved choices: ${choices}. Use :check to submit them.`);
  }
  if (question.kind === "code" && answerDraft && "answer" in answerDraft && answerDraft.answer && isQuestionOpen(state)) {
    sections.push(textBlock("Saved code draft", answerDraft.answer, true));
    sections.push("Use :check to submit it or :code to replace it.");
  }
  if (hint) sections.push(proseBlock("Latest hint", hint.text));
  if (reveal) sections.push(proseBlock("Revealed answer", reveal.text));
  if (help.some((entry) => entry.kind === "skip")) sections.push("Question skipped.");
  if (draft?.text) sections.push(textBlock("Question discussion draft", draft.text));
  const history = answerHistory(state);
  if (history) sections.push("", history);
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
