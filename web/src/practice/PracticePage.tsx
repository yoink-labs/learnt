import { Prose } from "../markdown/Prose.tsx";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  MAX_PRACTICE_ANSWER, MAX_PRACTICE_CARDS, MAX_PRACTICE_MARKS, OPEN_TEXT_PRACTICE_V1, WORLD_LIMIT,
  newCommandId, practicePending, practicePoint, practiceRemaining, questionOptions,
  REVEAL_ORDER_LABEL, type Point, type PracticeChoice, type PracticeQuestion, type SavedPractice, type StudyGoalSummary,
} from "@learnt/protocol";
import { api, HttpError } from "../api.ts";
import { NumericEquation } from "../math/NumericEquation.tsx";
import { practiceShelf as shelf } from "./storage.ts";
import "./practice.css";

const errorText = (error: unknown) => error instanceof Error ? error.message : "Offline practice could not be saved.";

export function PracticePage({ initialGoalId }: { initialGoalId?: string }) {
  const page = useRef<HTMLElement>(null);
  const packs = useSyncExternalStore(shelf.subscribe, shelf.snapshot);
  const [goals, setGoals] = useState<StudyGoalSummary[]>([]);
  const [goalId, setGoalId] = useState(initialGoalId ?? "");
  const [goal, setGoal] = useState("");
  const [prepared, setPrepared] = useState<{ goal: string; cards: PracticeChoice[] } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sync, setSync] = useState({ online: false, message: "Checking connection to the Mac…" });
  const pending = packs?.reduce((n, pack) => n + practicePending(pack), 0) ?? 0;

  async function reconnect() {
    try {
      const session = await api.session();
      if (!session.fingerprint) throw new Error("The Mac did not identify this library.");
      setSync({ online: true, message: "Connected to the Mac" });
      await shelf.sync(async () => (await api.session()).fingerprint, api.practiceUpload);
      if ((shelf.snapshot() ?? []).some((p) => practicePending(p) && p.download.fingerprint !== session.fingerprint)) {
        setSync({ online: true, message: "Some answers are saved here for a different Mac." });
      }
    } catch (cause) {
      const status = cause instanceof HttpError ? cause.status : undefined;
      setSync({
        online: status !== 0 && status !== 401,
        message: status === 0 ? "Mac unreachable. Answers stay on this device."
          : status === 401 ? "Sign in to the Mac to sync your saved answers." : errorText(cause),
      });
    }
  }

  useEffect(() => {
    void shelf.load().catch((cause) => setError(errorText(cause)));
    const refresh = () => { if (document.visibilityState !== "hidden") void reconnect(); };
    window.addEventListener("online", refresh);
    window.addEventListener("offline", refresh);
    const timer = window.setInterval(refresh, 4000);
    refresh();
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", refresh);
    };
  }, []);
  useEffect(() => {
    if (sync.online) void api.studyLibrary().then((library) => setGoals(library.goals.filter((g) => !g.archivedAt))).catch(() => {});
  }, [sync.online]);

  const perform = async (task: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try { await task(); } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  };
  const pack = packs?.find((p) => p.download.id === open);
  const question = pack && practiceRemaining(pack)[0];
  useEffect(() => {
    page.current?.scrollTo(0, 0);
  }, [open, question?.cardId]);
  return <main className="practice-page" ref={page}>
    <header className="practice-header">
      <a href="#/">learnt</a>
      <div className="practice-status" role="status">{sync.message}</div>
    </header>
    <section className="practice-content">
      <h1>Offline practice</h1>
      {error && <p role="alert" className="practice-error">{error}</p>}
      {pack ? <>
        <button className="btn btn--secondary" onClick={() => setOpen(null)}>All downloads</button>
        <h2>{pack.download.goal}</h2>
        {question ? <PracticeCard key={question.cardId} pack={pack} question={question} busy={busy} perform={perform}
          onFinished={() => { void reconnect(); }} /> : <>
          <p>Practice complete. {practicePending(pack) ? "Answers are waiting to sync." : "All answers synced."}</p>
          <ol className="practice-list">
            {pack.download.questions.map((q) => {
              const progress = pack.progress[q.cardId]!;
              const upload = progress.upload!;
              return <li key={q.cardId}>
                <strong><Prose compact text={q.prompt} /></strong>
                <span>{REVEAL_ORDER_LABEL[upload.revealOrder]}</span>
                {(q.kind === "single_choice" || q.kind === "multiple_choice") && "choices" in upload.answer &&
                  upload.answer.choices.map((index) => <Prose key={index} text={questionOptions(q.criteria)?.[index] ?? ""} />)}
                {q.kind === "open_text" && "text" in upload.answer && <>
                  <p className="practice-response">{upload.answer.text}</p>
                  {progress.feedback ? <section className="practice-explanation" aria-label="Tutor feedback">
                    <strong>Tutor feedback</strong>
                    <Prose text={progress.feedback} />
                  </section> : progress.synced && <button className="btn btn--secondary" disabled={busy || !sync.online}
                    onClick={() => void perform(() => shelf.requestFeedback(pack, q.cardId, async (downloadId, attemptId) => {
                      if ((await api.session()).fingerprint !== pack.download.fingerprint) throw new Error("Reconnect to the Mac for this download to get feedback.");
                      return api.practiceFeedback(downloadId, attemptId);
                    }))}>Get tutor feedback</button>}
                </>}
              </li>;
            })}
          </ol>
        </>}
      </> : <>
        <h2>On this device</h2>
        <div className="practice-sync">
          <span>{pending} {pending === 1 ? "answer" : "answers"} pending upload</span>
          {pending > 0 && <button className="btn btn--secondary" onClick={() => void reconnect()}>Sync answers</button>}
        </div>
        {packs === null ? <p>Opening downloads…</p> : !packs.length ? <p>No downloads yet.</p> :
          <ul className="practice-list">
            {packs.map((p) => <li key={p.download.id}>
              <div className="practice-row">
                <div><strong>{p.download.goal}</strong><span>{practiceRemaining(p).length} of {p.download.questions.length} remaining</span></div>
                <div className="practice-actions">
                  <button className="btn btn--secondary" onClick={() => setOpen(p.download.id)}>{practiceRemaining(p).length ? "Open practice" : "Review"}</button>
                  <button className="btn btn--secondary" disabled={busy || practicePending(p) > 0}
                    onClick={() => void perform(() => shelf.remove(p.download.id))}>Remove</button>
                </div>
              </div>
              {practicePending(p) > 0 && <span>Finish and sync your answers to remove this download.</span>}
            </li>)}
          </ul>}
        <h2>Prepare a download</h2>
        <form className="practice-form" onSubmit={(event) => {
          event.preventDefault();
          void perform(async () => {
            const result = await api.practiceChoices(goal, goalId || undefined, OPEN_TEXT_PRACTICE_V1, true, true);
            setPrepared(result);
            setSelected(result.cards.filter((c) => c.suggested).map((c) => c.cardId));
          });
        }}>
          {goals.length > 0 && <label>Study goal
            <select value={goalId} onChange={(event) => { setGoalId(event.target.value); setPrepared(null); }}>
              <option value="">Enter a goal</option>
              {goals.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
            </select>
          </label>}
          {!goalId && <label>Practice goal<input value={goal} maxLength={200} placeholder="For example, add fractions"
            onChange={(event) => { setGoal(event.target.value); setPrepared(null); }} required /></label>}
          <button className="btn btn--primary" disabled={!sync.online || busy}>Prepare questions</button>
        </form>
        {prepared && <section aria-label="Question selection">
          <h3>Choose questions</h3>
          {!prepared.cards.length ? <p>Save questions to the question bank to build a download.</p> : <>
            <p>{selected.length} selected · up to {MAX_PRACTICE_CARDS} per download</p>
            <ul className="practice-list">
              {prepared.cards.map((card) => <li key={card.cardId}>
                <label className="practice-choice">
                  <input type="checkbox" checked={selected.includes(card.cardId)} disabled={busy || (!selected.includes(card.cardId) && selected.length >= MAX_PRACTICE_CARDS)}
                    onChange={(event) => setSelected((old) => event.target.checked ? [...old, card.cardId] : old.filter((id) => id !== card.cardId))} />
                  <div><strong><Prose compact text={card.prompt} /></strong><span>{card.lesson} · {card.skill}{card.suggested ? " · Suggested" : ""}</span></div>
                </label>
              </li>)}
            </ul>
            <button className="btn btn--primary" disabled={busy || !sync.online || !selected.length} onClick={() => void perform(async () => {
              const cards = prepared.cards.filter((c) => selected.includes(c.cardId)).map(({ cardId, version }) => ({ cardId, version }));
              const download = await api.practiceDownload(prepared.goal, cards, OPEN_TEXT_PRACTICE_V1, true, true);
              await shelf.add(download);
              void navigator.storage?.persist?.().catch(() => {});
              setPrepared(null);
              setOpen(download.id);
            })}>Download selected questions</button>
          </>}
        </section>}
      </>}
    </section>
  </main>;
}

function PracticeCard({ pack, question, busy, perform, onFinished }: {
  pack: SavedPractice; question: PracticeQuestion; busy: boolean;
  perform: (task: () => Promise<unknown>) => Promise<void>; onFinished: () => void;
}) {
  const [text, setText] = useState("");
  const [choices, setChoices] = useState<number[]>([]);
  const [marks, setMarks] = useState<Point[]>([]);
  const [coordinate, setCoordinate] = useState({ x: "", y: "" });
  const progress = pack.progress[question.cardId];
  const id = pack.download.id;
  const locked = Boolean(progress?.upload);
  const saved = progress?.upload?.answer;
  const answerText = saved && "text" in saved ? saved.text : text;
  const shownMarks = saved && "marks" in saved ? saved.marks : marks;
  const shownChoices = saved && "choices" in saved ? saved.choices : choices;
  const multipleChoice = question.kind === "multiple_choice";
  const isChoice = multipleChoice || question.kind === "single_choice";
  const picture = question.diagram;
  const addMark = (point: Point) => setMarks((prior) => prior.length < MAX_PRACTICE_MARKS ? [...prior, point] : prior);

  const diagram = picture && <div className="practice-diagram"
      onClick={question.kind === "diagram_selection" && !locked ? (event) => {
        const box = event.currentTarget.getBoundingClientRect();
        addMark(practicePoint(picture.bounds, (event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height));
      } : undefined}>
      <img src={picture.uri} alt="Frozen diagram for this question" />
      {shownMarks.map((p, i) => <span className="practice-mark" aria-hidden="true" key={i}
        style={{ left: `${100 * (p.x - picture.bounds.x) / picture.bounds.width}%`, top: `${100 * (p.y - picture.bounds.y) / picture.bounds.height}%` }} />)}
    </div>;

  return <article className="practice-card">
    <p className="practice-kicker">{pack.download.questions.length - practiceRemaining(pack).length + 1} of {pack.download.questions.length} · {question.skill}</p>
    <Prose text={question.prompt} />
    {diagram && (question.kind === "diagram_selection" ? diagram : <details>
      <summary>View the saved diagram</summary>
      {diagram}
    </details>)}
    {question.assets.length > 0 && <details>
      <summary>Reference images ({question.assets.length})</summary>
      {question.assets.map((asset) => <figure key={asset.hash}><img src={pack.download.assets[asset.hash]} alt={asset.name} /><figcaption>{asset.name}</figcaption></figure>)}
    </details>}
    {question.kind === "numeric" ? <>
      <label>Your answer{question.unit && ` (${question.unit})`}
        <input value={answerText} maxLength={MAX_PRACTICE_ANSWER} disabled={locked || busy}
          onChange={(event) => setText(event.target.value)} />
      </label>
      <div className="practice-actions">
        <NumericEquation answer={answerText} disabled={locked || busy} maxLength={MAX_PRACTICE_ANSWER} onChange={setText} />
      </div>
    </> : question.kind === "open_text" ? <label>Your answer
      <textarea value={answerText} maxLength={MAX_PRACTICE_ANSWER} rows={4} disabled={locked || busy}
        onChange={(event) => setText(event.target.value)} />
    </label> : isChoice ? <fieldset className="practice-options" disabled={locked || busy}>
      <legend>{multipleChoice ? "Your answer · Select all that apply" : "Your answer"}</legend>
      {questionOptions(question.criteria)?.map((option, index) => <label key={index} className="practice-choice">
        <input type={multipleChoice ? "checkbox" : "radio"} name="practice-answer" checked={shownChoices.includes(index)}
          onChange={(event) => {
            const checked = event.currentTarget.checked;
            setChoices((prior) => !multipleChoice ? [index]
              : checked ? [...prior, index].sort((a, b) => a - b) : prior.filter((choice) => choice !== index));
          }} />
        <Prose compact text={option} />
      </label>)}
    </fieldset> : <div>
      <p>{shownMarks.length} {shownMarks.length === 1 ? "candidate mark" : "candidate marks"}{!locked && " · Select positions on the diagram."}</p>
      {!locked && <form className="practice-actions" onSubmit={(event) => {
        event.preventDefault();
        addMark({ x: Number(coordinate.x), y: Number(coordinate.y) });
        setCoordinate({ x: "", y: "" });
      }}>
        <label>X<input type="number" required step="any" min={-WORLD_LIMIT} max={WORLD_LIMIT} value={coordinate.x} onChange={(event) => setCoordinate({ ...coordinate, x: event.target.value })} /></label>
        <label>Y<input type="number" required step="any" min={-WORLD_LIMIT} max={WORLD_LIMIT} value={coordinate.y} onChange={(event) => setCoordinate({ ...coordinate, y: event.target.value })} /></label>
        <button className="btn btn--secondary" disabled={marks.length >= MAX_PRACTICE_MARKS}>Add mark</button>
        <button className="btn btn--secondary" type="button" disabled={!marks.length} onClick={() => setMarks((p) => p.slice(0, -1))}>Undo mark</button>
      </form>}
    </div>}
    {progress?.revealed && question.explanation !== null && <section className="practice-explanation"><h4>Explanation</h4><Prose text={question.explanation} /></section>}
    {progress?.upload && <p role="status">Answer saved on this device. {REVEAL_ORDER_LABEL[progress.upload.revealOrder]}.</p>}
    <div className="practice-actions">
      {!progress?.revealed && question.explanation !== null && <button className="btn btn--secondary" disabled={busy}
        onClick={() => void perform(() => shelf.reveal(id, question.cardId))}>Reveal explanation</button>}
      {locked ? <button className="btn btn--primary" disabled={busy} onClick={() => void perform(async () => {
        await shelf.finish(id, question.cardId);
        onFinished();
      })}>{practiceRemaining(pack).length > 1 ? "Next question" : "Finish practice"}</button> :
        <button className="btn btn--primary" disabled={busy || (isChoice && !choices.length)}
          onClick={() => void perform(() => shelf.answer(id, question, newCommandId(),
            question.kind === "diagram_selection" ? { marks }
              : isChoice ? { choices } : { text }))}>Save answer</button>}
    </div>
  </article>;
}
