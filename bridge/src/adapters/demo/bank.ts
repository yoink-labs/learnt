/**
 * The demo tutor's question bank (S13), deterministic like the rest of it:
 *
 *  - save: an exchange is worth revisiting when the first answer was wrong or
 *    the question was solved only after a hint or the answer. The demo saves
 *    it through the save_to_bank classroom tool with why and a correction in
 *    plain words; routine questions (right first time, unassisted) stay in
 *    the lesson history;
 *  - practice: on a Practice turn the learner context names the saved card.
 *    The demo opens one fresh question testing the same skill with
 *    `practiceOf` — new rings for GPS, a new sum for fractions — so its
 *    attempts are stored apart from the original's.
 */
import { ringBox, type BankCard, type LessonQuestions, type PracticeRequest, type QuestionState } from "@learnt/protocol";
import type { TurnSink } from "../types.ts";
import { FOOTER, FRACTIONS_FIXTURE, GPS_FRESH, type DemoTools } from "./adapt.ts";

/** The tutor's correction for each fixture skill, saved with the card. */
export const BANK_NOTES: Record<string, string> = {
  "gps.two-rings": "Two rings that overlap cross at exactly two points, and both are candidates: each is the right distance from both satellites.",
  "gps.third-ring": "Of the two places rings A and B cross, only the one also on ring C is the receiver. The third distance rules the other crossing out.",
  "gps.touching-rings": "Two rings touch at one point when their centres are exactly r₁ + r₂ apart; that single point lies on the line between the centres.",
  "fractions.common-denominator": "The lowest common denominator is the smallest number both denominators divide into — list multiples of each until they meet.",
  "fractions.convert-and-add": "Rewrite both fractions over the common denominator first, then add only the numerators and keep the denominator.",
};

/** Why a question is worth revisiting, or null when it went routinely (right first time, no help). */
export function worthRevisiting(q: QuestionState): string | null {
  if (q.question.practiceOf) return null;
  const first = q.attempts[0];
  if (!first || first.result.status === "ungraded") return null;
  if (!first.result.correct) return "Your first answer wasn't right — worth another look.";
  const helped = first.assistance.some((a) => a.kind === "hint" || a.kind === "reveal");
  return helped ? "You solved it after a hint — worth trying again on your own." : null;
}

/** Save every question worth revisiting that isn't saved yet. Returns the cards saved on this turn. */
export function demoAutoSave(t: DemoTools | null, lesson: LessonQuestions | null): Array<{ card: BankCard; label: string }> {
  if (!t || !lesson) return [];
  const saved: Array<{ card: BankCard; label: string }> = [];
  for (const q of lesson.questions) {
    const reason = worthRevisiting(q);
    if (!reason) continue;
    const note = BANK_NOTES[q.question.skill.id] ?? q.attempts[0]?.result.feedback;
    const out = t.ok<{ card: BankCard; created: boolean }>("save_to_bank", { questionId: q.question.id, reason, ...(note && { note }) });
    if (out?.created) saved.push({ card: out.card, label: q.question.skill.label });
  }
  return saved;
}

/** The line a reply adds when the demo saved cards on this turn. */
export function savedLine(saved: Array<{ label: string }>): string | null {
  if (!saved.length) return null;
  const names = saved.map((s) => `“${s.label}”`).join(" and ");
  return `I saved ${names} to your question bank — Revisit shows your first answer on the diagram as it was, and Practice gives you a fresh example.`;
}

/** Insert a line before the demo footer (or at the end). */
export function beforeFooter(reply: string, line: string | null): string {
  if (!line) return reply;
  return reply.endsWith(FOOTER) ? `${reply.slice(0, -FOOTER.length)}${line}\n\n${FOOTER}` : `${reply}\n\n${line}`;
}

/** Practice satellites, drawn to the right of the lesson's fresh examples. P and Q cross twice; R picks one. */
const PRACTICE_DX = 700;

export function gpsPracticeIds(lessonId: string, n: number) {
  const id = (part: string) => `gps-practice${n}-${part}-${lessonId}`.slice(0, 128);
  return { ring: (key: string) => id(`ring-${key}`), label: (key: string) => id(`label-${key}`), question: id("question"), dy: (n - 1) * 420 };
}

export function fractionPracticeId(lessonId: string, n: number): string {
  return `frac-practice-${n}-${lessonId}`.slice(0, 128);
}

const lcm = (a: number, b: number): number => {
  const gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x);
  return (a * b) / gcd(a, b);
};

/**
 * Open a practice question for the card this turn is for. Returns the reply,
 * or null when there is no Practice request on this turn.
 */
export function demoPractice(lessonId: string, practice: PracticeRequest | null | undefined, lesson: LessonQuestions | null, sink: TurnSink): string | null {
  if (!practice || !sink.question) return null;
  if (practice.openedQuestionId) return `Your practice question for “${practice.skill.label}” is ready on the question card.

${FOOTER}`;
  const n = (lesson?.questions.filter((q) => q.question.practiceOf).length ?? 0) + 1;
  const skill = practice.skill;
  let opened = false;
  if (practice.topic === "gps") {
    const ids = gpsPracticeIds(lessonId, n);
    const names: Record<string, string> = { d: "Satellite P", e: "Satellite Q", f: "Satellite R" };
    const [d, e] = GPS_FRESH.rings;
    const touching = skill.id === "gps.touching-rings";
    const twoRings = skill.id === "gps.two-rings";
    const rings = touching ? [d, { ...e, center: { x: d.center.x + d.r + e.r, y: d.center.y } }] : twoRings ? [d, e] : GPS_FRESH.rings;
    for (const ring of rings) {
      const name = names[ring.key]!;
      const center = { x: ring.center.x + PRACTICE_DX, y: ring.center.y + ids.dy };
      const made = sink.canvas?.({ kind: "object.create", objectId: ids.ring(ring.key), object: { kind: "ring", ...ringBox(center, ring.r), text: name } });
      if (made?.ok) {
        const km = (ring.r * 100).toLocaleString("en-US").replace(",", "{,}");
        sink.canvas?.({
          kind: "object.create",
          objectId: ids.label(ring.key),
          object: { kind: "text", anchorId: ids.ring(ring.key), ...ring.label, width: 200, height: 40, text: `$r_${name.slice(-1)} = ${km}\\,\\text{km}$` },
        });
      }
    }
    const out = sink.question({
      questionId: ids.question,
      prompt: touching
        ? "Practice — rings P and Q just touch. Mark the one position on both rings, then Check my answer."
        : twoRings
          ? "Practice — a receiver is 15,000 km from satellite P and 13,000 km from Q. Mark every point where rings P and Q cross, then Check my answer."
          : "Practice — three new satellites: the receiver is 15,000 km from P, 13,000 km from Q and 10,000 km from R. Mark the one position on all three rings, then Check my answer.",
      criteria: { kind: "ring_intersection", ringIds: rings.map((r) => ids.ring(r.key)), tolerance: 12 },
      hints: touching ? ["Look along the line between the two centres."] : twoRings ? ["Two overlapping rings cross at two points — mark both."] : ["Find where P and Q cross first.", "Ring R passes through only one of those crossings."],
      practiceOf: practice.cardId,
    });
    opened = out.ok;
  } else if (practice.topic === "fractions") {
    const [a, b, c, d] = FRACTIONS_FIXTURE.fresh[n % FRACTIONS_FIXTURE.fresh.length]!;
    const lcd = lcm(b, d);
    const denominator = skill.id === "fractions.common-denominator";
    const out = sink.question({
      questionId: fractionPracticeId(lessonId, n),
      prompt: denominator
        ? `Practice — what is the lowest common denominator of $\\frac{${a}}{${b}}$ and $\\frac{${c}}{${d}}$? Type a number, then Check my answer.`
        : `Practice — what is $\\frac{${a}}{${b}} + \\frac{${c}}{${d}}$? Type it as a fraction, then Check my answer.`,
      criteria: { kind: "numeric", value: denominator ? lcd : a / b + c / d, tolerance: denominator ? 0 : 1e-4 },
      hints: denominator ? [`List multiples of ${b} and ${d} until one appears in both lists.`] : [`Rewrite both fractions over ${lcd}, then add the numerators.`],
      practiceOf: practice.cardId,
    });
    opened = out.ok;
  } else {
    return [`In the demo I can only make practice questions for the GPS and fractions lessons. Your saved card “${skill.label}” is still in the bank to revisit.`, FOOTER].join("\n\n");
  }
  if (!opened) return null;
  return [
    `Here's a fresh question testing “${skill.label}” — practice for the card in your question bank.`,
    "It's on the question card with its own attempts. Your original first answer stays on the saved card, unchanged, so you can compare them.",
    FOOTER,
  ].join("\n\n");
}
