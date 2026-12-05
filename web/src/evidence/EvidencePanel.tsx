import { Prose } from "../markdown/Prose.tsx";
/**
 * “Why does the tutor think this?” (S12): the observations behind the tutor's
 * teaching, each with its current interpretation, what it replaced, the
 * evidence it cites (follow an attempt to the canvas as graded, a message to
 * the chat) and the exchange it came from. The learner can correct one in
 * their own words; the original stays listed.
 */
import { useEffect, useRef, useState } from "react";
import type { Attempt, LessonObservations, Message, ObservationView, SkillStatus } from "@learnt/protocol";
import { MathText } from "../math/MathText.tsx";
import { focused, originText, revisionLines, STATUS_CHOICES, statusText } from "./whyText.ts";

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

export interface EvidencePanelProps {
  data: LessonObservations | null;
  /** Observation IDs to show; null shows all. */
  focus: string[] | null;
  error: string | null;
  onClose(): void;
  onShowAll(): void;
  onShowMessage(message: Message): void;
  onOpenAttempt(attempt: Attempt): void;
  onCorrect(observationId: string, said: string, status: SkillStatus): Promise<string | null>;
}

export function EvidencePanel({ data, focus, error, onClose, onShowAll, onShowMessage, onOpenAttempt, onCorrect }: EvidencePanelProps) {
  const views = focused(data, focus);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  return (
    <aside
      className="evidence-panel"
      role="dialog"
      aria-label="Why does the tutor think this?"
      data-testid="evidence-panel"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <header className="evidence-panel__head">
        <h2>Why does the tutor think this?</h2>
        <button ref={closeRef} type="button" className="btn btn--secondary btn--small" onClick={onClose}>
          Close
        </button>
      </header>
      <p className="meta evidence-panel__intro">
        What the tutor concluded from your work, and the exact answers, hints and messages behind it. Your answers are never changed — a correction only changes how
        they're read.
      </p>
      {error && (
        <div className="question-card__error" role="alert">
          {error}
        </div>
      )}
      {!data && !error && <div className="empty">Loading…</div>}
      {data && views.length === 0 && <div className="empty">The tutor hasn't drawn any conclusions yet. Try a question and it will note what you show.</div>}
      {focus && data && data.observations.length > views.length && (
        <p className="meta">
          Showing {views.length} of {data.observations.length}.{" "}
          <button type="button" className="link-btn" onClick={onShowAll}>
            Show everything the tutor noted
          </button>
        </p>
      )}
      <ol className="evidence-list">
        {data && views.map((v) => (
          <ObservationCard key={v.current.id} view={v} lessonId={data.lessonId} onShowMessage={onShowMessage} onOpenAttempt={onOpenAttempt} onCorrect={onCorrect} />
        ))}
      </ol>
    </aside>
  );
}

function ObservationCard({
  lessonId,
  view,
  onShowMessage,
  onOpenAttempt,
  onCorrect,
}: {
  lessonId: string;
  view: ObservationView;
  onShowMessage(m: Message): void;
  onOpenAttempt(a: Attempt): void;
  onCorrect(observationId: string, said: string, status: SkillStatus): Promise<string | null>;
}) {
  const o = view.current;
  const [correcting, setCorrecting] = useState(false);
  const [said, setSaid] = useState("");
  const [status, setStatus] = useState<SkillStatus>(o.status);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lines = revisionLines(view);
  const local = (sourceLessonId: string) => sourceLessonId === lessonId;
  return (
    <li className="evidence-card" data-testid="observation" data-observation-id={o.id}>
      <div className="evidence-card__head">
        <strong>{o.skill.label}</strong>
        <span className={`status-pill status-pill--${o.status}`}>{statusText(o.status)}</span>
      </div>
      <p className="meta">
        {originText(view)} · {o.topic}
      </p>
      <section className="evidence-card__reading" aria-label="The tutor's interpretation">
        <ol className="evidence-revisions">
          {lines.map((l) => (
            <li key={l.id} className={l.replaced ? "evidence-revisions__item--replaced" : undefined}>
              <span className="evidence-revisions__who">{l.who === "learner" ? "You" : "Tutor"}</span> {l.who === "tutor" ? <Prose text={l.text} /> : <MathText text={l.text} />}
              {l.replaced && <span className="meta"> · replaced, kept for the record</span>}
            </li>
          ))}
        </ol>
        {o.unresolvedStep && (
          <p className="evidence-card__step">
            Still to settle: <strong>{o.unresolvedStep}</strong>
          </p>
        )}
      </section>
      {view.evidence.length > 0 && (
        <section aria-label="Evidence">
          <h3>Evidence</h3>
          <ul className="evidence-items">
            {view.evidence.map((e) => (
              <li key={`${e.ref.kind}:${e.ref.id}`} data-testid="evidence-item">
                <Prose text={e.summary} />
                {e.attempt && local(e.lessonId) && (
                  <button type="button" className="link-btn" onClick={() => onOpenAttempt(e.attempt!)}>
                    Open attempt as checked
                  </button>
                )}
                {e.message && local(e.lessonId) && (
                  <button type="button" className="link-btn" onClick={() => onShowMessage(e.message!)}>
                    Show in chat
                  </button>
                )}
                {!local(e.lessonId) && (
                  <a className="link-btn" href={`#/lessons/${encodeURIComponent(e.lessonId)}`}>
                    Open that lesson
                  </a>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {view.exchanges.length > 0 && (
        <section aria-label="The exchange behind it" data-testid="supporting-exchange">
          <h3>The exchange behind it</h3>
          {view.exchanges.map((x) => (
            <div key={x.turnId} className="evidence-exchange">
              {[x.learner, x.tutor].map(
                (m) =>
                  m && (
                    <div key={m.id} className={`evidence-exchange__msg evidence-exchange__msg--${m.author}`}>
                      <div className="evidence-exchange__who">
                        {m.author === "learner" ? "You" : "Tutor"} · {clock(m.createdAt)}
                        {local(m.lessonId) && (
                          <button type="button" className="link-btn" onClick={() => onShowMessage(m)}>
                            Show in chat
                          </button>
                        )}
                      </div>
                      <div className="evidence-exchange__text">
                        {m.author === "tutor" ? <Prose text={m.text} /> : <MathText text={m.text} />}
                      </div>
                    </div>
                  ),
              )}
            </div>
          ))}
        </section>
      )}
      {view.exercises.length > 0 && (
        <p className="meta" data-testid="observation-exercises">
          Fresh example{view.exercises.length === 1 ? "" : "s"} aimed at this step: {view.exercises.length} — on the question card.
        </p>
      )}
      {correcting ? (
        <form
          className="evidence-correct"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!said.trim()) return;
            setSaving(true);
            const err = await onCorrect(o.id, said.trim(), status);
            setSaving(false);
            setProblem(err);
            if (!err) {
              setCorrecting(false);
              setSaid("");
            }
          }}
        >
          <label htmlFor={`correct-${o.id}`}>In your own words, what did the tutor get wrong?</label>
          <textarea
            id={`correct-${o.id}`}
            rows={2}
            value={said}
            placeholder="e.g. I understood that — I just misread the radius."
            onChange={(e) => setSaid(e.target.value)}
            data-testid="correction-text"
          />
          <label htmlFor={`status-${o.id}`}>How should it count?</label>
          <select id={`status-${o.id}`} value={status} onChange={(e) => setStatus(e.target.value as SkillStatus)}>
            {STATUS_CHOICES.map((s) => (
              <option key={s} value={s}>
                {statusText(s)}
              </option>
            ))}
          </select>
          {problem && (
            <span className="question-card__error" role="alert">
              {problem}
            </span>
          )}
          <div className="evidence-correct__actions">
            <button type="submit" className="btn btn--primary btn--small" disabled={saving || !said.trim()}>
              {saving ? "Saving…" : "Save correction"}
            </button>
            <button type="button" className="link-btn" onClick={() => setCorrecting(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="btn btn--secondary btn--small" onClick={() => setCorrecting(true)} data-testid="correct-observation">
          Not right? Correct it
        </button>
      )}
    </li>
  );
}
