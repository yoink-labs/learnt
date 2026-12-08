import { describe, expect, it } from "vitest";
import fixture from "../fixtures/protocol.json" with { type: "json" };
import {
  activeQuestion,
  bankTopics,
  cardBadge,
  cardFoot,
  cardKind,
  diagramBounds,
  filterBank,
  gradedMarks,
  firstAnswerHelp,
  firstAnswerText,
  isBankCommand,
  practiceMessage,
  renderLearnerContext,
  type Attempt,
  type BankCommand,
  type BankEntry,
  type CardRevisit,
  type CardSavedEvent,
  type LessonEvent,
  type QuestionBank,
  type TutorLearnerContext,
} from "../src/index.ts";

const bank = fixture.bank.bank as unknown as QuestionBank;
const entry = bank.cards[0]!;
const revisit = fixture.bank.revisit as unknown as CardRevisit;

const withStatus = (e: BankEntry, status: BankEntry["status"]["status"], practice: BankEntry["practice"] = []): BankEntry => ({
  ...e,
  status: { ...e.status, status },
  practice,
});

describe("question bank fixture (S13)", () => {
  it("has save and Practice commands and a card.saved event", () => {
    const commands = fixture.bank.commands as BankCommand[];
    expect(commands.map((c) => c.kind)).toEqual(["card.save", "card.practice"]);
    expect(commands.every(isBankCommand)).toBe(true);
    expect(isBankCommand({ kind: "message.send" })).toBe(false);
    const saved = fixture.bank.events[0] as CardSavedEvent;
    expect(saved.type).toBe("card.saved");
    expect(saved.result.card).toEqual(entry.card);
    const opened = fixture.bank.events[1] as LessonEvent;
    expect(opened.type === "question.opened" && opened.result.question.practiceOf).toBe(entry.card.id);
  });

  it("Revisit carries the frozen canvas of the first answer", () => {
    expect(revisit.canvasSequence).toBe(revisit.firstAttempt!.canvasSequence);
    expect(revisit.objects.map((o) => o.id).sort()).toEqual(Object.keys(revisit.firstAttempt!.objectRevisions).filter((id) => revisit.objects.some((o) => o.id === id)).sort());
  });
});

describe("bank display helpers", () => {
  it("badges by what the evidence says, practice first", () => {
    expect(cardBadge(entry)).toEqual({ text: "Practiced", tone: "good" });
    expect(cardBadge(withStatus(entry, "difficulty"))).toEqual({ text: "Worth revisiting", tone: "due" });
    expect(cardBadge(withStatus(entry, "with_help"))).toEqual({ text: "With help", tone: "help" });
    expect(cardBadge(withStatus(entry, "independent"))).toEqual({ text: "Independent", tone: "good" });
    expect(cardBadge(withStatus(entry, "unknown"))).toEqual({ text: "Not answered", tone: "neutral" });
    const tried = [{ ...entry.practice[0]!, status: { status: "difficulty" as const, attemptId: "x", correctionId: null } }];
    expect(cardBadge(withStatus(entry, "difficulty", tried))).toEqual({ text: "Practising", tone: "due" });
  });

  it("foot line, kind and first answer in words", () => {
    expect(cardFoot(entry)).toBe("Saved by tutor · 1 practice attempt");
    expect(cardFoot({ ...entry, practice: [], hints: 2, attempts: 3, card: { ...entry.card, savedBy: "learner" } })).toBe("Saved by you · 2 hints used · 3 attempts");
    expect(cardKind(entry.question)).toBe("Diagram card");
    expect(cardKind({ kind: "numeric" })).toBe("Typed answer");
    expect(firstAnswerText(entry.firstAttempt)).toBe("1 mark placed: (300, 260)");
    expect(firstAnswerText({ ...entry.firstAttempt!, answer: "11/12" } as Attempt)).toBe("11/12");
    expect(firstAnswerText(null)).toBe("Not answered yet.");
    expect(firstAnswerHelp(entry.firstAttempt)).toBe("no hints used");
    expect(firstAnswerHelp({ ...entry.firstAttempt!, assistance: [{ kind: "hint", evidenceId: "e", level: 1 }] })).toBe("after 1 hint");
    expect(firstAnswerHelp({ ...entry.firstAttempt!, assistance: [{ kind: "reveal", evidenceId: "e" }] })).toBe("after seeing the answer");
  });

  it("finds a card by topic, lesson or goal words", () => {
    const fractions: BankEntry = {
      ...entry,
      card: { ...entry.card, id: "card_02", reason: null },
      lessonTitle: "Adding fractions",
      goalTitles: ["Workshop preparation", "Entrance exam"],
      question: { ...entry.question, id: "q2", prompt: "What is 1/4 + 2/3?", topic: "fractions", skill: { id: "fractions.add", label: "Adding" } },
    };
    const cards = [entry, fractions];
    expect(bankTopics(cards)).toEqual(["gps", "fractions"]);
    expect(filterBank(cards, "").length).toBe(2);
    expect(filterBank(cards, "gps finds").map((c) => c.card.id)).toEqual(["card_01"]);
    expect(filterBank(cards, "FRACTIONS").map((c) => c.card.id)).toEqual(["card_02"]);
    expect(filterBank(cards, "rings", "fractions")).toEqual([]);
    expect(filterBank(cards, "", "gps").map((c) => c.card.id)).toEqual(["card_01"]);
    expect(filterBank(cards, "another look").map((c) => c.card.id)).toEqual(["card_01"]);
    expect(filterBank(cards, "WORKSHOP preparation")).toEqual([fractions]);
    expect(filterBank(cards, "entrance exam")).toEqual([fractions]);
    expect(filterBank(cards, "workshop fractions", "fractions")).toEqual([fractions]);
    expect(filterBank(cards, "workshop", "gps")).toEqual([]);
  });

  it("the practice request reaches the tutor's notes, and an open practice question is the active one", () => {
    const ctx: TutorLearnerContext = {
      lessonId: "lsn_01", topics: ["gps"], activeQuestion: null, skills: [], observations: [], corrections: [],
      practice: { cardId: "card_01", questionId: "q_rings", kind: "diagram_selection", prompt: "Mark the crossings.", skill: entry.question.skill, topic: "gps", summary: "first answer incorrect" },
    };
    const text = renderLearnerContext(ctx);
    expect(text).toContain("Practice requested on saved card card_01");
    expect(text).toContain('practiceOf: "card_01"');
    expect(renderLearnerContext({ ...ctx, practice: null })).toBe("");
    expect(practiceMessage(entry.question.skill)).toBe("Practice: give me a fresh example testing “Where two distance rings cross”.");

    const open = (id: string, practiceOf?: string) => ({ question: { id, version: 1, practiceOf }, attempts: [], evidence: [] });
    expect(activeQuestion([open("a"), open("b"), open("p", "card_01")])?.question.id).toBe("p");
    expect(activeQuestion([open("a"), open("b")])?.question.id).toBe("a");
  });
});

describe("frozen diagram helpers (web and Mac Revisit)", () => {
  it("bounds the objects with padding and grades the submitted marks", () => {
    expect(diagramBounds(revisit.objects)).toEqual({ x: -6, y: -16, width: 372, height: 372 });
    expect(diagramBounds([])).toEqual({ x: 0, y: 0, width: 400, height: 200 });
    expect(gradedMarks(revisit.firstAttempt)).toEqual(new Map([["mark_1", true]]));
    const numeric = { ...revisit.firstAttempt!, selected: [], result: { kind: "numeric", status: "correct", correct: true, given: "1", value: 1, feedback: "" } } as Attempt;
    expect(gradedMarks(numeric).size).toBe(0);
    expect(gradedMarks(null).size).toBe(0);
  });
});
