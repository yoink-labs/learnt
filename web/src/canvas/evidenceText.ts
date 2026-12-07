/**
 * The learner's history on one question in plain language (S11): the first
 * answer, each revision, the help seen before each, hints, reveals, skips,
 * questions asked, working shared and corrections — in the order they happened.
 * The first answer is always listed as it was submitted, also after a
 * correction or a revision.
 */
import { SKILL_STATUS_TEXT, STATUS_TEXT, type Attempt, type Evidence, type QuestionState, type SkillStatus } from "@learnt/protocol";

export interface HistoryLine {
  /** Attempt or evidence ID. */
  id: string;
  kind: "attempt" | Evidence["kind"];
  /** Short heading: "First answer", "Hint 1", "Skipped", … */
  title: string;
  /** One plain sentence. May contain math source. */
  detail: string;
  /** For attempts. */
  attempt?: Attempt;
  /** Recorded by the tutor from something said in chat. */
  fromChat: boolean;
  /** Superseded by a later correction of the same attempt. */
  superseded?: boolean;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What help was seen before an attempt, in words ("after hint 1 and hint 2", "on your own"). */
export function helpText(a: Attempt): string {
  const parts = a.assistance.flatMap((x) => (x.kind === "hint" ? [`hint ${x.level}`] : x.kind === "reveal" ? ["seeing the answer"] : x.kind === "coaching" ? ["Watch along coaching"] : []));
  if (!parts.length) return a.number === 1 ? "on your own" : "no hints";
  return `after ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}`;
}

export function historyLines(state: Pick<QuestionState, "attempts" | "evidence">): HistoryLine[] {
  const superseded = new Set(state.evidence.flatMap((e) => (e.kind === "correction" && e.supersedes ? [e.supersedes] : [])));
  const attemptNo = new Map(state.attempts.map((a) => [a.id, a.number]));
  const items: Array<{ seq: number; line: HistoryLine }> = [
    ...state.attempts.map((a) => ({
      seq: a.sequence,
      line: {
        id: a.id,
        kind: "attempt" as const,
        title: a.offline ? `Downloaded answer (attempt ${a.number})` : a.revisionOf ? `Revised answer (attempt ${a.number})` : "First answer",
        detail: `${STATUS_TEXT[a.result.status]} · ${"attachments" in a.result ? plural(a.result.attachments.length, "photo") :
          "labels" in a.result ? a.result.labels.join(", ") : a.answer !== null ? `“${a.answer}”` : plural(a.selected.length, "mark")} · ${helpText(a)}`,
        attempt: a,
        fromChat: false,
      },
    })),
    ...state.evidence.map((e) => ({ seq: e.sequence, line: evidenceLine(e, attemptNo, superseded.has(e.id)) })),
  ];
  return items.sort((x, y) => x.seq - y.seq).map((x) => x.line);
}

function evidenceLine(e: Evidence, attemptNo: Map<string, number>, superseded: boolean): HistoryLine {
  const base = { id: e.id, kind: e.kind, fromChat: e.author === "tutor" };
  switch (e.kind) {
    case "hint":
      return { ...base, title: `Hint ${e.level}`, detail: e.text };
    case "reveal":
      return { ...base, title: "Answer shown", detail: e.text };
    case "skip":
      return { ...base, title: "Skipped", detail: "Not counted either way — this stays untested until you try it." };
    case "clarification":
      return { ...base, title: "You asked", detail: e.text };
    case "thought":
      return { ...base, title: "Your working", detail: e.text };
    case "correction": {
      const n = attemptNo.get(e.attemptId);
      return {
        ...base,
        title: "Correction",
        detail: `“${e.text}” — ${n === 1 ? "your first answer" : `attempt ${n ?? "?"}`} now counts as ${statusWord(e.interpretation)}. The answer itself is kept.`,
        superseded,
      };
    }
  }
}

const statusWord = (s: SkillStatus) => SKILL_STATUS_TEXT[s].toLowerCase();

/** The card's one-line summary of a question's status. */
export function statusLine(state: Pick<QuestionState, "status" | "evidence" | "question">): string {
  const skipped = state.evidence.some((e) => e.questionVersion === state.question.version && e.kind === "skip");
  if (state.status.status === "unknown" && skipped) return "Skipped · not tested yet";
  return SKILL_STATUS_TEXT[state.status.status];
}
