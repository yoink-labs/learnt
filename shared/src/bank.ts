/**
 * The question bank (S13): selected exchanges saved as cards, to revisit and
 * practise later. Routine questions stay in the lesson history; only saved
 * ones appear here.
 *
 * A card is saved by the learner (from the question card) or by the tutor
 * (the `save_to_bank` classroom tool, when an exchange is worth revisiting).
 * It points at one question and keeps, together:
 *  - the prompt, at the version saved;
 *  - the diagram as asked, with the marks submitted in the first attempt;
 *  - the first answer (attempt 1, never edited) and any correction after it;
 *  - a link back to the exchange that asked it.
 *
 * **Revisit** opens that frozen diagram and the first answer. **Practice**
 * (`card.practice`) asks the tutor for a fresh question testing the same idea;
 * the tutor opens it with `practiceOf` naming the card. A practice question
 * has its own ID and attempts, so its answers are stored independently and
 * the original stays as it was for comparison.
 */
import type { CanvasObject } from "./canvas.ts";
import type { Message, SCHEMA_VERSION } from "./host.ts";
import type { Attempt, Question, QuestionSkill, StatusBasis } from "./questions.ts";
import { QUESTION_KIND_LABEL } from "./questions.ts";

export interface BankCard {
  id: string;
  lessonId: string;
  questionId: string;
  /** The question version saved (later versions don't change the card). */
  questionVersion: number;
  savedBy: "learner" | "tutor";
  /** The tutor turn that saved it (savedBy tutor). */
  turnId: string | null;
  /** The learner message that turn answered, so the exchange can be found again. */
  messageId: string | null;
  /** Why it is worth revisiting, in the saver's words. */
  reason: string | null;
  /** The tutor's correction, when it gave one while saving. */
  note: string | null;
  sequence: number;
  createdAt: string;
}

/** What corrected the first answer: the tutor's note, or a correction explicitly linked to the card. */
export interface CardCorrection {
  text: string;
  /** The tutor message it is (or came with), when there is one. */
  messageId: string | null;
  turnId: string | null;
  createdAt: string;
}

/** A practice question for a card: a new question with its own attempts. */
export interface CardPractice {
  question: Question;
  attempts: Attempt[];
  status: StatusBasis;
}

/** One card as the bank lists it. GET /bank, GET /lessons/{id}/cards */
export interface BankEntry {
  card: BankCard;
  lessonTitle: string;
  /** Current titles of study goals that use this lesson, when supplied by the host. */
  goalTitles?: string[];
  /** The question at the saved version. */
  question: Question;
  /** The first answer, preserved (attempt 1), or null while unanswered. */
  firstAttempt: Attempt | null;
  /** Attempts on the original question (first answer and revisions). */
  attempts: number;
  /** Hints seen on the original question. */
  hints: number;
  /** The original question's own status. */
  status: StatusBasis;
  correction: CardCorrection | null;
  /** The exchange that asked the question: link back to it. */
  exchange: { turnId: string | null; messageId: string | null };
  /** Practice questions, oldest first. */
  practice: CardPractice[];
}

export interface QuestionBank {
  cards: BankEntry[];
}

/** Revisit: a card with the diagram as it was frozen. GET /lessons/{id}/cards/{cardId} */
export interface CardRevisit extends BankEntry {
  /** The canvas version shown: the question's sequence, with the submitted marks overlaid. */
  canvasSequence: number;
  objects: CanvasObject[];
  /** The exchange's messages, when they still exist. */
  messages: Message[];
}

// ---------------------------------------------------------------- commands

/** Save an exchange to the bank (the learner from the question card). Saving a saved question returns its card. */
export interface SaveCardCommand {
  commandId: string;
  kind: "card.save";
  questionId: string;
  reason?: string;
}

/**
 * Practice a saved card: commits a learner message asking for a fresh
 * example and starts a tutor turn told which card it is for. The tutor opens
 * the new question with `practiceOf`.
 */
export interface PracticeCardCommand {
  commandId: string;
  kind: "card.practice";
  cardId: string;
}

export type BankCommand = SaveCardCommand | PracticeCardCommand;

export function isBankCommand(cmd: { kind: string }): cmd is BankCommand {
  return cmd.kind === "card.save" || cmd.kind === "card.practice";
}

export interface SaveCardResult {
  card: BankCard;
  /** False when the question was already saved (the existing card is returned). */
  created: boolean;
}

export interface PracticeCardResult {
  cardId: string;
  turnId: string;
  messageId: string;
}

export interface CardSavedEvent {
  schemaVersion: typeof SCHEMA_VERSION;
  sequence: number;
  type: "card.saved";
  lessonId: string;
  commandId: string | null;
  result: { card: BankCard };
}

/** What the tutor is told on a Practice turn (part of TutorLearnerContext). */
export interface PracticeRequest {
  /** Already issued by this learner request before the tutor turn was retried. */
  openedQuestionId?: string;
  cardId: string;
  questionId: string;
  kind: Question["kind"];
  prompt: string;
  skill: QuestionSkill;
  topic: string | null;
  /** How the original went, in words ("first answer incorrect; solved with help"). */
  summary: string;
}

// ---------------------------------------------------------------- display helpers (web and Mac)

/** The card's chip: what the evidence on it says now. */
export function cardBadge(entry: Pick<BankEntry, "status" | "practice">): { text: string; tone: "good" | "help" | "due" | "neutral" } {
  const practised = entry.practice.some((p) => p.attempts.length);
  if (entry.practice.some((p) => p.status.status === "independent")) return { text: "Practiced", tone: "good" };
  switch (entry.status.status) {
    case "independent":
      return { text: "Independent", tone: "good" };
    case "with_help":
      return { text: "With help", tone: "help" };
    case "difficulty":
      return { text: practised ? "Practising" : "Worth revisiting", tone: "due" };
    default:
      return { text: practised ? "Practising" : "Not answered", tone: "neutral" };
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** The card's foot line ("Saved at sequence 12 · 1 practice attempt"). */
export function cardFoot(entry: Pick<BankEntry, "hints" | "attempts" | "practice" | "card">): string {
  const practice = entry.practice.reduce((n, p) => n + p.attempts.length, 0);
  return [
    entry.card.savedBy === "tutor" ? "Saved by tutor" : "Saved by you",
    entry.hints ? plural(entry.hints, "hint") + " used" : "",
    practice ? plural(practice, "practice attempt") : entry.attempts ? plural(entry.attempts, "attempt") : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The kind label for a card ("Diagram card", "Typed answer"). */
export function cardKind(question: Pick<Question, "kind">): string {
  return question.kind === "diagram_selection" ? "Diagram card" : QUESTION_KIND_LABEL[question.kind];
}

/** The topics a filter chip can choose, in first-seen order. */
export function bankTopics(cards: readonly BankEntry[]): string[] {
  return [...new Set(cards.map((c) => c.question.topic ?? "general"))];
}

/** Find a card by topic, lesson or goal. Every query word must match some searchable text. */
export function filterBank(cards: readonly BankEntry[], query: string, topic: string | null = null): BankEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return cards.filter((c) => {
    if (topic && (c.question.topic ?? "general") !== topic) return false;
    const hay = [
      c.question.prompt, c.question.skill.label, c.question.topic ?? "", c.lessonTitle, c.card.reason ?? "",
      ...(c.goalTitles ?? []),
    ].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** The first answer, in words: the typed answer, or the marks placed. */
export function firstAnswerText(attempt: Attempt | null): string {
  if (!attempt) return "Not answered yet.";
  if ("attachments" in attempt.result) return attempt.result.attachments.map(({ name, page }) => page ? `${name} (page ${page})` : name).join(", ");
  if ("labels" in attempt.result) return attempt.result.labels.join(", ");
  if (attempt.answer !== null) return attempt.answer;
  return `${plural(attempt.selected.length, "mark")} placed: ${attempt.selected.map((s) => `(${Math.round(s.x)}, ${Math.round(s.y)})`).join(", ")}`;
}

/** How the first answer was made ("no hints used", "after 1 hint"). */
export function firstAnswerHelp(attempt: Attempt | null): string {
  if (!attempt) return "";
  const hints = attempt.assistance.filter((a) => a.kind === "hint").length;
  const revealed = attempt.assistance.some((a) => a.kind === "reveal");
  if (revealed) return "after seeing the answer";
  return hints ? `after ${plural(hints, "hint")}` : "no hints used";
}

const DIAGRAM_PAD = 36;

/** The box a frozen diagram's objects fit in, padded (Revisit, web and Mac). */
export function diagramBounds(objects: ReadonlyArray<Pick<CanvasObject, "x" | "y" | "width" | "height">>): { x: number; y: number; width: number; height: number } {
  if (!objects.length) return { x: 0, y: 0, width: 400, height: 200 };
  const x = Math.min(...objects.map((o) => o.x)) - DIAGRAM_PAD;
  const y = Math.min(...objects.map((o) => o.y)) - DIAGRAM_PAD;
  const right = Math.max(...objects.map((o) => o.x + o.width)) + DIAGRAM_PAD;
  const bottom = Math.max(...objects.map((o) => o.y + o.height)) + DIAGRAM_PAD;
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

/** Submitted mark ID → whether it was on every ring (a diagram attempt's grading). */
export function gradedMarks(attempt: Attempt | null): Map<string, boolean> {
  if (!attempt) return new Map();
  const marks = "marks" in attempt.result ? attempt.result.marks : [];
  return new Map(attempt.selected.map((s, i) => [s.objectId, marks[i] ?? false]));
}

/** The plain words the tutor gets for a Practice turn. */
export function practiceMessage(skill: QuestionSkill): string {
  return `Practice: give me a fresh example testing “${skill.label}”.`;
}
