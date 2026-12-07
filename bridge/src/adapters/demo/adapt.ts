/**
 * The demo tutor's adaptation (S12), deterministic so the pilot walkthrough is
 * a repeatable test:
 *
 *  - observe: after each turn's own evidence is recorded, file one observation
 *    per question with new assessed evidence (attempts, hints, reveals), citing
 *    those exact records and the chat message a hint came from;
 *  - correct: "I actually understood that, I just misread the radius"
 *    supersedes the interpretation of the step the learner is on;
 *  - honour: the next turn restates the correction and teaches from it;
 *  - fresh exercise: "can I try a fresh example?" opens a new question aimed at
 *    the unresolved step — new rings for GPS, a new sum for fractions.
 *
 * The fractions lesson is the second subject: two typed-answer steps.
 */
import {
  ringBox,
  type ContextObservation,
  type LessonQuestions,
  type Observation,
  type Point,
  type QuestionState,
  type TutorLearnerContext,
} from "@learnt/protocol";
import type { TurnSink, TutorToolOutcome } from "../types.ts";

/** The classroom tools a real model calls, for one demo turn (unique action IDs per call). */
export interface DemoTools {
  ok<T>(name: string, args?: Record<string, unknown>): T | null;
  raw(name: string, args?: Record<string, unknown>): TutorToolOutcome;
}

export function demoTools(sink: TurnSink, turnId: string): DemoTools | null {
  if (!sink.tool) return null;
  let n = 0;
  const raw = (name: string, args: Record<string, unknown> = {}) => sink.tool!({ name, actionId: `demo-${turnId}-s12-${name}-${n++}`, args });
  return {
    raw,
    ok<T>(name: string, args: Record<string, unknown> = {}) {
      const out = raw(name, args);
      return out.ok ? (out.value as T) : null;
    },
  };
}

export const FOOTER = "(Demo tutor — deterministic reply, no model was called.)";

// ---------------------------------------------------------------- intents

/** "I actually understood that, I just misread the radius": a correction of the tutor's interpretation. */
export function isObservationCorrection(text: string): boolean {
  return /\b(i (actually |really )?(understood|understand|get|got|knew|know) (that|it|this)|that'?s not (it|right|what happened)|i just (misread|mixed up|miscounted|slipped|typed))\b/i.test(text);
}

/** "Can I try a fresh example?" */
export function wantsFreshExercise(text: string): boolean {
  return /\b(fresh|another|new|different) (example|exercise|one|problem|question|go)\b|\btry (it )?again with\b|\bmore practi[cs]e\b/i.test(text);
}

/** A message about adding fractions starts the fractions lesson (the second subject). */
export function isFractionsTopic(text: string): boolean {
  return /\b(fractions?|denominators?|numerators?)\b/i.test(text);
}

// ---------------------------------------------------------------- fractions fixture

export const FRACTIONS_FIXTURE = {
  sum: "$\\frac{1}{4} + \\frac{2}{3}$",
  steps: [
    {
      key: "lcd",
      skill: { id: "fractions.common-denominator", label: "Finding a common denominator" },
      prompt: "Step 1 — what is the lowest common denominator of $\\frac{1}{4}$ and $\\frac{2}{3}$? Type a number, then Check my answer.",
      value: 12,
      tolerance: 0,
      hints: ["List multiples of 4 and of 3 until one appears in both lists.", "4, 8, 12 … and 3, 6, 9, 12 … — the first one they share is the answer."],
      solution: "12: it is the smallest number both 4 and 3 divide into.",
    },
    {
      key: "add",
      skill: { id: "fractions.convert-and-add", label: "Rewriting over the common denominator and adding" },
      prompt: "Step 2 — rewrite both fractions over 12 and add them. What is $\\frac{1}{4} + \\frac{2}{3}$? Type it as a fraction, then Check my answer.",
      value: 11 / 12,
      tolerance: 1e-4,
      hints: [
        "Multiply the top and bottom of $\\frac{1}{4}$ by 3, and of $\\frac{2}{3}$ by 4, so both are in twelfths.",
        "$\\frac{3}{12} + \\frac{8}{12}$: add the numerators and keep the denominator.",
      ],
      solution: "$\\frac{1}{4} = \\frac{3}{12}$ and $\\frac{2}{3} = \\frac{8}{12}$, so the sum is $\\frac{11}{12}$.",
    },
  ],
  /** Fresh sums for the convert-and-add step: [a, b, c, d] is a/b + c/d. */
  fresh: [
    [2, 5, 1, 3],
    [3, 4, 1, 6],
    [1, 2, 2, 7],
  ] as Array<[number, number, number, number]>,
} as const;

export function fractionIds(lessonId: string) {
  const id = (part: string) => `frac-${part}-${lessonId}`.slice(0, 128);
  return { sum: id("sum"), note: id("note"), step: (key: string) => id(`question-${key}`), fresh: (n: number) => id(`fresh-${n}`) };
}

export const FRACTIONS_REPLY = [
  "To add fractions, both parts have to count the same size of piece — so first find a denominator both share, then rewrite each fraction over it and add the numerators.",
  `I've put ${FRACTIONS_FIXTURE.sum} on the canvas. The question card has two steps: the common denominator, then the sum.`,
  "Ask for a hint whenever you want one — I'll note that you used it.",
].join("\n\n");

export function demoFractionsLesson(lessonId: string, sink: TurnSink): void {
  const ids = fractionIds(lessonId);
  if (sink.canvas) {
    sink.canvas({ kind: "object.create", objectId: ids.sum, object: { kind: "text", x: 60, y: 60, width: 360, height: 70, text: FRACTIONS_FIXTURE.sum } });
    sink.canvas({
      kind: "object.create",
      objectId: ids.note,
      object: { kind: "text", x: 60, y: 160, width: 420, height: 60, text: "1. common denominator → 2. rewrite both and add the numerators" },
    });
  }
  for (const step of FRACTIONS_FIXTURE.steps) {
    sink.question?.({
      questionId: ids.step(step.key),
      prompt: step.prompt,
      criteria: { kind: "numeric", value: step.value, tolerance: step.tolerance },
      skill: { ...step.skill },
      hints: [...step.hints],
      solution: step.solution,
      topic: "fractions",
    });
  }
}

// ---------------------------------------------------------------- GPS fresh example

/** A second receiver with three new satellites (world units, 1 = 100 km). D and E cross twice; F picks one. */
export const GPS_FRESH = {
  receiver: { x: 900, y: 260 } as Point,
  rings: [
    { key: "d", name: "Satellite D", center: { x: 810, y: 140 }, r: 150, label: { x: -10, y: -50 } },
    { key: "e", name: "Satellite E", center: { x: 1020, y: 210 }, r: 130, label: { x: 120, y: -50 } },
    { key: "f", name: "Satellite F", center: { x: 960, y: 340 }, r: 100, label: { x: 110, y: 206 } },
  ],
  hints: [
    "Find where rings D and E cross first — two rings meet at two points.",
    "Ring F passes through only one of those two crossings. That one is the receiver.",
  ],
} as const;

/** Stable IDs for the nth fresh GPS example. Each one is drawn lower on the canvas so they don't overlap. */
export function gpsFreshIds(lessonId: string, n: number) {
  const id = (part: string) => `gps-fresh${n}-${part}-${lessonId}`.slice(0, 128);
  return { ring: (key: string) => id(`ring-${key}`), label: (key: string) => id(`label-${key}`), question: id("question"), dy: (n - 1) * 420 };
}

// ---------------------------------------------------------------- observe

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What one question's evidence says, in the tutor's words. */
function reading(q: QuestionState): { interpretation: string; unresolved: string | null } | null {
  const label = `“${q.question.skill.label}”`;
  const hints = q.evidence.filter((e) => e.kind === "hint").length;
  const revealed = q.evidence.some((e) => e.kind === "reveal");
  const n = q.attempts.length;
  const help = [hints ? plural(hints, "hint") : "", revealed ? "seeing the answer" : ""].filter(Boolean).join(" and ");
  const fresh = q.question.target ? " (a fresh example)" : "";
  switch (q.status.status) {
    case "independent":
      return { interpretation: `Solved ${label}${fresh} ${n === 1 ? "on the first try" : `after ${n} attempts`} with no hints.`, unresolved: null };
    case "with_help":
      return { interpretation: `Solved ${label}${fresh} after ${help || "help"}; not yet shown without help.`, unresolved: q.question.skill.label };
    case "difficulty":
      return { interpretation: `Tried ${label}${fresh} ${plural(n, "time")} without solving it yet${help ? `, after ${help}` : ""}.`, unresolved: q.question.skill.label };
    case "unknown":
      if (!hints && !revealed) return null;
      return { interpretation: `Asked for ${help} on ${label}${fresh} before answering — not tested yet.`, unresolved: q.question.skill.label };
  }
}

/**
 * File an observation for every question whose assessed evidence changed,
 * through the record_observation tool. Evidence this lesson's current reading
 * of the skill already cites is not observed again, so a correction of it
 * stays current until there is something new.
 */
export function demoObserve(t: DemoTools | null): number {
  const lesson = t?.ok<LessonQuestions>("read_questions") ?? null;
  if (!t || !lesson) return 0;
  const ctx = t.ok<TutorLearnerContext>("read_learner_context");
  const key = (refs: Array<{ kind: string; id: string }>) =>
    refs.filter((r) => r.kind !== "message").map((r) => `${r.kind}:${r.id}`).sort().join(",");
  let recorded = 0;
  const latest = new Map<string, { sequence: number; question: QuestionState }>();
  for (const q of lesson.questions) {
    if (!reading(q)) continue;
    const sequence = Math.max(0, q.attempts.at(-1)?.sequence ?? 0, q.evidence.at(-1)?.sequence ?? 0);
    const prior = latest.get(q.question.skill.id);
    if (!prior || sequence > prior.sequence) latest.set(q.question.skill.id, { sequence, question: q });
  }
  for (const { question: q } of latest.values()) {
    const read = reading(q);
    if (!read) continue;
    const help = q.evidence.filter((e) => e.kind === "hint" || e.kind === "reveal" || e.kind === "correction");
    const evidence = [
      ...q.attempts.slice(-12).map((a) => ({ kind: "attempt" as const, id: a.id })),
      ...help.slice(-6).map((e) => ({ kind: "evidence" as const, id: e.id })),
      // The chat message a hint was asked for in: the exchange behind the observation.
      ...[...new Set(help.slice(-6).flatMap((e) => (e.messageId ? [e.messageId] : [])))].map((id) => ({ kind: "message" as const, id })),
    ];
    const current = ctx?.observations.find((o) => o.skill.id === q.question.skill.id && key(o.refs) === key(evidence));
    if (current) continue; // nothing new since the current reading
    const out = t.raw("record_observation", {
      topic: q.question.topic ?? "general",
      skill: q.question.skill,
      questionId: q.question.id,
      interpretation: read.interpretation,
      status: q.status.status,
      pace: q.status.status === "independent" ? "faster" : "step-by-step",
      ...(read.unresolved && { unresolvedStep: read.unresolved }),
      evidence,
    });
    if (out.ok) recorded += 1;
  }
  return recorded;
}

// ---------------------------------------------------------------- choosing what to target

/** The interpretation a fresh example should aim at: the step the learner is on, else the latest open one (this lesson first). */
export function unresolvedTarget(ctx: TutorLearnerContext | null): ContextObservation | null {
  if (!ctx) return null;
  const open = ctx.observations.filter((o) => o.unresolvedStep);
  const active = ctx.activeQuestion?.skill.id;
  return open.find((o) => o.local && o.skill.id === active) ?? open.find((o) => o.local) ?? open[0] ?? null;
}

/** The interpretation a correction in chat applies to: the step the learner is on, else the latest one here. */
function correctionTarget(ctx: TutorLearnerContext | null): ContextObservation | null {
  if (!ctx) return null;
  const local = ctx.observations.filter((o) => o.local);
  const active = ctx.activeQuestion?.skill.id;
  return local.find((o) => o.skill.id === active && o.unresolvedStep) ?? local.find((o) => o.unresolvedStep) ?? local[0] ?? ctx.observations.find((o) => o.skill.id === active) ?? ctx.observations[0] ?? null;
}

const demonstrated = (ctx: TutorLearnerContext | null) =>
  (ctx?.observations ?? []).filter((o) => o.status === "independent").map((o) => `“${o.skill.label}”`);

// ---------------------------------------------------------------- correct

/** "I just misread the radius" → "misread the radius". */
function slip(text: string): string | null {
  const m = /\bi (?:just|only) (.+?)[.!]?$/i.exec(text.trim());
  return m ? m[1]!.trim() : null;
}

/** Record the learner's correction of the current interpretation, keeping the original. Returns the reply, or null when nothing applies. */
export function demoCorrectObservation(text: string, ctx: TutorLearnerContext | null, t: DemoTools | null): string | null {
  const target = correctionTarget(ctx);
  if (!target || !t) return null;
  const mistake = slip(text);
  const understood = /\bunderst(oo|an)d|\bget it|\bgot it|\bknew|\bknow\b/i.test(text);
  const interpretation = [
    understood ? `Understands ${`“${target.skill.label}”`} (learner's correction).` : `The learner disagrees with: ${target.interpretation}`,
    mistake ? `The slip was that they ${mistake} — not the method.` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const observation = t.ok<Observation>("correct_observation", {
    observationId: target.id,
    said: text.trim(),
    interpretation,
    unresolvedStep: mistake ? `Checking the details: they ${mistake}` : null,
  });
  if (!observation) return null;
  return [
    `Thanks — I've changed how I read “${target.skill.label}”. Before, I had: “${target.interpretation}” Now: “${observation.interpretation}”`,
    "Your original answers and the hint you used stay on record exactly as they were; only my interpretation changed. You can see both under “Why does the tutor think this?”.",
    FOOTER,
  ].join("\n\n");
}

/** The opening line of a turn that follows a correction: say how it changes the teaching. */
export function honourCorrection(ctx: TutorLearnerContext | null, honoured: Set<string>): string | null {
  const c = ctx?.corrections.find((x) => x.lessonId === ctx.lessonId && !honoured.has(x.id));
  if (!c) return null;
  honoured.add(c.id);
  return `Going by your correction — “${c.said}” — I've updated how I read “${c.skill.label}”: ${c.interpretation} So I won't re-teach the method; we'll build from there.`;
}

// ---------------------------------------------------------------- fresh exercise

/**
 * Open a fresh exercise aimed at the unresolved step: a new question with its
 * own ID and attempts, linked to the observation that named the step.
 */
export function demoFreshExercise(lessonId: string, ctx: TutorLearnerContext | null, lesson: LessonQuestions | null, sink: TurnSink): string | null {
  if (!sink.question) return null;
  const target = unresolvedTarget(ctx);
  if (!target) {
    return ["There's no unresolved step to aim a fresh example at yet — try the question on the card first, and I'll build on what you show.", FOOTER].join("\n\n");
  }
  const step = target.unresolvedStep!;
  const waiting = lesson?.questions.find((q) => q.question.target?.observationId === target.id && !q.attempts.some((a) => a.result.correct) && !q.evidence.some((e) => e.kind === "skip"));
  if (waiting) {
    return [`Your fresh example for “${step}” is already on the question card — give it a go, then Check my answer.`, FOOTER].join("\n\n");
  }
  const n = (lesson?.questions.filter((q) => q.question.target).length ?? 0) + 1;
  const source = target.refs.find((ref) => ref.kind === "attempt" || ref.kind === "evidence");
  const link = source ? { followUpTo: source } : { target: { observationId: target.id, step } };
  let opened = false;
  if (target.topic === "gps") {
    const ids = gpsFreshIds(lessonId, n);
    const twoRings = target.skill.id === "gps.two-rings";
    const touching = target.skill.id === "gps.touching-rings";
    const [d, e] = GPS_FRESH.rings;
    const rings = touching
      ? [d, { ...e, center: { x: d.center.x + d.r + e.r, y: d.center.y } }]
      : twoRings ? [d, e] : GPS_FRESH.rings;
    for (const ring of rings) {
      const center = { x: ring.center.x, y: ring.center.y + ids.dy };
      const made = sink.canvas?.({ kind: "object.create", objectId: ids.ring(ring.key), object: { kind: "ring", ...ringBox(center, ring.r), text: ring.name } });
      if (made?.ok) {
        const km = (ring.r * 100).toLocaleString("en-US").replace(",", "{,}");
        sink.canvas?.({
          kind: "object.create",
          objectId: ids.label(ring.key),
          object: { kind: "text", anchorId: ids.ring(ring.key), ...ring.label, width: 200, height: 40, text: `$r_${ring.name.slice(-1)} = ${km}\\,\\text{km}$` },
        });
      }
    }
    const out = sink.question({
      questionId: ids.question,
      prompt: touching
        ? "Fresh example — mark the one position where the two distance rings touch."
        : twoRings
        ? "Fresh example — mark both possible positions where the distance rings from satellites D and E cross."
        : `Fresh example — aimed at: ${step}. Three new satellites: the receiver is 15,000 km from D, 13,000 km from E and 10,000 km from F. ` +
        "Mark the one position on all three rings, then Check my answer.",
      criteria: { kind: "ring_intersection", ringIds: rings.map((r) => ids.ring(r.key)), tolerance: 12 },
      skill: { ...target.skill },
      hints: touching ? ["Look along the line between the two centres."] : twoRings ? [GPS_FRESH.hints[0]] : [...GPS_FRESH.hints],
      topic: "gps",
      ...link,
    });
    opened = out.ok;
  } else if (target.topic === "fractions") {
    const [a, b, c, d] = FRACTIONS_FIXTURE.fresh[(n - 1) % FRACTIONS_FIXTURE.fresh.length]!;
    const lcd = lcm(b, d);
    const denominator = target.skill.id === "fractions.common-denominator";
    const out = sink.question({
      questionId: fractionIds(lessonId).fresh(n),
      prompt: denominator
        ? `Fresh example — what is the lowest common denominator of ${a}/${b} and ${c}/${d}?`
        : `Fresh example — aimed at: ${step}. What is $\\frac{${a}}{${b}} + \\frac{${c}}{${d}}$? The common denominator is ${lcd}. Type it as a fraction, then Check my answer.`,
      criteria: { kind: "numeric", value: denominator ? lcd : a / b + c / d, tolerance: denominator ? 0 : 1e-4 },
      skill: { ...target.skill },
      hints: denominator ? [`List multiples of ${b} and ${d} until you find the first match.`] : [
        `Rewrite each fraction over ${lcd}: multiply the top and bottom of $\\frac{${a}}{${b}}$ by ${lcd / b}, and of $\\frac{${c}}{${d}}$ by ${lcd / d}.`,
        `$\\frac{${(a * lcd) / b}}{${lcd}} + \\frac{${(c * lcd) / d}}{${lcd}}$: add the numerators and keep ${lcd}.`,
      ],
      topic: "fractions",
      ...link,
    });
    opened = out.ok;
  } else {
    return [`In the demo I can only make fresh examples for the GPS and fractions lessons. The step still open is “${step}”.`, FOOTER].join("\n\n");
  }
  if (!opened) return null;
  const shown = demonstrated(ctx);
  const why = [target.interpretation, target.evidence.length ? `Evidence: ${target.evidence.slice(0, 3).join("; ")}.` : ""].filter(Boolean).join(" ");
  return [
    `Here's a fresh example aimed at the step you haven't settled yet: ${step}.`,
    shown.length ? `You've already shown ${shown.join(" and ")} on your own, so this one skips straight to the open step.` : "",
    target.corrected ? `It follows your correction: “${target.corrected.said}”.` : "",
    `Why I think this step is open: ${why} Open “Why does the tutor think this?” to see the exchange behind it.`,
    "It's on the question card — it has its own attempts, and your earlier answers stay as they were.",
    FOOTER,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function lcm(a: number, b: number): number {
  const gcd = (x: number, y: number): number => (y ? gcd(y, x % y) : x);
  return (a * b) / gcd(a, b);
}

/** A first turn on a topic already studied in another lesson: say what carries over. */
export function recall(ctx: TutorLearnerContext | null): string | null {
  const earlier = (ctx?.observations ?? []).filter((o) => !o.local);
  if (ctx?.priorAttempt && ctx.relatedLesson && !earlier.length) {
    return `From your earlier lesson “${ctx.relatedLesson.lessonTitle}”: ${ctx.priorAttempt.summary}.`;
  }
  if (!earlier.length) return null;
  const done = earlier.filter((o) => o.status === "independent").map((o) => `“${o.skill.label}”`);
  const open = earlier.filter((o) => o.unresolvedStep).map((o) => `“${o.unresolvedStep}”`);
  return [
    earlier.every((o) => o.lessonId === (ctx?.relatedLesson?.lessonId ?? earlier[0]!.lessonId))
      ? `From your earlier lesson “${ctx?.relatedLesson?.lessonTitle ?? earlier[0]!.lessonTitle}”:`
      : "From your earlier work:",
    done.length ? `you showed ${done.join(" and ")} on your own` : "",
    done.length && open.length ? "and" : "",
    open.length ? `${open.join(" and ")} was still open, so that's where we'll focus.` : ".",
  ]
    .filter(Boolean)
    .join(" ")
    .replace(" .", ".");
}
