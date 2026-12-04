import { describe, expect, it } from "vitest";
import { activeQuestion, gradeNumericAnswer, parseNumberAnswer, renderLearnerContext, type TutorLearnerContext } from "../src/index.ts";

describe("typed answers (S12)", () => {
  it.each([
    ["12", 12],
    [" 11/12 ", 11 / 12],
    ["\\frac{11}{12}", 11 / 12],
    ["$\\frac{3}{4}$", 0.75],
    ["1 1/2", 1.5],
    ["-3/4", -0.75],
    ["0.25", 0.25],
    [".5", 0.5],
    ["75 km/h", 75],
    ["1,200", 1200],
  ])("reads %s", (text, value) => expect(parseNumberAnswer(text)).toBeCloseTo(value as number, 9));

  it.each(["", "twelve", "1/0", "3/", "1 2", "12 13/"])("refuses %s", (text) => expect(parseNumberAnswer(text)).toBeNull());

  it("grades within the tolerance and keeps the expected value out of the result", () => {
    const r = gradeNumericAnswer({ kind: "numeric", value: 11 / 12, tolerance: 1e-4 }, "11/12", 11 / 12);
    expect(r).toMatchObject({ kind: "numeric", status: "correct", correct: true, given: "11/12" });
    const w = gradeNumericAnswer({ kind: "numeric", value: 11 / 12, tolerance: 1e-4 }, "3/7", 3 / 7);
    expect(w).toMatchObject({ status: "incorrect", correct: false });
    expect(JSON.stringify(w)).not.toContain(String(11 / 12).slice(0, 6));
  });
});

describe("the active question", () => {
  const q = (id: string, opts: { correct?: boolean; target?: boolean } = {}) => ({
    question: { id, target: opts.target ? { observationId: "o", step: "s", freshFor: null } : null },
    attempts: opts.correct ? [{ result: { correct: true } }] : [],
    evidence: [],
  });
  const pick = (xs: Array<ReturnType<typeof q>>) => (activeQuestion(xs as never) as ReturnType<typeof q> | null)?.question.id;
  it("is the latest open fresh exercise, else the first open question", () => {
    expect(pick([q("a"), q("b")])).toBe("a");
    expect(pick([q("a"), q("b"), q("f", { target: true })])).toBe("f");
    expect(pick([q("a"), q("f", { target: true, correct: true })])).toBe("a");
  });
});

describe("learner context for a model prompt", () => {
  it("says unknown for untested skills and leads with the corrections", () => {
    const ctx: TutorLearnerContext = {
      lessonId: "l",
      topics: ["gps"],
      activeQuestion: null,
      skills: [{ skill: { id: "gps.b", label: "Touching rings" }, status: "unknown" }],
      observations: [],
      corrections: [
        { id: "c", lessonId: "l", skill: { id: "gps.a", label: "Third ring" }, said: "I just misread the radius", replaced: "Needed a hint.", interpretation: "Understands it.", status: "with_help", createdAt: "a" },
      ],
    };
    const text = renderLearnerContext(ctx);
    expect(text).toContain("Touching rings: unknown (not tested yet)");
    expect(text).toContain("the learner said “I just misread the radius”. Was: Needed a hint. Now: Understands it.");
    expect(renderLearnerContext(null)).toBe("");
  });
});
