import { Prose } from "../markdown/Prose.tsx";
import { useEffect, useRef, useState } from "react";
import {
  ASSESSMENT_FORMATS, ASSESSMENT_OUTCOMES, Intents, SKILL_STATUS_TEXT, assessmentReview, errorText,
  type AssessmentAction, type AssessmentAnswer, type AssessmentAttempt, type AssessmentOutcome,
  type AssessmentCommand, type AssessmentDraft, type AssessmentFormat, type AssessmentItem, type AssessmentLibrary, type AssessmentNote,
  type AssessmentResponse, type AssessmentResult, type AssessmentRun, type AssessmentVersion, type BankEntry, type Point,
  type StudyGoalSummary,
} from "@learnt/protocol";
import { api } from "../api.ts";
import { AppSidebar } from "../components/AppSidebar.tsx";
import { AssessmentGlossary } from "../components/Glossary.tsx";
import { FrozenDiagram } from "../bank/FrozenDiagram.tsx";
import { NumericEquation } from "../math/NumericEquation.tsx";
import { assessmentRunPath, navigate } from "../router.ts";
import { AssessmentEditor } from "./AssessmentEditor.tsx";
import "../components/study.css";
import "../bank/bank.css";
import "./assessment.css";

type WithoutId<T> = T extends unknown ? Omit<T, "commandId"> : never;
const ANSWER_MAX_LENGTH = 8000;
type DraftReceipt = { revision: number; answer?: AssessmentAnswer };
type DraftWrite = DraftReceipt | Promise<DraftReceipt>;

function useAction() {
  const intents = useRef(new Intents());
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(command: WithoutId<AssessmentCommand>) {
    let result: AssessmentResult | undefined;
    await intents.current.once(JSON.stringify(command), async (commandId) => {
      result = await api.assessmentCommand({ ...command, commandId });
    });
    return result!;
  }
  async function run(work: (send: (command: WithoutId<AssessmentCommand>) => Promise<AssessmentResult>) => Promise<void>) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setError(null);
    try {
      await work(send);
      return true;
    } catch (error) {
      setError(errorText(error));
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return { run, send, busy, error };
}

export function AssessmentsPage({ runId, attemptId, demo }: { runId?: string; attemptId?: string; demo: boolean }) {
  return <div className="assessment-shell">
    <AppSidebar active="assessments" demo={demo} />
    <main className="assessment-page">{runId ? <RunPage id={runId} attemptId={attemptId} /> : <Library />}</main>
  </div>;
}

function Library() {
  const [data, setData] = useState<AssessmentLibrary | null>(null);
  const [cards, setCards] = useState<BankEntry[]>([]);
  const [goals, setGoals] = useState<StudyGoalSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const goal = new URLSearchParams(location.hash.split("?")[1]).get("goal");
  const [editor, setEditor] = useState<AssessmentVersion | null | undefined>(goal ? null : undefined);
  const [preview, setPreview] = useState<AssessmentVersion | null>(null);
  const action = useAction();
  const load = () => api.assessments().then(setData).catch((err: unknown) => setError(errorText(err)));
  useEffect(() => { void load(); }, []);
  useEffect(() => {
    if (editor === undefined) return;
    let cancelled = false;
    void Promise.all([api.bank(), api.studyLibrary()]).then(([bank, study]) => {
      if (!cancelled) { setCards(bank.cards); setGoals(study.goals); }
    }, (err: unknown) => { if (!cancelled) setError(errorText(err)); });
    return () => { cancelled = true; };
  }, [editor]);
  function save(questionnaire: AssessmentDraft) {
    void action.run(async (send) => {
      await send({ kind: "save", ...(editor ? { id: editor.id, expectedVersion: editor.version } : {}), questionnaire });
      setEditor(undefined);
      setPreview(null);
      await load();
    });
  }
  return <>
    <header className="assessment-heading">
      <h1>Assessments</h1>
      {editor === undefined && <button className="btn btn--primary" onClick={() => setEditor(null)}>New questionnaire</button>}
    </header>
    {(error || action.error) && <p role="alert" className="assessment-error">{action.error ?? error}</p>}
    {editor !== undefined ? <AssessmentEditor original={editor} initialGoal={goal} cards={cards} goals={goals} busy={action.busy}
      onSave={save} onCancel={() => setEditor(undefined)} /> : <>
      <section className="study-panel assessment-panel">
        <h2>Questionnaires</h2>
        {!data ? <p className="meta">Loading questionnaires…</p> : !data.questionnaires.length && <p className="meta">Create a questionnaire from saved cards or write your own questions.</p>}
        {data?.questionnaires.map((questionnaire) => <div className="study-row" key={questionnaire.id}>
          <div><strong>{questionnaire.title}</strong>
            <p className="meta">Version {questionnaire.version} · {questionnaire.items.length} {questionnaire.items.length === 1 ? "question" : "questions"} · {ASSESSMENT_FORMATS[questionnaire.format].label}</p>
          </div>
          <div className="assessment-actions">
            <button className="btn btn--secondary" onClick={() => setPreview(preview?.id === questionnaire.id ? null : questionnaire)}>{preview?.id === questionnaire.id ? "Close preview" : "Preview"}</button>
            <button className="btn btn--secondary" onClick={() => setEditor(questionnaire)}>New version</button>
          </div>
        </div>)}
        {preview && <div className="assessment-preview assessment-preview--start">
          <h3>{preview.title}</h3>
          <Prose text={preview.objective} />
          <p className="meta">{ASSESSMENT_FORMATS[preview.format].rules}</p>
          <ol className="assessment-preview-items">{preview.items.map((item, index) => <li key={index}>
            <details><summary><Prose compact text={item.prompt} /></summary>
              <p className="meta">{item.skill.label} · {item.kind}{item.diagram ? ` · Canvas revision ${item.diagram.sequence}` : ""}</p>
              {item.diagram && <FrozenDiagram objects={item.diagram.objects} attempt={null} label="Frozen assessment diagram" />}
              {item.options && <ul>{item.options.map((option, index) => <li key={index}><Prose compact text={option} /></li>)}</ul>}
            </details>
            <EvaluationCriteria item={item} />
            <QuestionHelpPolicy item={item} format={preview.format} />
          </li>)}</ol>
          <button className="btn btn--primary" disabled={!preview.items.length || action.busy} onClick={() => void action.run(async (send) => {
            const result = await send({ kind: "start", id: preview.id, version: preview.version });
            navigate(assessmentRunPath(result.id));
          })}>Start round</button>
        </div>}
      </section>
      <section className="study-panel assessment-panel">
        <h2>Rounds</h2>
        {data && !data.runs.length && <p className="meta">Started rounds and debriefs appear here.</p>}
        {data?.runs.map((run) => <div className="study-row" key={run.id}>
          <div><strong>{run.title}</strong>
            <p className="meta">Version {run.version} · {run.completed} completed · {run.skipped} skipped · {run.remaining} remaining</p></div>
          <a className="btn btn--secondary" href={`#${assessmentRunPath(run.id)}`}>{run.state === "finished" ? "Open debrief" : run.state === "paused" ? "Open paused round" : "Open round"}</a>
        </div>)}
      </section>
    </>}
  </>;
}

function QuestionHelpPolicy({ item, format }: { item: AssessmentItem; format: AssessmentFormat }) {
  const timing = format === "pair" ? "during the question or in the debrief" : "in the debrief";
  return <p className="meta assessment-help-policy">
    <span>{item.hintCount ? `${item.hintCount} ${item.hintCount === 1 ? "hint" : "hints"} ${timing}` : "No hints"}</span>
    <span>{item.canReveal ? `Solution reveal ${timing}` : "No solution to reveal"}</span>
  </p>;
}

function RunPage({ id, attemptId }: { id: string; attemptId?: string }) {
  const [run, setRun] = useState<AssessmentRun | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const action = useAction();
  function accept(next: AssessmentRun) {
    setRun((previous) => !previous || next.revision >= previous.revision ? next : previous);
  }
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await api.assessmentRun(id);
        if (!cancelled) { accept(next); setLoadError(null); }
      } catch (err) {
        if (!cancelled) setLoadError(errorText(err));
      } finally {
        if (!cancelled) timer = setTimeout(load, 1500);
      }
    }
    void load();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [id]);

  async function refresh() {
    const next = await api.assessmentRun(id).catch(() => null);
    if (next) accept(next);
  }

  async function writeDraft(answer: AssessmentAnswer, expectedRevision: number) {
    try {
      const result = await action.send({ kind: "act", id, expectedRevision, action: { kind: "draft", answer } });
      if (result.kind !== "run") throw new Error("The draft save returned an unexpected result.");
      setRun((previous) => previous?.revision === expectedRevision ? {
        ...previous,
        revision: result.revision,
        responses: previous.responses.map((response, index) => index === previous.index ? { ...response, draft: answer } : response),
      } : previous);
      return result.revision;
    } catch (error) {
      void refresh();
      throw error;
    }
  }

  async function act(next: AssessmentAction, draft?: AssessmentAnswer, draftWrite?: DraftWrite) {
    if (!run) return false;
    return action.run(async (send) => {
      const receipt = await draftWrite;
      let expectedRevision = Math.max(run.revision, receipt?.revision ?? 0);
      const saved = receipt?.revision === expectedRevision ? receipt.answer : undefined;
      try {
        if (next.kind === "draft") {
          if (next.answer !== saved) await writeDraft(next.answer, expectedRevision);
        } else {
          if (draft !== undefined && draft !== saved) expectedRevision = await writeDraft(draft, expectedRevision);
          await send({ kind: "act", id, expectedRevision, action: next });
        }
      } finally {
        await refresh();
      }
    });
  }
  const item = run?.questionnaire.items[run.index];
  const response = run?.responses[run.index];
  const citedIndex = run && attemptId ? run.responses.findIndex(({ attempts }) => attempts.some(({ id }) => id === attemptId)) : -1;
  const citedAttempts = run?.responses[citedIndex]?.attempts;
  const citedNumber = citedAttempts?.findIndex(({ id }) => id === attemptId) ?? -1;
  const citedAttempt = citedAttempts?.[citedNumber];
  return <>
    <a className="study-link" href="#/assessments">← Assessments</a>
    <header className="assessment-heading"><h1>{run?.title ?? "Assessment"}</h1></header>
    {(loadError || action.error) && <p role="alert" className="assessment-error">{action.error ?? loadError}</p>}
    {!run ? <p className="meta">Opening round…</p> : <>
      <Prose text={run.questionnaire.objective} />
      <div className="assessment-context">
        <span>{ASSESSMENT_FORMATS[run.questionnaire.format].label} · Version {run.version}</span>
        <span>{run.completed} completed · {run.skipped} skipped · {run.remaining} remaining</span>
      </div>
      {run.state === "finished" ? <Debrief run={run} attemptId={attemptId} act={act} busy={action.busy} /> : citedAttempt ? <section className="study-panel assessment-panel">
        <div className="assessment-context"><strong>Question {citedIndex + 1} of {run.responses.length}</strong></div>
        <Prose text={run.questionnaire.items[citedIndex]!.prompt} copy />
        <h2 id={`${citedAttempt.id}-heading`}>Submission {citedNumber + 1}{citedAttempt.revisionOf ? " · Revision" : ""}</h2>
        <AttemptView item={run.questionnaire.items[citedIndex]!} attempt={citedAttempt} pair={run.questionnaire.format === "pair"} cited />
        <a className="study-link" href={`#${assessmentRunPath(id)}`}>Back to round</a>
      </section> : run.state === "paused" ? <section className="study-panel assessment-panel">
        <h2>Round paused</h2><p>Resume with question {run.index + 1}.</p>
        <div className="assessment-actions">
          <button className="btn btn--primary" disabled={action.busy} onClick={() => void act({ kind: "resume" })}>Resume round</button>
        </div>
      </section> : item && response && <Pending key={`${run.index}/${response.state}/${response.attempts.length}`} index={run.index}
        total={run.responses.length} item={item} response={response} pair={run.questionnaire.format === "pair"}
        revision={run.revision} perform={act} writeDraft={writeDraft} busy={action.busy} />}
    </>}
  </>;
}

type Act = (action: AssessmentAction, draft?: AssessmentAnswer) => Promise<boolean>;

function pointsOf(answer: AssessmentAnswer | null): Point[] {
  return Array.isArray(answer) && typeof answer[0] !== "number" ? answer as Point[] : [];
}

function AnswerField({ item, answer, change, busy }: {
  item: AssessmentItem; answer: AssessmentAnswer; change: (answer: AssessmentAnswer) => void; busy: boolean;
}) {
  const [x, setX] = useState("");
  const [y, setY] = useState("");
  if (item.diagram) {
    const points = pointsOf(answer);
    const add = (point: Point) => { if (!busy && points.length < 32) change([...points, point]); };
    return <div className="assessment-marking">
      <p className="meta">Click the diagram to mark each shared intersection. Submit with zero marks if there are none.</p>
      <FrozenDiagram objects={item.diagram.objects} attempt={null} points={points} onMark={busy ? undefined : add} label="Frozen assessment diagram" />
      <div className="assessment-actions">
        <span>{points.length} {points.length === 1 ? "mark" : "marks"}</span>
        <button className="btn btn--secondary btn--small" disabled={busy || !points.length} onClick={() => change(points.slice(0, -1))}>Undo mark</button>
      </div>
      <details className="assessment-coordinates"><summary>Enter a position by coordinates</summary>
        <form className="assessment-actions" onSubmit={(event) => {
          event.preventDefault();
          add({ x: Number(x), y: Number(y) });
          setX(""); setY("");
        }}>
          <label>X <input type="number" step="any" required value={x} onChange={(event) => setX(event.target.value)} /></label>
          <label>Y <input type="number" step="any" required value={y} onChange={(event) => setY(event.target.value)} /></label>
          <button className="btn btn--secondary btn--small" disabled={busy}>Add mark</button>
        </form>
      </details>
    </div>;
  }
  if (item.options) {
    const selected = answer as number[];
    return <fieldset className="assessment-options" disabled={busy}>
      <legend>{item.kind === "single" ? "Choose one answer" : "Choose all that apply"}</legend>
      {item.options.map((option, index) => <label key={index} className="assessment-choice">
        <input type={item.kind === "single" ? "radio" : "checkbox"} name="answer" checked={selected.includes(index)}
          onChange={() => change(item.kind === "single" ? [index] : selected.includes(index) ? selected.filter((value) => value !== index) : [...selected, index])} />
        <Prose compact text={option} />
      </label>)}
    </fieldset>;
  }
  const label = item.unit ? `Answer in ${item.unit}` : "Your answer";
  const text = answer as string;
  if (item.kind === "numeric") return <div className="assessment-field">
    <label className="assessment-field">{label}
      <input readOnly={busy} maxLength={ANSWER_MAX_LENGTH} value={text} onChange={(event) => change(event.target.value)} />
    </label>
    <div className="assessment-actions">
      <NumericEquation answer={text} disabled={busy} maxLength={ANSWER_MAX_LENGTH} onChange={change} />
    </div>
  </div>;
  return <label className="assessment-field">{label}
    <textarea rows={item.kind === "code" ? 9 : 4} className={item.kind === "code" ? "assessment-code" : undefined}
      value={text} readOnly={busy} maxLength={ANSWER_MAX_LENGTH} spellCheck={item.kind !== "code"} onChange={(event) => change(event.target.value)} />
  </label>;
}

function EvaluationCriteria({ item }: { item: AssessmentItem }) {
  if (!item.publicCriteria) return null;
  return <div className="assessment-preview"><strong>Evaluation criteria</strong><Prose text={item.publicCriteria} /></div>;
}

function Pending({ item, response, index, total, pair, revision, perform, writeDraft, busy }: {
  item: AssessmentItem; response: AssessmentResponse; index: number; total: number; pair: boolean; revision: number; busy: boolean;
  perform: (action: AssessmentAction, draft?: AssessmentAnswer, draftWrite?: DraftWrite) => Promise<boolean>;
  writeDraft: (answer: AssessmentAnswer, expectedRevision: number) => Promise<number>;
}) {
  const [local, setLocal] = useState<{ answer: AssessmentAnswer }>();
  const [draftError, setDraftError] = useState<string | null>(null);
  const queued = useRef<typeof local>(undefined);
  const writing = useRef<Promise<DraftReceipt> | undefined>(undefined);
  const acknowledged = useRef<DraftReceipt>();
  const [finishing, setFinishing] = useState(false);
  const empty = item.diagram || item.options ? [] : "";
  const answer = local?.answer ?? response.draft ?? empty;
  const submitted = response.state === "submitted";
  const latest = response.attempts.at(-1);
  function change(answer: AssessmentAnswer) {
    if (busy) return;
    const edit = { answer };
    setLocal(edit);
    setDraftError(null);
    queued.current = edit;
    writing.current ??= saveQueuedDrafts(Math.max(revision, acknowledged.current?.revision ?? 0));
  }

  async function saveQueuedDrafts(revision: number): Promise<DraftReceipt> {
    let saved: AssessmentAnswer | undefined;
    try {
      // Only continue on revisions acknowledged for this question's own edits.
      // A competing client invalidates the chain, even if another question is now pending.
      while (queued.current) {
        const edit = queued.current;
        queued.current = undefined;
        revision = await writeDraft(edit.answer, revision);
        saved = edit.answer;
        setLocal((current) => current === edit ? undefined : current);
      }
    } catch (error) {
      queued.current = undefined;
      saved = undefined;
      setDraftError(`Draft could not be saved. ${errorText(error)}`);
    } finally {
      acknowledged.current = { revision, answer: saved };
      writing.current = undefined;
    }
    return acknowledged.current;
  }

  const act: Act = async (next, draft) => {
    const saved = await perform(next, draft, writing.current ?? acknowledged.current);
    if (saved && next.kind === "draft") {
      setLocal((current) => current === local ? undefined : current);
      setDraftError(null);
    }
    return saved;
  };
  return <section className="study-panel assessment-panel assessment-round">
    <div className="assessment-context"><strong>Question {index + 1} of {total}</strong><span>{item.skill.label}</span></div>
    <Prose text={item.prompt} copy />
    <EvaluationCriteria item={item} />
    {submitted && latest ? <AttemptView item={item} attempt={latest} pair={pair} /> : <AnswerField item={item} answer={answer} change={change} busy={busy} />}
    {draftError && <p role="alert" className="assessment-error">{draftError}</p>}
    <div className="assessment-actions">
      {submitted ? <>
        <button className="btn btn--primary" disabled={busy} onClick={() => void act({ kind: "advance" })}>{index === total - 1 ? "Finish and debrief" : "Next question"}</button>
        <button className="btn btn--secondary" disabled={busy} onClick={() => void act({ kind: "revise" })}>Revise answer</button>
      </> : <>
        <button className="btn btn--primary" disabled={busy || (item.diagram ? false : !answer.length)}
          onClick={() => void act({ kind: "submit", answer })}>Submit answer</button>
        <button className="btn btn--secondary" disabled={busy || local === undefined}
          onClick={() => void act({ kind: "draft", answer })}>Save draft</button>
        {!latest && <button className="btn btn--secondary" disabled={busy} onClick={() => void act({ kind: "skip" })}>Skip question</button>}
      </>}
      <button className="btn btn--secondary" disabled={busy} onClick={() => void act({ kind: "pause" }, submitted || local === undefined ? undefined : answer)}>Pause round</button>
      <button className="assessment-link" disabled={busy} onClick={() => setFinishing(!finishing)}>Finish early</button>
    </div>
    {finishing && <div className="assessment-preview">
      <p>Unsubmitted questions will remain unmeasured.</p>
      <button className="btn btn--secondary" disabled={busy} onClick={() => void act({ kind: "finish" })}>Finish round and open debrief</button>
    </div>}
    <details className="assessment-support">
      <summary>Ask the interviewer{response.support.length ? ` (${response.support.length})` : ""}</summary>
      <p className="meta">{ASSESSMENT_FORMATS[pair ? "pair" : "independent"].rules}</p>
      <SupportLog support={response.support} />
      <SupportForm index={index} pair={pair} act={act} busy={busy} />
      {pair && <QuestionHelpActions item={item} response={response} index={index} act={act} busy={busy} />}
    </details>
    <AssessmentGlossary exchange={response.glossary} />
    <Notes response={response} index={index} act={act} busy={busy} />
  </section>;
}

function QuestionHelpActions({ item, response, index, act, busy }: {
  item: AssessmentItem; response: AssessmentResponse; index: number; act: Act; busy: boolean;
}) {
  const hasHint = response.support.filter(({ kind }) => kind === "hint").length < item.hintCount;
  const hasSolution = item.canReveal && !response.support.some(({ kind }) => kind === "reveal");
  if (!hasHint && !hasSolution) return null;
  return <div className="assessment-actions">
    {hasHint && <button className="btn btn--secondary btn--small" disabled={busy}
      onClick={() => void act({ kind: "hint", index })}>Show hint</button>}
    {hasSolution && <button className="btn btn--secondary btn--small" disabled={busy}
      onClick={() => void act({ kind: "reveal", index })}>Reveal solution</button>}
  </div>;
}

function SupportForm({ index, pair, act, busy }: { index: number; pair: boolean; act: Act; busy: boolean }) {
  const [kind, setKind] = useState<"clarification" | "collaboration">("clarification");
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  return <form className="assessment-form" onSubmit={(event) => {
    event.preventDefault();
    if (busy || !text.trim()) return;
    setAsking(true);
    void act({ kind, index, text }).then((saved) => {
      if (saved) setText("");
    }).finally(() => setAsking(false));
  }}>
    {pair && <label>Support type<select disabled={asking} value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
      <option value="clarification">Requirements clarification</option><option value="collaboration">Collaboration</option>
    </select></label>}
    <label>{kind === "clarification" ? "Question about the requirements" : "What would you like to work through together?"}
      <textarea required readOnly={asking} maxLength={8000} value={text} onChange={(event) => setText(event.target.value)} />
    </label>
    <div className="assessment-actions">
      <button className="btn btn--secondary btn--small" disabled={busy || !text.trim()}>Ask interviewer</button>
      {asking && <span role="status" className="meta">Waiting for the interviewer…</span>}
    </div>
  </form>;
}

function AttemptView({ item, attempt, pair, cited = false, review }: {
  item: AssessmentItem; attempt: AssessmentAttempt; pair?: boolean; cited?: boolean; review?: ReturnType<typeof assessmentReview>;
}) {
  const choices = item.options;
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!cited) return;
    target.current?.focus({ preventScroll: true });
    target.current?.scrollIntoView({ block: "center" });
  }, [attempt.id, cited]);
  return <div className="assessment-attempt" id={attempt.id} ref={target} tabIndex={cited ? -1 : undefined}
    role={cited ? "group" : undefined} aria-labelledby={cited ? `${attempt.id}-heading` : undefined}>
    {item.diagram ? <FrozenDiagram objects={item.diagram.objects} attempt={null} label="Submitted diagram positions" points={pointsOf(attempt.answer)} />
      : choices ? <ul>{(attempt.answer as number[]).map((value) => <li key={value}><Prose text={choices[value]!} /></li>)}</ul>
      : <pre className={item.kind === "code" ? "assessment-code" : ""}>{attempt.answer as string}</pre>}
    {review ? <div><strong>{SKILL_STATUS_TEXT[review.outcome]}</strong><p>{review.text}</p></div>
      : attempt.grade ? <div className={attempt.grade.correct ? "assessment-correct" : "assessment-error"}><Prose text={attempt.grade.feedback} /></div>
      : <p className="meta">{pair === false ? "Answer recorded. Feedback is held for the debrief." : "Open response recorded for review."}</p>}
    {cited ? <div>
      <p className="meta">Help at submission</p>
      {attempt.support.length ? <SupportLog support={attempt.support} /> : <p>No help used.</p>}
    </div> : !!attempt.support.length && <p className="meta">At submission · {attempt.support.map(({ kind }) => kind).join(", ")}</p>}
  </div>;
}

function SupportLog({ support }: { support: AssessmentResponse["support"] }) {
  return <ul className="assessment-log" aria-live="polite">{support.map(({ kind, text, reply }, i) => <li key={i}>
    <strong>{kind === "clarification" ? "Requirements clarification" : kind === "collaboration" ? "Collaboration" : kind === "hint" ? "Hint" : kind === "feedback" ? "Earlier feedback" : "Revealed solution"}</strong>
    <Prose text={text} />
    {reply && <><strong>Interviewer</strong><Prose text={reply} /></>}
  </li>)}</ul>;
}

function Notes({ response, index, act, busy, debrief = false, reviewOutcomes = false }: {
  response: AssessmentResponse; index: number; act: Act; busy: boolean; debrief?: boolean; reviewOutcomes?: boolean;
}) {
  const [kind, setKind] = useState<AssessmentNote["kind"]>("note");
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  const [example, setExample] = useState("");
  const [submission, setSubmission] = useState("");
  const [outcome, setOutcome] = useState<AssessmentOutcome | "">("");
  return <details className="assessment-support">
    <summary>Notes and vocabulary{response.notes.length ? ` (${response.notes.length})` : ""}</summary>
    <ul className="assessment-log">{response.notes.map(({ id, note, attemptId }) => <li id={id} key={id}>
      <strong>{note.kind === "vocabulary" ? note.term : note.kind === "feedback" ? "Review feedback" : "Note"}</strong><p>{note.text}</p>
      {note.kind === "feedback" && note.outcome && <p className="meta">{SKILL_STATUS_TEXT[note.outcome]}</p>}
      {note.kind === "vocabulary" && <p className="meta">Example · {note.example}</p>}
      {attemptId && <a className="study-link" href={`#${location.hash.slice(1).split("?")[0]}?attempt=${encodeURIComponent(attemptId)}`}
        onClick={() => setTimeout(() => document.getElementById(attemptId)?.scrollIntoView({ block: "center" }), 0)}>Go to submission</a>}
    </li>)}</ul>
    <form className="assessment-form" onSubmit={(event) => {
      event.preventDefault();
      const note = kind === "vocabulary" ? { kind, term, text, example }
        : kind === "feedback" && reviewOutcomes && outcome ? { kind, text, outcome } : { kind, text };
      void act({ kind: "note", index, attemptId: submission || null, note }).then((saved) => {
        if (saved) { setText(""); setTerm(""); setExample(""); setOutcome(""); }
      });
    }}>
      <div className="assessment-fields">
        <label>Entry type<select value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
          <option value="note">Freeform note</option><option value="vocabulary">Explained term</option>
          {debrief && !!response.attempts.length && <option value="feedback">Review feedback</option>}
        </select></label>
        {!!response.attempts.length && <label>Link to<select value={submission} onChange={(event) => { setSubmission(event.target.value); setOutcome(""); }}>
          <option value="">Question exchange</option>
          {response.attempts.map(({ id }, i) => <option key={id} value={id}>Submission {i + 1}</option>)}
        </select></label>}
        {kind === "feedback" && reviewOutcomes && submission && <label>Review outcome<select value={outcome}
          onChange={(event) => setOutcome(event.target.value as typeof outcome)}>
          <option value="">Feedback only</option>
          {ASSESSMENT_OUTCOMES.map((status) => <option key={status} value={status}>{SKILL_STATUS_TEXT[status]}</option>)}
        </select></label>}
      </div>
      {kind === "vocabulary" && <label>Term<input required value={term} maxLength={160} onChange={(event) => setTerm(event.target.value)} /></label>}
      <label>{kind === "note" ? "Note" : kind === "feedback" ? "Feedback" : "Definition"}<textarea required maxLength={8000} value={text} onChange={(event) => setText(event.target.value)} /></label>
      {kind === "vocabulary" && <label>Example<input required value={example} maxLength={8000} onChange={(event) => setExample(event.target.value)} /></label>}
      <div><button className="btn btn--secondary btn--small" disabled={busy || !text.trim() || (kind === "feedback" && !submission)}>Save {kind === "vocabulary" ? "term" : kind}</button></div>
    </form>
  </details>;
}

function Debrief({ run, attemptId, act, busy }: { run: AssessmentRun; attemptId?: string; act: Act; busy: boolean }) {
  return <>
    <section className="study-panel assessment-panel">
      <h2>Debrief</h2>
      {run.readiness && <>
        <div className="assessment-readiness">
          <strong>{run.readiness.judgment}</strong>
          <span>{run.readiness.remainingMinutes} min planned · {run.readiness.availableMinutes} min available</span>
        </div>
        <p>{run.readiness.missing.length ? `Still untested: ${run.readiness.missing.join(", ")}.` : "No target skills marked untested."}</p>
        <a className="study-link" href={`#/study/${encodeURIComponent(run.questionnaire.goalId!)}`}>Open study plan</a>
      </>}
      <div className="assessment-skills">{run.skills.map(({ skill, status, attemptId, index }) => <div className="study-row" key={skill.id}>
        <strong>{skill.label}</strong>
        {attemptId ? <button className="assessment-link" onClick={() => document.getElementById(attemptId)?.scrollIntoView({ block: "center" })}>
          {SKILL_STATUS_TEXT[status]} ↘
        </button> : <span className="meta"><button className="assessment-link" onClick={() => document.getElementById(`response-${index}`)?.scrollIntoView({ block: "center" })}>{SKILL_STATUS_TEXT[status]}</button></span>}
      </div>)}</div>
    </section>
    {run.responses.map((response, index) => {
      const item = run.questionnaire.items[index]!;
      const reviewed = response.attempts.some((attempt) => attempt.grade || assessmentReview(response.notes, attempt.id));
      return <section className="study-panel assessment-panel" id={`response-${index}`} key={index}>
        <div className="assessment-context"><strong>Question {index + 1}</strong>
          <span>{reviewed ? "Reviewed" : response.attempts.length ? "Submitted" : response.state === "skipped" ? "Skipped" : "Unsubmitted"}</span>
        </div>
        <Prose text={item.prompt} copy />
        {!!response.attempts.length && response.attempts.map((attempt, i) => <div key={attempt.id}>
          <h4 id={`${attempt.id}-heading`}>Submission {i + 1}{attempt.revisionOf ? " · Revision" : ""}</h4>
          <AttemptView item={item} attempt={attempt} cited={attempt.id === attemptId} review={assessmentReview(response.notes, attempt.id)} />
        </div>)}
        {!response.attempts.length && item.diagram && <FrozenDiagram objects={item.diagram.objects} attempt={null} label="Frozen assessment diagram" />}
        {response.rubric && <div className="assessment-preview"><strong>Evaluation criteria</strong><Prose text={response.rubric} /></div>}
        <SupportLog support={response.support} />
        <QuestionHelpActions item={item} response={response} index={index} act={act} busy={busy} />
        {item.source && <a className="study-link" href={`#/lessons/${encodeURIComponent(item.source.lessonId)}${item.source.messageId ? `?message=${encodeURIComponent(item.source.messageId)}` : ""}`}>
          Open source exchange
        </a>}
        <AssessmentGlossary exchange={response.glossary} />
        <Notes response={response} index={index} act={act} busy={busy} debrief reviewOutcomes={item.kind === "text" || item.kind === "code"} />
      </section>;
    })}
  </>;
}
