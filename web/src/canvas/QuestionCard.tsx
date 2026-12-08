import { Prose } from "../markdown/Prose.tsx";
/**
 * The question card: the lesson's questions as steps, the current prompt, Mark
 * candidates and Check my answer (S10), plus the learner's actions and history
 * on the question (S11): Hint (progressive, recorded before it is shown), Show
 * answer, Skip, Ask about the question and Share my thinking, with the first
 * answer, revisions and help used listed in plain language.
 */
import { REVEAL_ORDER_LABEL } from "@learnt/protocol";
import { useEffect, useState } from "react";
import { currentQuestion, QUESTION_KIND_LABEL, questionOptions, STATUS_TEXT, type AnswerStore, type AnswerView, type Attempt, type EvidenceInput, type Question } from "@learnt/protocol";
import { MathText } from "../math/MathText.tsx";
import { EquationEditor } from "../math/EquationEditor.tsx";
import { historyLines, statusLine } from "./evidenceText.ts";

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function NumericEquation({ answer, disabled, onChange }: { answer: string; disabled: boolean; onChange: (value: string) => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <button type="button" className="btn btn--secondary btn--small" aria-haspopup="dialog" disabled={disabled} onClick={() => setEditing(true)}>
        Equation editor
      </button>
      {editing && (
        <EquationEditor latex={answer} display={false} numericAnswer maxLength={200}
          onSave={(source) => {
            onChange(source);
            setEditing(false);
          }}
          onClose={() => setEditing(false)} />
      )}
    </>
  );
}

export interface QuestionCardProps {
  view: AnswerView;
  answers: Pick<AnswerStore, "select" | "record" | "editDraft" | "open" | "clearError">
    & Partial<Pick<AnswerStore, "submitTyped" | "submitChoices" | "editAnswerDraft">>;
  markCount: number;
  marking: boolean;
  viewing: Attempt | null;
  submittedQuestion?: Question;
  onMarkTool(): void;
  onCheck(): void;
  onPause?(question: NonNullable<ReturnType<typeof currentQuestion>>): void;
  draftScope?: string;
  hidden?: boolean;
  readOnly?: boolean;
  finished?: boolean;
  indexedVersion?: number;
  /** Open “Why does the tutor think this?” on an observation (S12). */
  onWhy?(observationId: string): void;
  /** Saved cards by question ID (S13): a saved question shows Open in bank instead of Save. */
  savedCards?: ReadonlyMap<string, string>;
  /** Save the question to the question bank (S13). */
  onSave?(questionId: string): void;
  /** The question being saved, while its request is in flight. */
  saving?: string | null;
}

export function QuestionCard({ view, answers, markCount, marking, viewing, submittedQuestion, onMarkTool, onCheck, onWhy, savedCards, onSave, saving, onPause, draftScope, hidden, readOnly, finished, indexedVersion }: QuestionCardProps) {
  const [confirmReveal, setConfirmReveal] = useState<string | null>(null);
  /** Typed answers being written, per question (S12). */
  const [typed, setTyped] = useState<Record<string, string>>(() => {
    if (!draftScope) return {};
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(draftScope) ?? "{}");
      return saved && typeof saved === "object" && !Array.isArray(saved)
        ? Object.fromEntries(Object.entries(saved).filter(([, draft]) => typeof draft === "string"))
        : {};
    } catch { return {}; }
  });
  useEffect(() => {
    if (!draftScope) return;
    try { sessionStorage.setItem(draftScope, JSON.stringify(typed)); } catch { /* The draft remains in this card. */ }
  }, [draftScope, typed]);
  const state = viewing ? view.questions.find((q) => q.question.id === viewing.questionId) : currentQuestion(view);
  if (!state) return null;
  if (viewing && !submittedQuestion) return null;
  const question = submittedQuestion ?? state.question;
  const { attempts } = state;
  const evidence = state.evidence.filter((e) => e.questionVersion === question.version);
  const last = viewing ?? attempts.filter((a) => a.questionVersion === question.version).at(-1);
  const hintsSeen = evidence.filter((e) => e.kind === "hint");
  const latestHint = hintsSeen.at(-1);
  const revealed = [...evidence].reverse().find((e) => e.kind === "reveal");
  const skipped = evidence.some((e) => e.kind === "skip");
  const lines = historyLines(state);
  const draft = state.draft?.text ?? "";
  const busy = !!view.recording || !!view.submitting || !!viewing;
  const record = (input: EvidenceInput) => void answers.record(question.id, input);
  const steps = view.questions.length > 1 && !viewing;
  const stepIndex = view.questions.findIndex((q) => q.question.id === question.id);
  const numeric = question.kind === "numeric";
  const diagram = question.kind === "diagram_selection";
  const written = question.kind === "open_text" || question.kind === "code";
  const options = questionOptions(question.criteria);
  const multiple = question.kind === "multiple_choice";
  const draftKey = `${question.id}:${question.version}`;
  const answerDraft = state.answerDraft;
  const typedAnswer = numeric ? typed[draftKey] ?? "" : answerDraft && "answer" in answerDraft ? answerDraft.answer : "";
  const picked = viewing
    ? "choices" in viewing.result ? viewing.result.choices : []
    : answerDraft && "choices" in answerDraft ? answerDraft.choices : [];
  const choose = (index: number) => answers.editAnswerDraft?.(question.id, { choices: multiple
    ? picked.includes(index) ? picked.filter((choice) => choice !== index) : [...picked, index]
    : [index] });
  const changeTyped = (value: string) => setTyped((t) => ({ ...t, [draftKey]: value }));
  const checkTyped = () => {
    if (written) answers.select(question.id);
    void answers.submitTyped?.(question.id, question.version, typedAnswer).then((a) => {
      if (a && numeric) setTyped((t) => t[draftKey] === typedAnswer ? { ...t, [draftKey]: "" } : t);
    });
  };

  return (
    <section className="question-card" aria-label="Question" data-testid="question-card" hidden={hidden} ref={(element) => {
      if (element) element.inert = !!readOnly;
    }}>
      {steps && (
        <ol className="question-steps" aria-label="Questions in this lesson">
          {view.questions.map((q, i) => (
            <li key={q.question.id}>
              <button
                type="button"
                className={`question-step question-step--${q.evidence.some((e) => e.questionVersion === q.question.version && e.kind === "skip") && q.status.status === "unknown" ? "skipped" : q.status.status}`}
                aria-current={q.question.id === question.id ? "step" : undefined}
                onClick={() => answers.select(q.question.id)}
                title={q.question.skill.label}
                data-testid="question-step"
              >
                <span className="question-step__n">{i + 1}</span>
                <span className="question-step__status">{statusLine(q)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="question-card__head">
        <span className="question-tag">
          <span className="question-tag__dot" aria-hidden="true" />
          {steps ? `Question ${stepIndex + 1} of ${view.questions.length}` : last ? `Question · ${attempts.length} attempt${attempts.length === 1 ? "" : "s"}` : "Pending question"} ·{" "}
          {numeric ? "typed answer" : diagram ? "diagram" : QUESTION_KIND_LABEL[question.kind]}
          {question.version > 1 ? ` · v${question.version}` : ""}
        </span>
        {diagram && (
          <span className="meta">
            {question.practiceOf ? "Add or move marks for this practice answer" : `${markCount} candidate mark${markCount === 1 ? "" : "s"}`}
          </span>
        )}
      </div>
      {indexedVersion !== undefined && indexedVersion !== question.version && (
        <p className="meta" role="status">Library found version {indexedVersion}. This question has changed. Showing version {question.version}.</p>
      )}
      {question.target && (
        <p className="question-card__target" data-testid="fresh-exercise">
          <span className="pill pill--fresh">Fresh example</span> Aimed at: <strong>{question.target.step}</strong>
          {onWhy && (
            <>
              {" · "}
              <button type="button" className="link-btn" onClick={() => onWhy(question.target!.observationId)} data-testid="why-fresh">
                Why does the tutor think this?
              </button>
            </>
          )}
        </p>
      )}
      {question.practiceOf && (
        <p className="question-card__target" data-testid="practice-question">
          <span className="pill pill--practice">Practice</span> A fresh question for a{" "}
          <a href={`#/bank/${encodeURIComponent(question.practiceOf)}`}>card in your question bank</a> — its attempts are kept separately.
        </p>
      )}
      <p className="question-card__skill" data-testid="question-status">
        <span>{question.skill.label}</span> · <strong>{statusLine(state)}</strong>
      </p>
      <div className="question-card__prompt">
        <Prose text={question.prompt} copy />
      </div>
      {latestHint && !viewing && (
        <div className="question-help" role="status" data-testid="hint-shown">
          <strong>
            Hint {latestHint.level} of {question.hintCount}.
          </strong>{" "}
          <Prose text={latestHint.text} />
        </div>
      )}
      {revealed && !viewing && (
        <div className="question-help question-help--reveal" role="status" data-testid="answer-shown">
          <strong>Answer.</strong> <Prose text={revealed.text} />
        </div>
      )}
      {last && (
        <div className={`question-result question-result--${last.result.status}`} role="status" data-testid="answer-result">
          <strong>{STATUS_TEXT[last.result.status]}.</strong> <Prose text={last.offline?.feedback ?? last.result.feedback} />
          {!viewing && "labels" in last.result && <div>{last.result.labels.join(", ")}</div>}
          {!viewing && written && last.answer && <pre className="question-answer__submitted">{last.answer}</pre>}
        </div>
      )}
      {view.error && (
        <div className="question-card__error" role="alert">
          {view.error}
          <button type="button" className="link-btn" onClick={() => answers.clearError()}>
            Dismiss
          </button>
        </div>
      )}
      {(!finished || viewing) && (options ? (
        <div className="question-answer__choices">
          <fieldset disabled={busy}>
            <legend>{multiple ? "Select all that apply" : "Select one answer"}</legend>
            {options.map((option, index) => (
              <label key={index}>
                <input type={multiple ? "checkbox" : "radio"} name={draftKey} checked={picked.includes(index)} onChange={() => choose(index)} />
                <span>{option}</span>
              </label>
            ))}
          </fieldset>
          {!viewing && <button type="button" className="btn btn--primary btn--small" disabled={busy || !picked.length}
            onClick={() => { answers.select(question.id); void answers.submitChoices?.(question.id, question.version, picked); }} data-testid="check-answer">
            {view.submitting ? "Checking…" : "Check my answer"}
          </button>}
        </div>
      ) : written ? (
        <form className="question-answer__written" onSubmit={(event) => { event.preventDefault(); checkTyped(); }}>
          <label htmlFor={`answer-${question.id}`}>{question.kind === "code" ? "Your code" : "Your answer"}</label>
          <textarea id={`answer-${question.id}`} data-testid="typed-answer"
            className={`question-answer__input${question.kind === "code" ? " question-answer__code" : ""}`}
            rows={question.kind === "code" ? 6 : 3} maxLength={16_000} spellCheck={question.kind !== "code"}
            value={viewing ? viewing.answer ?? "" : typedAnswer} readOnly={busy}
            onChange={(event) => answers.editAnswerDraft?.(question.id, { answer: event.target.value })} />
          {!viewing && <button type="submit" className="btn btn--primary btn--small" disabled={busy || !typedAnswer.trim()} data-testid="check-answer">
            {view.submitting ? "Submitting…" : "Submit answer"}
          </button>}
        </form>
      ) : numeric ? (
        <form
          className="question-card__foot question-card__typed"
          onSubmit={(e) => {
            e.preventDefault();
            checkTyped();
          }}
        >
          <label className="sr-only" htmlFor={`answer-${question.id}`}>
            Your answer
          </label>
          <input
            id={`answer-${question.id}`}
            className="question-answer__input"
            inputMode="decimal"
            autoComplete="off"
            placeholder="Your answer, e.g. 3/4"
            value={viewing ? viewing.answer ?? "" : typedAnswer}
            disabled={!!viewing}
            onChange={(e) => changeTyped(e.target.value)}
            data-testid="typed-answer"
          />
          {question.criteria.kind === "numeric" && question.criteria.unit && <span className="meta">{question.criteria.unit}</span>}
          {!viewing && !hidden && !readOnly && <NumericEquation key={draftKey} answer={typedAnswer} disabled={busy} onChange={changeTyped} />}
          <button type="submit" className="btn btn--primary btn--small" disabled={!!view.submitting || !!viewing || !typedAnswer.trim()} data-testid="check-answer">
            {view.submitting ? "Checking…" : "Check my answer"}
          </button>
        </form>
      ) : (
        <div className="question-card__foot">
          <button type="button" className="btn btn--secondary btn--small" disabled={!!viewing} aria-pressed={marking} aria-keyshortcuts="M" onClick={onMarkTool}>
            {marking ? "Marking — click the canvas" : "Mark candidates"}
          </button>
          <button type="button" className="btn btn--primary btn--small" disabled={!!view.submitting || !!viewing} onClick={onCheck} data-testid="check-answer">
            {view.submitting ? "Checking…" : "Check my answer"}
          </button>
        </div>
      ))}
      {!viewing && !finished && (
        <div className="question-actions" role="group" aria-label="Help with this question">
          <button
            type="button"
            className="btn btn--secondary btn--small"
            disabled={busy || hintsSeen.length >= question.hintCount}
            onClick={() => record({ kind: "hint" })}
            data-testid="ask-hint"
          >
            {view.recording === "hint"
              ? "Getting a hint…"
              : hintsSeen.length >= question.hintCount
                ? "No more hints"
                : hintsSeen.length
                  ? `Another hint (${hintsSeen.length + 1} of ${question.hintCount})`
                  : "Hint"}
          </button>
          {question.canReveal === false ? null : confirmReveal === question.id ? (
            <span className="question-actions__confirm">
              Show the answer? Your attempts stay as they are.
              <button type="button" className="link-btn" disabled={busy} onClick={() => (setConfirmReveal(null), record({ kind: "reveal" }))} data-testid="confirm-reveal">
                Show it
              </button>
              <button type="button" className="link-btn" onClick={() => setConfirmReveal(null)}>
                Not yet
              </button>
            </span>
          ) : (
            <button type="button" className="btn btn--secondary btn--small" disabled={busy} onClick={() => setConfirmReveal(question.id)} data-testid="show-answer">
              Show answer
            </button>
          )}
          <button type="button" className="btn btn--secondary btn--small" disabled={busy || skipped} onClick={() => record({ kind: "skip" })} data-testid="skip-question">
            {skipped ? "Skipped" : "Skip"}
          </button>
          {onPause && <button type="button" className="btn btn--secondary btn--small" disabled={busy} data-testid="practice-freeform" onClick={() => {
            setConfirmReveal(null);
            onPause(state);
          }}>Practice freeform</button>}
        </div>
      )}
      {!viewing && !finished && (
        <div className="question-say">
          <label className="sr-only" htmlFor={`say-${question.id}`}>
            Ask about this question or share your thinking
          </label>
          <textarea
            id={`say-${question.id}`}
            className="question-say__input"
            disabled={view.recording === "thought" || view.recording === "clarification"}
            maxLength={4000}
            rows={1}
            placeholder="Ask about this question, or share your thinking…"
            value={draft}
            onChange={(e) => answers.editDraft(question.id, e.target.value)}
            data-testid="question-say"
          />
          <button type="button" className="link-btn" disabled={busy || !draft.trim()} onClick={() => record({ kind: "clarification", text: draft })}>
            Ask
          </button>
          <button type="button" className="link-btn" disabled={busy || !draft.trim()} onClick={() => record({ kind: "thought", text: draft })}>
            Share my thinking
          </button>
        </div>
      )}
      {onSave && !viewing && !question.practiceOf && (
        <div className="question-card__bank" data-testid="question-bank-save">
          {savedCards?.has(question.id) ? (
            <>
              <span>Saved to your question bank.</span>
              <a className="link-btn" href={`#/bank/${encodeURIComponent(savedCards.get(question.id)!)}`} data-testid="open-saved-card">
                Open card
              </a>
            </>
          ) : (
            <button type="button" className="link-btn" disabled={saving === question.id} onClick={() => onSave(question.id)} data-testid="save-to-bank">
              {saving === question.id ? "Saving…" : "Save to question bank"}
            </button>
          )}
        </div>
      )}
      {lines.length > 0 && (
        <ol className="attempt-list" aria-label="Your history on this question" data-testid="question-history">
          {lines.map((line) => (
            <li key={line.id} className={`attempt-list__item attempt-list__item--${line.kind}${line.superseded ? " attempt-list__item--superseded" : ""}`}>
              <span className="attempt-list__title">{line.title}</span>
              {line.attempt ? (
                <>
                  <span className={`attempt-list__status attempt-list__status--${line.attempt.result.status}`}>{STATUS_TEXT[line.attempt.result.status]}</span>
                  <span className="meta">
                    {line.detail.split(" · ").slice(1).join(" · ")} · {clock(line.attempt.submittedAt)}
                    {line.attempt.offline && ` · Downloaded practice · ${REVEAL_ORDER_LABEL[line.attempt.offline.revealOrder]}`}
                  </span>
                  <button
                    type="button"
                    className="link-btn"
                    aria-pressed={viewing?.id === line.attempt.id}
                    aria-label={`Open attempt ${line.attempt.number} as submitted`}
                    onClick={() => void answers.open(line.attempt!)}
                  >
                    {viewing?.id === line.attempt.id ? "Viewing" : "Open"}
                  </button>
                </>
              ) : (
                <span className="attempt-list__detail">
                  <MathText text={line.detail} />
                  {line.fromChat && <span className="meta"> · from chat</span>}
                  {line.superseded && <span className="meta"> · replaced by a later correction</span>}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
