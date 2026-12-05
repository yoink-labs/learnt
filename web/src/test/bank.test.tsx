/** S13 web: the question bank list, Revisit's frozen diagram and first answer, Practice history, and saving from the question card. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fixture from "@learnt/protocol/fixtures/protocol.json" with { type: "json" };
import { layoutObjects, type AnswerView, type CardRevisit, type QuestionBank, type QuestionState } from "@learnt/protocol";
import { BankList, CardDetail } from "../bank/QuestionBank.tsx";
import { diagramBounds, FrozenDiagram, gradedMarks } from "../bank/FrozenDiagram.tsx";
import { QuestionCard } from "../canvas/QuestionCard.tsx";
import { parseRoute } from "../router.ts";

const bank = fixture.bank.bank as unknown as QuestionBank;
const revisit = fixture.bank.revisit as unknown as CardRevisit;
const entry = bank.cards[0]!;
const noop = () => {};

const list = (props: Partial<Parameters<typeof BankList>[0]> = {}) =>
  renderToStaticMarkup(
    <BankList cards={bank.cards} query="" topic={null} selected={null} practicing={null} onQuery={noop} onTopic={noop} onRevisit={noop} onPractice={noop} {...props} />,
  );

describe("question bank list", () => {
  it("lists each card with its topic, kind, badge, foot line, Revisit and Practice", () => {
    const html = list({ selected: entry.card.id });
    expect(html).toContain("All (1)");
    expect(html).toContain("GPS · Diagram card");
    expect(html).toContain("Practiced");
    expect(html).toContain("Saved by tutor · 1 practice attempt");
    expect(html).toContain('data-testid="revisit"');
    expect(html).toContain('data-testid="practice"');
    expect(html).toContain("q-card--selected");
  });

  it("filters by words and topic, and says when nothing matches", () => {
    expect(list({ query: "fractions" })).toContain("No saved card matches “fractions”.");
    expect(list({ topic: "gps" })).toContain('data-testid="bank-card"');
    expect(list({ cards: [] })).toContain("No saved cards yet.");
    expect(list({ practicing: entry.card.id })).toContain("Starting…");
  });
});

describe("Revisit", () => {
  it("shows the diagram frozen when asked, the preserved first answer, the correction and the practice history", () => {
    const html = renderToStaticMarkup(<CardDetail data={revisit} practicing={false} onPractice={noop} error={null} />);
    expect(html).toContain("Saved automatically by Tutor");
    expect(html).toContain(`Original diagram (frozen as asked, version ${revisit.canvasSequence})`);
    expect(html).toContain('data-testid="frozen-diagram"');
    expect(html).toContain("First answer (preserved)");
    expect(html).toContain("1 mark placed: (300, 260)");
    expect(html).toContain("no hints used");
    expect(html).toContain(revisit.firstAttempt!.result.feedback);
    expect(html).toContain(revisit.correction!.text);
    expect(html).toContain("Practice history (1 linked attempt)");
    expect(html).toContain("Passed independently");
    // The link back to the exchange.
    expect(html).toContain(`#/lessons/${revisit.card.lessonId}?message=${revisit.exchange.messageId}`);
  });

  it("renders Markdown in the saved prompt and feedback with valid heading and block markup", () => {
    const data: CardRevisit = {
      ...revisit,
      question: { ...revisit.question, prompt: "**Find** the receiver." },
      firstAttempt: { ...revisit.firstAttempt!, result: { ...revisit.firstAttempt!.result, feedback: "> Check every ring." } },
    };
    const html = renderToStaticMarkup(<CardDetail data={data} practicing={false} onPractice={noop} error={null} />);
    expect(html).toMatch(/<h1 class="detail-title"><span class="prose">.*<strong><span>Find<\/span><\/strong>.*<\/h1>/);
    expect(html).toMatch(/<div class="answer-result[^"]*"><div class="prose"><blockquote>/);
  });

  it("an unanswered card says so and freezes the diagram as asked", () => {
    const data: CardRevisit = { ...revisit, firstAttempt: null, correction: null, practice: [], attempts: 0 };
    const html = renderToStaticMarkup(<CardDetail data={data} practicing error="The tutor is still replying." onPractice={noop} />);
    expect(html).toContain("frozen as asked");
    expect(html).toContain("Not answered yet.");
    expect(html).not.toContain("Correction");
    expect(html).toContain("No practice yet.");
    expect(html).toContain("The tutor is still replying.");
  });

  it("draws rings and the submitted marks with how they were graded", () => {
    const html = renderToStaticMarkup(<FrozenDiagram objects={revisit.objects} attempt={revisit.firstAttempt} label="frozen" />);
    expect(html).toContain("Satellite A");
    expect(html).toContain("P1 ✓");
    expect(html).toContain("frozen__mark--right");
    expect(gradedMarks(revisit.firstAttempt)).toEqual(new Map([["mark_1", true]]));
    expect(gradedMarks(null).size).toBe(0);
    const box = diagramBounds(layoutObjects(revisit.objects));
    expect(box).toEqual({ x: -6, y: -16, width: 372, height: 372 });
    expect(diagramBounds([])).toEqual({ x: 0, y: 0, width: 400, height: 200 });
  });
});

describe("routes", () => {
  it("opens the bank and a card", () => {
    expect(parseRoute("#/bank")).toEqual({ name: "bank" });
    expect(parseRoute("#/bank/card_01")).toEqual({ name: "bank", cardId: "card_01" });
    expect(parseRoute("#/lessons/l1")).toMatchObject({ name: "lesson", lessonId: "l1" });
  });
});

describe("saving from the question card", () => {
  const state: QuestionState = {
    question: { ...entry.question, practiceOf: undefined },
    attempts: [entry.firstAttempt!],
    evidence: [],
    status: entry.status,
    draft: null,
  };
  const view: AnswerView = { questions: [state], submitting: null, error: null, last: null, selected: null, recording: null };
  const answers = { select: noop, record: async () => null, editDraft: noop, open: async () => {}, clearError: noop } as never;
  const card = (props: Record<string, unknown>) =>
    renderToStaticMarkup(<QuestionCard view={view} answers={answers} markCount={1} marking={false} viewing={null} onMarkTool={noop} onCheck={noop} {...props} />);

  it("offers Save to question bank, then Open card once saved", () => {
    expect(card({ onSave: noop, savedCards: new Map() })).toContain("Save to question bank");
    expect(card({ onSave: noop, savedCards: new Map(), saving: state.question.id })).toContain("Saving…");
    const saved = card({ onSave: noop, savedCards: new Map([[state.question.id, "card_01"]]) });
    expect(saved).toContain("Saved to your question bank.");
    expect(saved).toContain("#/bank/card_01");
    expect(card({})).not.toContain("question bank");
  });

  it("keeps a live question's Markdown list inside a block container", () => {
    const markdown: AnswerView = { ...view, questions: [{ ...state, question: { ...state.question, prompt: "Find the receiver.\n\n1. Check A.\n2. Check B." } }] };
    expect(card({ view: markdown })).toMatch(/<div class="question-card__prompt"><div class="prose">.*<ol\b/);
  });

  it("marks a practice question and links to its card", () => {
    const practice: AnswerView = { ...view, questions: [{ ...state, question: { ...state.question, practiceOf: "card_01" } }] };
    const html = renderToStaticMarkup(
      <QuestionCard view={practice} answers={answers} markCount={0} marking={false} viewing={null} onMarkTool={noop} onCheck={noop} onSave={noop} />,
    );
    expect(html).toContain('data-testid="practice-question"');
    expect(html).toContain("#/bank/card_01");
    expect(html).not.toContain("Save to question bank");
  });
});
