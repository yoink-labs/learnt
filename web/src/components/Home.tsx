import { useEffect, useState, type FormEvent } from "react";
import type { Lesson } from "@learnt/protocol";
import { api, newCommandId, relativeTime, titleFromQuestion, type TutorInfo } from "../api.ts";
import { isSendKey, tutorLabel } from "../chat.ts";
import { navigate } from "../router.ts";
import { ClassroomIcon, HomeIcon } from "./icons.tsx";

export function Home({ demo }: { demo: boolean }) {
  const [lessons, setLessons] = useState<Lesson[] | null>(null);
  const [question, setQuestion] = useState("");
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
  }, []);

  const start = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await api.createLesson(titleFromQuestion(text), ids.lesson);
      await api.command(created.lessonId, { commandId: ids.message, kind: "message.send", text });
      setIds({ lesson: newCommandId(), message: newCommandId() });
      navigate(`/lessons/${created.lessonId}`);
    } catch (err) {
      setError(`${(err as Error).message} Your question is still here — try again.`);
    } finally {
      setBusy(false);
    }
  };

  const latest = lessons?.[0];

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
          <a className={`nav-item${latest ? "" : " nav-item--disabled"}`} href={latest ? `#/lessons/${latest.id}` : undefined}>
            <ClassroomIcon /> Classroom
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

      <main className="home">
        <header className="topbar">
          <span className="crumb crumb--current">Home</span>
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

          {latest && (
            <section className="section">
              <div className="section__head">
                <h2 className="section__title">Continue</h2>
              </div>
              <div className="continue-card">
                <div className="continue-card__thumb" aria-hidden="true">
                  <span className="chip chip--small">Canvas · empty</span>
                </div>
                <div className="continue-card__body">
                  <div className="meta">
                    {demo ? "Demo lesson" : "Curiosity lesson"} · Last activity {relativeTime(latest.updatedAt)}
                  </div>
                  <h3 className="continue-card__title">{latest.title}</h3>
                  <div className="continue-card__actions">
                    <button className="btn btn--primary" onClick={() => navigate(`/lessons/${latest.id}`)}>
                      Continue
                    </button>
                  </div>
                </div>
              </div>
            </section>
          )}

          {lessons && lessons.length > 1 && (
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
