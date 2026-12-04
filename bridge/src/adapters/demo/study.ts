import type { StudyActivity, StudyProposal, StudyTurn } from "@learnt/protocol";
import { AdapterError, type TurnSink } from "../types.ts";

const backend: StudyProposal = {
  summary: "Stripe and GitHub document paging, safe retries, and request limits. These exercises apply those practices to a backend interview. The exercise topics are tutor suggestions, and the interview format is unconfirmed.",
  sources: [
    { kind: "official", title: "Stripe API · Idempotent requests", url: "https://docs.stripe.com/api/idempotent_requests" },
    { kind: "official", title: "Stripe API · Pagination", url: "https://docs.stripe.com/api/pagination" },
    { kind: "official", title: "GitHub REST API · Rate limits", url: "https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api" },
  ],
  activities: [
    { id: "retries", skillId: "backend.idempotency", title: "Safe retries and idempotency",
      description: "Trace a failed response and design a retry that creates a charge only once.", minutes: 30, sourceIndexes: [0] },
    { id: "paging", skillId: "backend.pagination", title: "Cursor pagination",
      description: "Walk through page boundaries and test for missing or duplicate records.", minutes: 25, sourceIndexes: [1] },
    { id: "limits", skillId: "backend.rate-limits", title: "Rate-limit budgeting",
      description: "Calculate a request budget and decide when a client should back off.", minutes: 35, sourceIndexes: [2] },
    { id: "integration", skillId: "backend.integration", title: "API integration drill",
      description: "Combine pagination and safe retries in a short integration exercise.", minutes: 45, sourceIndexes: [0, 1, 2] },
  ],
};

const transferable: StudyProposal = {
  summary: "The demo uses general interview preparation material for this goal. Confirm the role's specific skills and interview format with the employer before relying on these practice topics.",
  sources: [
    { kind: "reference", title: "MIT Career Advising · Using the STAR method", url: "https://capd.mit.edu/resources/the-star-method-for-behavioral-interviews/" },
  ],
  activities: [
    { id: "evidence", skillId: "interview.evidence", title: "Explain your impact",
      description: "Recall a relevant project and quantify the difference your work made.", minutes: 25, sourceIndexes: [0] },
    { id: "examples", skillId: "interview.examples", title: "Build a bank of examples",
      description: "Outline examples of collaboration, a setback, and a decision you led.", minutes: 35, sourceIndexes: [0] },
  ],
};

type Exercise = { prompt: string; value: number; hint: string };

const exercises: Record<string, Exercise> = {
  retries: { prompt: "You submit one charge request. The response is lost after the charge succeeds, so you retry twice with the original idempotency key and parameters. How many charges should exist?", value: 1,
    hint: "A retry with the same key reuses the result of the first request." },
  paging: { prompt: "An API has 53 records and returns up to 20 records per page. You always continue from the last record on the previous page. How many page requests retrieve all 53 records?", value: 3,
    hint: "Two full pages contain 40 records. Check what remains." },
  limits: { prompt: "Your API budget is 120 requests per minute. Three workers share it equally. What is the maximum number of requests per minute each worker can send?", value: 40,
    hint: "Divide the budget equally among the workers." },
  integration: { prompt: "A list contains 80 records, 20 per page. Each page request takes one API call, and each record needs one separate update call. How many calls does a complete pass use?", value: 84,
    hint: "Add the calls to retrieve all pages to the calls that update individual records." },
  evidence: { prompt: "You used to process 30 applications per week and now process 48. What percentage increase would you report in your interview example? Enter the number without the percent sign.", value: 60,
    hint: "Express the change as a percentage of the original weekly total." },
  examples: { prompt: "You prepared two examples each for collaboration, problem solving, and initiative. One collaboration example also counts as an initiative example. How many distinct examples did you prepare?", value: 5,
    hint: "Add the category totals, then remove the duplicate." },
};

const practiceExercises: Record<string, Exercise> = {
  retries: { prompt: "Two customers place one order each. The client retries each charge twice, reusing that order's idempotency key and parameters. How many charges should exist?", value: 2,
    hint: "Each order has its own key. Count the distinct keys." },
  paging: { prompt: "A list API returns up to 15 records per page. It contains 61 records. How many page requests retrieve the whole list?", value: 5,
    hint: "Four full pages contain 60 records." },
  limits: { prompt: "The API allows 90 requests per minute. Three workers each make 24 requests in the current minute. How many requests remain in the shared budget?", value: 18,
    hint: "Subtract all three workers' requests from 90." },
  integration: { prompt: "You retrieve 42 records at 10 per page. Each page costs one call. You update nine records individually, with one call per update. What is the total number of calls?", value: 14,
    hint: "The final partial page also costs a call." },
  evidence: { prompt: "A workflow took 40 minutes before your change and 30 minutes after it. What percentage reduction would you report? Enter the number without the percent sign.", value: 25,
    hint: "Divide the time saved by the original time." },
  examples: { prompt: "You prepare three project examples and four collaboration examples. Two can be used for both categories. How many distinct examples do you have?", value: 5,
    hint: "Add both totals and subtract the shared examples once." },
};

function reviewExercise(id: string, step: number, exercise: number): Exercise | undefined {
  // Pair the review number and the retry number so each demo exercise uses a fresh scenario.
  const round = step + exercise;
  const n = 7 + round * (round + 1) / 2 + exercise;
  switch (id) {
    case "retries": return { prompt: `A batch contains ${n + 1} distinct orders. One order is cancelled before sending; the others are retried after a timeout using the original per-order key. How many charges are created?`,
      value: n, hint: "Count only the orders that were sent. Retries reuse the result for that key." };
    case "paging": return { prompt: `You receive ${n * 6 + 1} records, limited to six per page. A checkpoint survives after two full pages. How many further requests finish the scan?`,
      value: n - 1, hint: "Round up the full scan's page count, then subtract the completed requests." };
    case "limits": return { prompt: `A client has a budget of ${n * 10} requests this minute. A background job reserves 10; three workers evenly split the rest. What is the maximum integer budget for each worker?`,
      value: Math.floor((n * 10 - 10) / 3), hint: "Subtract the reservation before splitting. Each worker can send only a whole number of requests." };
    case "integration": return { prompt: `A job retrieves ${n * 5 + 1} records, five per page. It updates the first three records on each full page and skips the final partial page's records. How many list and update requests does it send?`,
      value: 4 * n + 1, hint: "Count every page request and all the updates on full pages." };
    case "evidence": return { prompt: `A project changes a process from 40 to ${40 + n * 2} completed tasks per week. What is the percentage increase? Enter the number without a percent sign.`,
      value: 5 * n, hint: "Divide the increase by 40, then multiply by 100." };
    case "examples": return { prompt: `You prepare ${n} leadership examples and ${n + 2} delivery examples. Three stories appear on both lists. How many stories must you prepare?`,
      value: 2 * n - 1, hint: "Each shared story counts once." };
    default: return undefined;
  }
}

export function demoStudy(lessonId: string, study: StudyTurn, sink: TurnSink): string {
  if (study.kind === "research") {
    const target = study.target.title + " " + study.target.description;
    const proposal = /\b(stripe|back[- ]?end|api|software|coding)\b/i.test(target) ? backend : transferable;
    const result = sink.tool?.({ name: "propose_study_plan", actionId: "study-proposal", args: { ...proposal } });
    if (!result?.ok) throw new AdapterError(result?.code ?? "tool_unavailable", result?.message ?? "The study tool is unavailable.", true, "retry");
    return "Your study plan is ready. Review the linked sources and scheduled sessions, then choose a diagnostic or start practicing.";
  }

  const diagnostic = study.kind === "diagnostic";
  const activities: StudyActivity[] = diagnostic ? study.activities.slice(0, 2) : [study.activity];
  const questions = diagnostic ? exercises : practiceExercises;
  let first: Exercise | undefined;
  for (const activity of activities) {
    const exercise = study.kind === "review" ? reviewExercise(activity.id, study.step, study.exercise) : Object.hasOwn(questions, activity.id) ? questions[activity.id] : undefined;
    // A learner may open a plan made with another adapter after switching to Demo.
    if (!exercise) {
      throw new AdapterError("exercise_unavailable", "This activity needs the tutor that researched the plan.", true, "choose_model");
    }
    first ??= exercise;
    const result = sink.tool?.({
      name: "ask_question", actionId: `study-question-${activity.id}`,
      args: {
        questionId: study.kind === "review" ? `${lessonId}-review-${study.exercise}` : `${lessonId}-${activity.id}`,
        prompt: exercise.prompt,
        criteria: { kind: "numeric", value: exercise.value, tolerance: 0 },
        skill: { id: activity.skillId, label: activity.title },
        hints: [exercise.hint],
        solution: `The answer is ${exercise.value}. ${exercise.hint}`,
      },
    });
    if (!result?.ok) throw new AdapterError(result?.code ?? "tool_unavailable", result?.message ?? "The question tool is unavailable.", true, "retry");
  }
  return diagnostic
    ? `Let's start with a short baseline. Try the first question on your own; your attempts and any help you use will be saved.\n\n${first!.prompt}`
    : first!.prompt;
}
