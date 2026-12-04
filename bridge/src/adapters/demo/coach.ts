import type { CoachingReply, CoachingReview } from "@learnt/protocol";
import type { TurnSink } from "../types.ts";

const spellingObjective = /spell|proofread|copy.?edit|grammar|punctuation|word choice|vocab/i;
const typos: Record<string, string> = { teh: "the", recieve: "receive", seperate: "separate", definately: "definitely", becuase: "because" };

/** Deterministic examples for the local tutor. The host still decides which tool calls can commit. */
export function demoCoach(review: CoachingReview, sink: TurnSink): void {
  const { text } = review.draft;
  if (review.mode === "writing" && !spellingObjective.test(review.objective)) {
    for (const match of text.matchAll(/\b(teh|recieve|seperate|definately|becuase)\b/gi)) {
      const quote = match[0];
      const issue = `typo-${quote.toLowerCase()}`;
      if (review.undoneIssues.includes(issue)) continue;
      const lower = typos[quote.toLowerCase()]!;
      const replacement = /^[A-Z]/.test(quote) ? lower[0]!.toUpperCase() + lower.slice(1) : lower;
      sink.tool?.({ name: "coach_work", actionId: "demo-coach", args: {
        kind: "edit", issue, quote, start: match.index, replacement, message: `Corrected “${quote}” to “${replacement}”.`,
      } });
      return;
    }
  }

  const issue = review.mode === "code" ? "loop-boundary" : spellingObjective.test(review.objective) ? "spelling" : "unsupported-claim";
  if (review.dismissedIssues.includes(issue)) return;
  const pattern = review.mode === "code"
    ? /^.*\b(?:for|while)\s*\(.*<=\s*[\w.]+\.length\b.*$/m
    : issue === "spelling"
      ? /\b(teh|recieve|seperate|definately|becuase)\b/i
      : /[^.!?\n]*\b(?:everyone|always|never|obviously|proves|all (?:students|people|schools))\b[^.!?\n]*[.!?]?/i;
  const match = pattern.exec(text);
  if (!match?.[0].trim()) return;
  const quote = match[0].trim();
  const start = match.index + match[0].indexOf(quote);
  const explainedGuard = review.mode === "code" && review.replies.some(
    (reply) => reply.note.issue === issue && /\b(guard|break|return|sentinel|before accessing)\b/i.test(reply.text),
  );
  if (explainedGuard) return;

  const pause = review.allowPause && review.deferred?.issue === issue;
  const message = issue === "loop-boundary"
    ? pause
      ? "What prevents an out-of-range access when the index reaches the array’s length?"
      : "What happens when the index is exactly the array’s length?"
    : issue === "spelling"
      ? "Can you check the spelling of this word?"
      : pause
        ? "What evidence supports the claim in this revised sentence?"
        : "What evidence could you add to support this claim?";
  sink.tool?.({ name: "coach_work", actionId: "demo-coach", args: { kind: pause ? "pause" : "nudge", issue, message, quote, start } });
}

export function demoCoachReply(reply: CoachingReply, sink: TurnSink): string {
  sink.tool?.({
    name: "record_observation", actionId: "demo-coach-reply", args: {
      topic: "independent-work",
      skill: { id: reply.note.issue, label: reply.note.issue.replaceAll("-", " ") },
      interpretation: `The learner explained their intent: ${reply.text.slice(0, 1800)}`,
      status: "unknown", evidence: [{ kind: "message", id: reply.messageId }],
    },
  });
  return "Thanks for explaining your intent. Your draft is ready to continue.";
}
