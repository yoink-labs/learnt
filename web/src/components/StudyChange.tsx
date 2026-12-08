import { useRef, useState } from "react";
import { errorText, Intents, type StudyChangeDecision, type StudyChangeProposal } from "@learnt/protocol";
import { api } from "../api.ts";

export function StudyChange({ lessonId, proposal }: { lessonId: string; proposal: StudyChangeProposal }) {
  const intents = useRef(new Intents()).current;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const activity = proposal.schedule.find(({ activityId }) => activityId === proposal.activityId);
  if (!activity) return null;

  const decide = async (decision: StudyChangeDecision["decision"]) => {
    setBusy(true);
    setError("");
    try {
      await intents.once(decision, (commandId) => api.command(lessonId, {
        kind: "study.change_decide", commandId, proposalId: proposal.id, decision,
      }));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  const planLink = `#/study/${encodeURIComponent(proposal.goalId)}`;
  if (proposal.status === "dismissed") return null;
  if (proposal.status === "applied" || proposal.status === "stale") {
    return <p className="exploration-card" role="status">
      {proposal.status === "applied" ? "Plan change applied. " : "The schedule preview is out of date. "}
      <a className="link-btn" href={planLink}>{proposal.status === "applied" ? "Open study plan" : "Review current plan"}</a>
    </p>;
  }

  return <section className="exploration-card" aria-label="Proposed plan change">
    <strong>Proposed plan change</strong>
    <div>Goal · {proposal.goalTitle}</div>
    <div>{activity.title} · {proposal.fromMinutes} min → {proposal.toMinutes} min</div>
    <ul className="exploration-card__list" aria-label="Schedule impact">
      {[activity, ...proposal.schedule.filter((entry) => entry !== activity)].map(({ activityId, title, from, to }) => (
        <li key={activityId}>
          {activityId === activity.activityId ? "Schedule" : title} · {from === to
            ? to ? `Stays on ${to}` : "Remains unscheduled"
            : `${from ?? "Unscheduled"} → ${to ?? "Unscheduled"}`}
        </li>
      ))}
    </ul>
    {error && <p role="alert">{error}</p>}
    <div className="exploration-card__actions">
      <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => void decide("accept")}>Apply change</button>
      <button type="button" className="link-btn" disabled={busy} onClick={() => void decide("dismiss")}>Dismiss</button>
    </div>
  </section>;
}
