import { useEffect, useState, type FormEvent } from "react";
import { layoutObjects, visibleObjects, type Lesson } from "@learnt/protocol";
import { EquationSearch } from "../math/EquationSearch.tsx";
import { api, assetUrl, newCommandId, relativeTime, startLesson, type TutorInfo } from "../api.ts";
import { isSendKey, tutorLabel } from "../chat.ts";
import { navigate } from "../router.ts";
import { continueCard, type ContinueCard } from "../resume.ts";
import { CLIENT_ID } from "../useResume.ts";
import { HomeStudy } from "./StudyPlan.tsx";
import { BankIcon, ClassroomIcon, HomeIcon, SearchIcon, StudyIcon } from "./icons.tsx";
import { LibrarySearch } from "../search/LibrarySearch.tsx";

import { useCanvas } from "../canvas/useCanvas.ts";

function CanvasThumbnail({ lessonId }: { lessonId: string }) {
  const { state } = useCanvas(lessonId);
  const objects = layoutObjects(visibleObjects(state));
  if (!objects.length) return <span className="chip chip--small">Canvas</span>;
  const x = Math.min(...objects.map(o => o.x)) - 8;
  const y = Math.min(...objects.map(o => o.y)) - 8;
  const width = Math.max(...objects.map(o => o.x + o.width)) - x + 8;
  const height = Math.max(...objects.map(o => o.y + o.height)) - y + 8;
  return (
    <svg width="100%" height="120" viewBox={`${x} ${y} ${width} ${height}`}>
      {objects.map(o => (
        <g key={o.id} fill="var(--bg-surface)" stroke="currentColor">
          {o.kind === "image" && o.assetHash
            ? <image href={assetUrl(o.assetHash)} x={o.x} y={o.y} width={o.width} height={o.height} />
            : o.kind === "ellipse"
            ? <ellipse cx={o.x + o.width / 2} cy={o.y + o.height / 2} rx={o.width / 2} ry={o.height / 2} />
            : <rect x={o.x} y={o.y} width={o.width} height={o.height} rx="6" />}
          <svg x={o.x} y={o.y} width={o.width} height={o.height}>
            <text x="5" y="18" fill="currentColor" stroke="none">{o.text}</text>
          </svg>
        </g>
      ))}
    </svg>
  );
}

const HOME_DRAFT = "learnt:draft:home";

function readHomeDraft(): string {
  try {
    return localStorage.getItem(HOME_DRAFT) ?? "";
  } catch {
    return "";
  }
}

function writeHomeDraft(text: string): void {
  try {
    if (text) localStorage.setItem(HOME_DRAFT, text);
    else localStorage.removeItem(HOME_DRAFT);
  } catch {
    // Not fatal: the question just won't survive a closed tab.
  }
}

export function Home({ demo }: { demo: boolean }) {
  const [searching, setSearching] = useState(false);
  const [lessons, setLessons] = useState<Lesson[] | null>(null);
  const [resume, setResume] = useState<ContinueCard | null>(null);
  // A question typed here survives a closed tab too (it has no lesson yet, so it stays in this browser).
  const [question, setQuestionState] = useState(readHomeDraft);
  const setQuestion = (text: string) => {
    setQuestionState(text);
    writeHomeDraft(text);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Stable IDs per attempt so a retried start never creates two lessons or two messages.
  const [ids, setIds] = useState(() => ({ lesson: newCommandId(), message: newCommandId() }));

  const [tutor, setTutor] = useState<TutorInfo | null>(null);

  // Show the configured provider and model before the first live turn.
  useEffect(() => {
    api.tutor().then(setTutor, () => {});
  }, []);

  useEffect(() => {
    api
      .lessons()
      .then((r) => setLessons(r.lessons))
      .catch((e: Error) => setError(e.message));
    api.continuePreview(CLIENT_ID).then((p) => setResume(continueCard(p)), () => {});
  }, []);

  const start = async (e?: FormEvent, asked?: string) => {
    e?.preventDefault();
    const text = (asked ?? question).trim();
    if (!text || busy) return;
    const attempt = asked !== undefined && text !== question.trim()
      ? { lesson: newCommandId(), message: newCommandId() }
      : ids;
    setBusy(true);
    setError(null);
    try {
      const lessonId = await startLesson(text, attempt);
      if (readHomeDraft().trim() === text) setQuestion("");
      setIds({ lesson: newCommandId(), message: newCommandId() });
      navigate(`/lessons/${lessonId}`);
    } catch (err) {
      // A search asked as a question stays in the question box too, ready to retry.
      if (asked !== undefined) {
        setQuestion(text);
        setIds(attempt);
      }
      setError(`${(err as Error).message} Your question is still here — try again.`);
    } finally {
      setBusy(false);
    }
  };

  const latest = lessons?.[0];
  const classroomId = resume?.lessonId ?? latest?.id;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar__brand">
          <span className="brand-dot">l</span>
          <span>learnt</span>
        </div>
        <nav className="sidebar__nav">
          <a className="nav-item nav-item--active" href="#/">
            <HomeIcon /> Home
          </a>
          <a className={`nav-item${classroomId ? "" : " nav-item--disabled"}`} href={classroomId ? `#/lessons/${classroomId}` : undefined}>
            <ClassroomIcon /> Classroom
          </a>
          <a className="nav-item" href="#/study"><StudyIcon /> Study plan</a>
          <a className="nav-item" href="#/library" data-testid="nav-search">
            <SearchIcon /> Search library
          </a>
          <a className="nav-item" href="#/bank" data-testid="nav-bank">
            <BankIcon /> Question bank
          </a>
        </nav>
        {lessons && lessons.length > 0 && (
          <>
            <div className="sidebar__label">Recent lessons</div>
            <nav className="sidebar__nav">
              {lessons.slice(0, 8).map((l) => (
                <a key={l.id} className="nav-item nav-item--plain" href={`#/lessons/${l.id}`} title={l.title}>
                  {l.title}
                </a>
              ))}
            </nav>
          </>
        )}
        <div className="sidebar__footer">
          <span className="status-dot" /> Mac host · local library{demo && <span className="pill pill--demo">Demo</span>}
        </div>
      </aside>

      {searching && <EquationSearch onClose={() => setSearching(false)} onSelect={(match) => {
        const query = new URLSearchParams({ [match.kind === "canvas" ? "object" : match.kind]: match.id });
        navigate("/lessons/" + encodeURIComponent(match.lessonId) + "?" + query);
      }} />}
      <main className="home">
        <header className="topbar">
          <span className="crumb crumb--current">Home</span>
          <button className="btn btn--secondary btn--small" type="button" onClick={() => setSearching(true)}>Find equation</button>
        </header>
        <div className="home__body">
          <h1 className="home__title">What are you curious about?</h1>
          <form className="ask" onSubmit={start}>
            <textarea
              className="ask__input"
              autoFocus
              rows={2}
              placeholder="Ask a question, paste a passage, or enter a topic to start a lesson…"
              value={question}
              onChange={(e) => {
                setQuestion(e.target.value);
                setIds({ lesson: newCommandId(), message: newCommandId() });
              }}
              onKeyDown={(e) => {
                if (isSendKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) void start(e);
              }}
              aria-label="Your question"
            />
            <div className="ask__bar">
              {error ? (
                <span className="form-error" role="alert">{error}</span>
              ) : (
                <span className="meta" data-testid="home-tutor" title={tutor?.readiness.detail ?? undefined}>
                  {tutor
                    ? tutor.readiness.ready
                      ? `Tutor: ${tutorLabel({ demo, model: tutor.readiness.model, provider: tutor.readiness.provider })}${!demo && tutor.readiness.provider ? ` · ${tutor.readiness.provider} on this Mac` : ""}`
                      : `Tutor not ready: ${tutor.readiness.detail ?? "unknown reason"}`
                    : ""}
                </span>
              )}
              <button className="btn btn--primary" type="submit" disabled={!question.trim() || busy}>
                {busy ? "Starting…" : "Start lesson"}
              </button>
            </div>
          </form>

          {resume && (
            <section className="section" data-testid="continue">
              <div className="section__head">
                <h2 className="section__title">Continue</h2>
                <span className="meta">Reopens where you were reading, with your unsent draft</span>
              </div>
              <div className="continue-card">
                <div className="continue-card__thumb" aria-hidden="true">
                  <CanvasThumbnail key={resume.lessonId} lessonId={resume.lessonId} />
                </div>
                <div className="continue-card__body">
                  <div>
                    <div className="meta">
                      {demo ? "Demo lesson" : "Curiosity lesson"}
                      {resume.lastActivityAt && <> · Last activity {relativeTime(resume.lastActivityAt)}</>}
                    </div>
                    <h3 className="continue-card__title">{resume.title}</h3>
                    {resume.asked && (
                      <p className="continue-card__exchange" data-testid="continue-exchange">
                        <span className="continue-card__who">You asked</span> “{resume.asked}”
                        {resume.answer && (
                          <>
                            <br />
                            <span className="continue-card__who">Tutor</span> {resume.answer}
                          </>
                        )}
                      </p>
                    )}
                  </div>
                  <div className="continue-card__foot">
                    <span className="meta continue-card__state">
                      {resume.draft ? (
                        <span data-testid="continue-draft">
                          <span className="dot dot--accent" aria-hidden="true" /> Unsent draft: “{resume.draft}”
                        </span>
                      ) : (
                        resume.note
                      )}
                    </span>
                    <button className="btn btn--primary" data-testid="continue-button" onClick={() => navigate(`/lessons/${resume.lessonId}`)}>
                      Continue
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

          <HomeStudy />

          <section className="section" data-testid="home-search">
            <div className="section__head">
              <h2 className="section__title">Search library</h2>
              <a className="meta" href="#/library">Open Library search →</a>
            </div>
            <div className="home-search">
              <LibrarySearch layout="panel" asking={busy} onAsk={(q) => void start(undefined, q)} />
            </div>
          </section>

          {lessons && lessons.length > 0 && (
            <section className="section">
              <div className="section__head">
                <h2 className="section__title">Lessons</h2>
              </div>
              <ul className="lesson-list">
                {lessons.map((l) => (
                  <li key={l.id}>
                    <a href={`#/lessons/${l.id}`} className="lesson-row">
                      <span className="lesson-row__title">{l.title}</span>
                      <span className="meta">{relativeTime(l.updatedAt)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
