import { Prose } from "../markdown/Prose.tsx";
/**
 * The question bank (S13): saved cards with Revisit and Practice, as in
 * spec/learnt-spec/mockups/question-bank.html.
 *
 *  - The list finds a card by topic, lesson or goal words and topic chips.
 *  - Revisit (or selecting a card) opens it: the diagram frozen when asked, the preserved first answer, the correction and
 *    the practice history, with a link back to the exchange.
 *  - Practice asks the tutor for a fresh question for the card and opens the
 *    lesson, where it appears on the question card with its own attempts.
 */
import { useEffect, useMemo, useState } from "react";
import {
  bankTopics,
  cardBadge,
  cardFoot,
  cardKind,
  filterBank,
  firstAnswerHelp,
  firstAnswerText,
  SKILL_STATUS_TEXT,
  type BankEntry,
  type CardRevisit,
  type PracticeCardResult,
  type QuestionBank as Bank,
} from "@learnt/protocol";
import { api, assetUrl, HttpError, newCommandId } from "../api.ts";
import { MathText } from "../math/MathText.tsx";
import { navigate } from "../router.ts";
import { AppSidebar } from "../components/AppSidebar.tsx";
import { FrozenDiagram } from "./FrozenDiagram.tsx";
import "./bank.css";

const when = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return `${today ? "Today" : d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
};

const topicName = (topic: string | null) => (topic ? topic.replace(/(^|[-_])(\w)/g, (_, s: string, c: string) => (s ? " " : "") + c.toUpperCase()).replace(/^Gps\b/, "GPS") : "General");

export interface BankListProps {
  cards: BankEntry[];
  query: string;
  topic: string | null;
  selected: string | null;
  practicing: string | null;
  onQuery(q: string): void;
  onTopic(t: string | null): void;
  onRevisit(card: BankEntry): void;
  onPractice(card: BankEntry): void;
}

export function BankList({ cards, query, topic, selected, practicing, onQuery, onTopic, onRevisit, onPractice }: BankListProps) {
  const shown = filterBank(cards, query, topic);
  return (
    <div className="bank-list-pane">
      <div className="bank-controls">
        <label className="bank-search">
          <span className="sr-only">Filter cards</span>
          <input value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Filter by topic, lesson or goal…" data-testid="bank-search" />
        </label>
        <div className="bank-filters" role="group" aria-label="Topics">
          <button type="button" className={`filter-chip${topic === null ? " filter-chip--active" : ""}`} aria-pressed={topic === null} onClick={() => onTopic(null)}>
            All ({cards.length})
          </button>
          {bankTopics(cards).map((t) => (
            <button key={t} type="button" className={`filter-chip${topic === t ? " filter-chip--active" : ""}`} aria-pressed={topic === t} onClick={() => onTopic(t)}>
              {topicName(t)}
            </button>
          ))}
        </div>
      </div>
      <ul className="card-list" aria-label="Saved cards">
        {shown.map((c) => {
          const badge = cardBadge(c);
          return (
            <li key={c.card.id} className={`q-card${selected === c.card.id ? " q-card--selected" : ""}`} data-testid="bank-card">
              <div className="q-card__top">
                <span>
                  {topicName(c.question.topic)} · {cardKind(c.question)}
                </span>
                <span className={`status-chip status-chip--${badge.tone}`}>{badge.text}</span>
              </div>
              <p className="q-card__prompt">
                <Prose compact text={c.question.prompt} />
              </p>
              <div className="q-card__foot">
                <span className="meta">{cardFoot(c)}</span>
                <span className="q-card__actions">
                  <button type="button" className="btn btn--secondary btn--small" onClick={() => onRevisit(c)} data-testid="revisit">
                    Revisit
                  </button>
                  <button
                    type="button"
                    className={`btn btn--small ${selected === c.card.id ? "btn--primary" : "btn--secondary"}`}
                    disabled={practicing !== null}
                    onClick={() => onPractice(c)}
                    data-testid="practice"
                  >
                    {practicing === c.card.id ? "Starting…" : "Practice"}
                  </button>
                </span>
              </div>
            </li>
          );
        })}
        {cards.length > 0 && shown.length === 0 && <li className="meta bank-empty">No saved card matches “{query}”.</li>}
        {cards.length === 0 && (
          <li className="meta bank-empty">
            No saved cards yet. Save a question from its card in the classroom, or the tutor will keep exchanges worth revisiting here.
          </li>
        )}
      </ul>
    </div>
  );
}

export function CardDetail({ data, practicing, onPractice, error }: { data: CardRevisit; practicing: boolean; onPractice(): void; error: string | null }) {
  const { card, question, firstAttempt, correction, practice } = data;
  const linked = data.exchange.messageId ? `#/lessons/${encodeURIComponent(card.lessonId)}?message=${encodeURIComponent(data.exchange.messageId)}` : `#/lessons/${encodeURIComponent(card.lessonId)}`;
  const practiceAttempts = practice.flatMap((p) => p.attempts.map((a) => ({ p, a })));
  const count = data.objects.length;
  const photos = firstAttempt && "attachments" in firstAttempt.result ? firstAttempt.result.attachments : undefined;
  return (
    <article className="detail-sheet" aria-label="Saved card" data-testid="card-detail">
      <header className="detail-header">
        <div>
          <div className="detail-kicker">
            <span>{topicName(question.topic)}</span>·<span>{card.savedBy === "tutor" ? "Saved automatically by Tutor" : "Saved by you"}</span>·
            <a href={linked} data-testid="exchange-link">
              Linked to the exchange in “{data.lessonTitle}”
            </a>
          </div>
          <h1 className="detail-title">
            <Prose compact copy text={question.prompt} />
          </h1>
          {card.reason && <div className="meta detail-reason"><Prose text={card.reason} /></div>}
        </div>
        <div className="detail-actions">
          <a className="btn btn--secondary btn--small" href={linked}>
            Open lesson
          </a>
          <button type="button" className="btn btn--primary btn--small" disabled={practicing} onClick={onPractice} data-testid="detail-practice">
            {practicing ? "Starting…" : "Practice"}
          </button>
        </div>
      </header>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <section>
        <h2 className="detail-section-label">
          Original diagram (frozen as asked, version {data.canvasSequence})
        </h2>
        <div className="snapshot-box">
          <div className="snapshot-bar">
            <span>{firstAttempt?.selected.length ? "Your marks as submitted with the first answer" : "The diagram as the question was asked"}</span>
            <code>
              {count} object{count === 1 ? "" : "s"} @ v{data.canvasSequence}
            </code>
          </div>
          <div className="snapshot-canvas">
            <FrozenDiagram objects={data.objects} attempt={firstAttempt} label={`The diagram as it was at version ${data.canvasSequence}`} />
          </div>
        </div>
      </section>

      <section>
        <h2 className="detail-section-label">First answer (preserved)</h2>
        <div className="first-answer-box" data-testid="first-answer">
          <div className="answer-meta">
            <span>
              <strong>You</strong> · Initial submission{firstAttempt ? ` (${firstAnswerHelp(firstAttempt)})` : ""}
            </span>
            {firstAttempt && <span>{when(firstAttempt.submittedAt)}</span>}
          </div>
          {photos ? <ul className="answer-text">
            {photos.map(({ name, hash, page }, index) => <li key={index}>
              <a href={assetUrl(hash)} target="_blank" rel="noreferrer">{name}{page ? ` · page ${page}` : ""} ↗</a>
            </li>)}
          </ul> : firstAttempt && (question.kind === "code" || question.kind === "open_text") ? (
            <pre className="answer-text question-answer__submitted">{firstAttempt.answer}</pre>
          ) : <p className="answer-text">
            {firstAttempt ? <>“<MathText text={firstAnswerText(firstAttempt)} />”</> : firstAnswerText(null)}
          </p>}
          {firstAttempt && (
            <div className={`answer-result answer-result--${firstAttempt.result.status}`}>
              <Prose text={firstAttempt.result.feedback} />
            </div>
          )}
          {data.attempts > 1 && <p className="meta">{data.attempts - 1} later revision{data.attempts > 2 ? "s" : ""} in the lesson · now {SKILL_STATUS_TEXT[data.status.status].toLowerCase()}</p>}
        </div>
      </section>

      {correction && (
        <section>
          <h2 className="detail-section-label">Correction</h2>
          <div className="correction-box" data-testid="correction">
            <div className="answer-meta">
              <span className="badge badge--tutor">Tutor</span>
              <span>Targets {question.skill.label}</span>
            </div>
            <div className="correction-body">
              <Prose text={correction.text} />
            </div>
          </div>
        </section>
      )}

      <section>
        <h2 className="detail-section-label">
          Practice history ({practiceAttempts.length} linked attempt{practiceAttempts.length === 1 ? "" : "s"})
        </h2>
        {practice.length === 0 && <p className="meta">No practice yet. Practice gives you a fresh question testing the same idea; this card stays as it is.</p>}
        <ul className="practice-list" data-testid="practice-history">
          {practice.map((p) => (
            <li key={p.question.id} className="attempt-history">
              <div>
                <strong>
                  <Prose compact text={p.question.prompt} />
                </strong>
                <div className="meta">
                  {p.attempts.length
                    ? `${p.attempts.length} attempt${p.attempts.length === 1 ? "" : "s"} · ${firstAnswerHelp(p.attempts[0]!)} · first answer above unchanged`
                    : "Not answered yet"}
                </div>
              </div>
              <span className={`status-chip status-chip--${p.status.status === "independent" ? "good" : p.status.status === "unknown" ? "neutral" : "help"}`}>
                {p.status.status === "independent" ? "Passed independently" : SKILL_STATUS_TEXT[p.status.status]}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </article>
  );
}

const errorText = (err: unknown) => (err instanceof HttpError ? err.message : "Something went wrong.");

export function QuestionBank({ cardId, demo }: { cardId?: string; demo: boolean }) {
  const [bank, setBank] = useState<Bank | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [topic, setTopic] = useState<string | null>(null);
  const [revisit, setRevisit] = useState<CardRevisit | null>(null);
  const [practicing, setPracticing] = useState<string | null>(null);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  /** One command ID per card until Practice succeeds, so a retried click starts one turn. */
  const [practiceIds] = useState(() => new Map<string, string>());

  useEffect(() => {
    document.title = "Question bank · learnt";
    const load = () => api.bank().then((b) => (setBank(b), setError(null)), (err: unknown) => setError(errorText(err)));
    void load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, []);

  const selected = useMemo(() => bank?.cards.find((c) => c.card.id === cardId) ?? bank?.cards[0] ?? null, [bank, cardId]);
  const selectedPracticeAttempts = selected?.practice.reduce((n, p) => n + p.attempts.length, 0) ?? 0;

  useEffect(() => {
    setPracticeError(null);
  }, [selected?.card.id]);

  useEffect(() => {
    if (!selected) return setRevisit(null);
    let live = true;
    api.revisitCard(selected.card.lessonId, selected.card.id).then(
      (r) => live && setRevisit(r),
      (err: unknown) => live && setError(errorText(err)),
    );
    return () => {
      live = false;
    };
  }, [selected?.card.id, selected?.practice.length, selectedPracticeAttempts, selected?.attempts, selected?.correction?.text, selected?.exchange.messageId]);

  const practice = async (c: BankEntry) => {
    if (practicing) return;
    setPracticing(c.card.id);
    setPracticeError(null);
    const commandId = practiceIds.get(c.card.id) ?? newCommandId();
    practiceIds.set(c.card.id, commandId);
    try {
      await api.command<PracticeCardResult>(c.card.lessonId, { commandId, kind: "card.practice", cardId: c.card.id });
      practiceIds.delete(c.card.id);
      navigate(`/lessons/${encodeURIComponent(c.card.lessonId)}`);
    } catch (err) {
      setPracticeError(errorText(err));
    } finally {
      setPracticing(null);
    }
  };

  return (
    <div className="app-shell">
      <AppSidebar active="bank" demo={demo} bankCount={bank?.cards.length} />
      <main className="bank">
        <header className="topbar">
          <nav className="crumbs" aria-label="Breadcrumb">
            <a className="crumb" href="#/">
              Library
            </a>
            <span className="crumb-sep">/</span>
            <span className="crumb crumb--current">Question bank</span>
          </nav>
        </header>
        {error && (
          <p className="form-error bank-error" role="alert">
            {error}
          </p>
        )}
        <div className="bank-layout">
          <BankList
            cards={bank?.cards ?? []}
            query={query}
            topic={topic}
            selected={selected?.card.id ?? null}
            practicing={practicing}
            onQuery={setQuery}
            onTopic={setTopic}
            onRevisit={(c) => navigate(`/bank/${encodeURIComponent(c.card.id)}`)}
            onPractice={(c) => void practice(c)}
          />
          <div className="bank-detail-pane">
            {revisit && revisit.card.id === selected?.card.id ? (
              <CardDetail data={revisit} practicing={practicing === revisit.card.id} onPractice={() => void practice(selected)} error={practiceError} />
            ) : (
              <p className="meta bank-empty">{bank === null ? "Loading the question bank…" : selected ? "Opening the card…" : "Choose a card to revisit it."}</p>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
