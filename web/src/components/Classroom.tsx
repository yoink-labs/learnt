import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { activeTurn, retryableTurn, timeline, type TimelineItem, type Turn } from "@learnt/protocol";
import { api, HttpError, type TutorInfo } from "../api.ts";
import { CommandIds, composerHint, composerMode, isSendKey, turnNotice, tutorLabel } from "../chat.ts";
import { useLesson } from "../useLesson.ts";
import { anchorScrollTop, captureAnchor, type MessageTop } from "../resume.ts";
import { CLIENT_ID, useResume } from "../useResume.ts";
import { ClassroomIcon, HomeIcon, NotebookIcon } from "./icons.tsx";
import { SplitPane } from "./SplitPane.tsx";
import { CanvasPane } from "../canvas/CanvasPane.tsx";
import { useViewState } from "../canvas/useViewState.ts";

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

interface RetryState {
  busy: boolean;
  error: string | null;
}

function TurnStatus({ turn, retryable, retry, onRetry }: { turn: Turn; retryable: boolean; retry: RetryState; onRetry: () => void }) {
  const notice = turnNotice(turn);
  return (
    <div className={`turn-status turn-status--${notice.tone}`} role="status" data-testid="turn-status" data-reason={turn.reason ?? turn.error?.code ?? ""}>
      <div className="turn-status__title">{notice.title}</div>
      <div className="turn-status__detail">
        {notice.detail && <span>{notice.detail} </span>}
        <span>Your message is saved.</span>
      </div>
      {retryable && notice.recovery !== "none" && (
        <div className="turn-status__actions">
          <button type="button" className="btn btn--secondary btn--small" disabled={retry.busy} onClick={onRetry} data-testid="retry">
            {retry.busy ? "Retrying…" : "Retry"}
          </button>
          {retry.error && <span className="turn-status__error" role="alert">{retry.error}</span>}
        </div>
      )}
    </div>
  );
}

function Item({ item, model }: { item: TimelineItem; model: (turnId: string) => string | null }) {
  if (item.kind === "message") {
    const m = item.message;
    return m.author === "learner" ? (
      <div className="msg msg--learner" data-testid="learner-message" data-message-id={m.id}>
        <div className="msg__head">
          <span className="msg__who">You</span>
          <span className="msg__time">{time(m.createdAt)}</span>
        </div>
        <div className="msg__bubble">{m.text}</div>
      </div>
    ) : (
      <div className="msg msg--tutor" data-testid="tutor-message" data-message-id={m.id}>
        <div className="msg__head">
          <span className="badge badge--tutor">Tutor</span>
          <span className="msg__time" title={model(m.turnId) ?? undefined}>
            {time(m.createdAt)}
          </span>
        </div>
        <div className="msg__text">{m.text}</div>
      </div>
    );
  }
  if (item.kind === "provisional") {
    return (
      <div className="msg msg--tutor msg--provisional" data-testid="provisional" aria-busy="true">
        <div className="msg__head">
          <span className="badge badge--tutor">Tutor</span>
          <span className="msg__time">Replying…</span>
        </div>
        <div className="msg__text">
          {item.text}
          <span className="caret" aria-hidden="true" />
        </div>
      </div>
    );
  }
  return null; // status items render through TurnStatus
}

function errorText(err: unknown): string {
  const e = err as HttpError;
  if (e.code === "network") return "Couldn't reach learnt. Nothing was lost.";
  return e.message || "Something went wrong.";
}

export function Classroom({ lessonId, demo }: { lessonId: string; demo: boolean }) {
  const { state, error, connection } = useLesson(lessonId);
  const view = useViewState(lessonId);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  /** Text whose send failed on the network: Retry resends it with the same command ID. */
  const [unsent, setUnsent] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [retry, setRetry] = useState<RetryState>({ busy: false, error: null });
  const [tutor, setTutor] = useState<TutorInfo | null>(null);
  const ids = useRef(new CommandIds());
  const inFlight = useRef(new Set<string>());
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const pinned = useRef(true);
  const { restored, keeper, noteAnchor } = useResume(lessonId);
  /** The saved reading position has been applied; from now on scrolling is recorded. */
  const placed = useRef(false);
  const sendVersions = useRef(new Map<string, number>());
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== keeper.key) return;
      const shared = keeper.sharedDraft();
      if (shared !== undefined) setDraft(shared);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [keeper]);
  useEffect(() => {
    if (connection === "live") void keeper.flush();
  }, [connection, keeper]);

  const typed = useRef(false);

  const updateDraft = (text: string) => {
    typed.current = true;
    setDraft(text);
    keeper.change(text);
  };

  // Recover the saved draft, unless the learner already started typing in this view.
  useEffect(() => {
    if (restored && !typed.current) setDraft(restored.draft);
  }, [restored]);

  const messageTops = (): MessageTop[] => {
    const el = scroller.current;
    if (!el) return [];
    const base = el.getBoundingClientRect().top - el.scrollTop;
    return Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]"), (m) => ({
      id: m.dataset.messageId!,
      top: m.getBoundingClientRect().top - base,
    }));
  };

  const items = state ? timeline(state) : [];
  const streaming = state ? activeTurn(state) : null;
  const retryable = state ? retryableTurn(state) : null;
  const mode = composerMode({ sending, streaming: streaming !== null });
  const lastItem = items.at(-1);
  const scrollKey = `${items.length}:${lastItem?.kind === "provisional" ? lastItem.text.length : 0}:${lastItem?.kind}`;

  // Reopen at the saved reading position once the lesson, its saved position and the saved
  // pane split (which sets the chat width, and so where each message sits) are all here.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (placed.current || !el || !state || !restored || !view.restored) return;
    el.scrollTop = anchorScrollTop(restored.anchor, el, messageTops());
    pinned.current = !restored.anchor || restored.anchor.atEnd;
    placed.current = true;
  }, [state !== null, restored, view.restored]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && placed.current && pinned.current) el.scrollTop = el.scrollHeight;
  }, [scrollKey]);

  useEffect(() => {
    document.title = state ? `${state.title} · learnt` : "learnt";
  }, [state?.title]);

  // Show the configured provider and model before the first live turn.
  useEffect(() => {
    let live = true;
    api.tutor().then((t) => live && setTutor(t), () => {});
    return () => {
      live = false;
    };
  }, []);

  /** Run one learner intent at most once at a time, under a stable command ID. Returns false if already in flight. */
  const once = async (key: string, run: (commandId: string) => Promise<unknown>): Promise<boolean> => {
    if (inFlight.current.has(key)) return false;
    inFlight.current.add(key);
    try {
      await run(ids.current.for(key));
      ids.current.forget(key);
      return true;
    } catch (err) {
      // A rejection is final: the next attempt is a new intent. A network failure may have
      // reached the host, so the next attempt reuses the ID and the host applies it once.
      if ((err as HttpError).status !== 0) ids.current.forget(key);
      throw err;
    } finally {
      inFlight.current.delete(key);
    }
  };

  const send = async (text: string) => {
    const key = `send:${text}`;
    if (inFlight.current.has(key)) return;
    setSending(true);
    setSendError(null);
    const draftAt = sendVersions.current.get(key) ?? keeper.revision;
    sendVersions.current.set(key, draftAt);
    try {
      const ran = await once(key, (commandId) => api.command(lessonId, { commandId, kind: "message.send", text, clientId: CLIENT_ID, draftAt }));
      if (!ran) return;
      setUnsent(null);
      sendVersions.current.delete(key);
      setDraft(keeper.sent(draftAt));
    } catch (err) {
      if ((err as HttpError).status !== 0) sendVersions.current.delete(key);
      setSendError(errorText(err));
      setUnsent((err as HttpError).status === 0 ? text : null);
    } finally {
      if (unsent && unsent !== text) {
        ids.current.forget(`send:${unsent}`);
        sendVersions.current.delete(`send:${unsent}`);
      }
      setSending(false);
    }
  };

  const onSend = (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || mode !== "ready") return;
    // Asking something means following the conversation again, even from a restored earlier position.
    pinned.current = true;
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    void send(text);
  };

  const onStop = () => {
    if (!streaming) return;
    once(`stop:${streaming.id}`, (commandId) => api.command(lessonId, { commandId, kind: "turn.cancel", turnId: streaming.id })).catch(
      (err: unknown) => setSendError(errorText(err)),
    );
  };

  const onRetry = (turn: Turn) => {
    const key = `retry:${turn.id}`;
    if (inFlight.current.has(key)) return;
    setRetry({ busy: true, error: null });
    once(key, (commandId) => api.command(lessonId, { commandId, kind: "turn.retry", turnId: turn.id }))
      .then((ran) => {
        if (ran) setRetry({ busy: false, error: null });
      })
      .catch((err: unknown) => setRetry({ busy: false, error: errorText(err) }));
  };

  const label = tutorLabel(tutor ? { demo, model: tutor.readiness.model, provider: tutor.readiness.provider } : demo ? { demo } : null);
  const notReady = tutor && !tutor.readiness.ready;
  const modelOf = (turnId: string) => {
    const t = state?.turns[turnId];
    return t?.model ? `Answered by ${t.model}` : null;
  };

  const chat = (
    <section className="chat" aria-label="Conversation">
      {connection === "reconnecting" && (
        <div className="chat__banner" role="status" data-testid="reconnecting">
          Connection to learnt lost — reconnecting to check the latest reply.
        </div>
      )}
      <div
        className="chat__scroll"
        ref={scroller}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          if (placed.current) noteAnchor(captureAnchor(el, messageTops()));
        }}
      >
        {error && <div className="turn-status turn-status--failed">{error}</div>}
        {!state && !error && <div className="empty">Loading lesson…</div>}
        {state && items.length === 0 && (
          <div className="tutor-intro" data-testid="tutor-intro">
            <div>
              Your tutor is <strong>{label}</strong>
              {tutor?.readiness.provider && !demo ? <> via {tutor.readiness.provider} on this Mac</> : null}.
            </div>
            <div className="meta">
              {demo
                ? "Demo replies are written locally; no model is called."
                : "Your questions and this lesson's conversation are sent to it. Nothing from other lessons, and no files or keys."}
            </div>
          </div>
        )}
        {notReady && (
          <div className="turn-status turn-status--failed" role="alert">
            The tutor isn't ready: {tutor.readiness.detail ?? "unknown reason"}. Your draft stays here.
          </div>
        )}
        {items.map((item) =>
          item.kind === "status" ? (
            <TurnStatus
              key={`status-${item.turn.id}`}
              turn={item.turn}
              retryable={retryable?.id === item.turn.id}
              retry={retry}
              onRetry={() => onRetry(item.turn)}
            />
          ) : (
            <Item key={item.kind === "message" ? item.message.id : `provisional-${item.turnId}`} item={item} model={modelOf} />
          ),
        )}
      </div>
      <div className="composer-wrap">
        <form className={`composer composer--${mode}`} onSubmit={onSend} data-testid="composer" data-mode={mode}>
          <textarea
            ref={input}
            className="composer__input"
            disabled={!restored}
            rows={2}
            value={draft}
            placeholder={items.length ? "Ask a follow-up…" : "Ask anything to begin…"}
            aria-label="Message"
            onChange={(e) => updateDraft(e.target.value)}
            onKeyDown={(e) => {
              if (isSendKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) onSend(e);
            }}
          />
          <div className="composer__bar">
            <span className="composer__hint" role={sendError ? "alert" : undefined}>
              {sendError ? (
                <span className="composer__error">
                  {sendError}
                  {unsent && mode === "ready" && (
                    <button type="button" className="link-btn" onClick={() => void send(unsent)}>
                      Retry
                    </button>
                  )}
                </span>
              ) : (
                composerHint(mode, connection)
              )}
            </span>
            {streaming ? (
              <button type="button" className="btn btn--secondary btn--small" onClick={onStop} data-testid="stop">
                <span className="stop-square" aria-hidden="true" /> Stop
              </button>
            ) : (
              <button type="submit" className="btn btn--primary btn--small" disabled={!draft.trim() || mode !== "ready"} data-testid="send">
                {mode === "sending" ? "Sending…" : "Send"}
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  );

  const canvas = (
    <CanvasPane
      lessonId={lessonId}
      viewport={view.view.viewport}
      selectedObjectId={view.view.selectedObjectId}
      onViewport={view.setViewport}
      onSelect={view.setSelected}
    />
  );

  return (
    <div className="app-shell app-shell--rail">
      <nav className="rail" aria-label="Main">
        <a className="brand-dot" href="#/" title="learnt home">
          l
        </a>
        <a className="rail__item" href="#/" title="Home" aria-label="Home">
          <HomeIcon />
        </a>
        <span className="rail__item rail__item--active" title="Classroom" aria-current="page">
          <ClassroomIcon />
        </span>
      </nav>
      <main className="classroom">
        <header className="topbar">
          <nav className="crumbs" aria-label="Breadcrumb">
            <a className="crumb" href="#/">
              Library
            </a>
            <span className="crumb-sep">/</span>
            <span className="crumb crumb--current">{state?.title ?? "…"}</span>
          </nav>
          <div className="segmented" role="tablist">
            <span className="segmented__item segmented__item--active" role="tab" aria-selected="true">
              Canvas
            </span>
            <span className="segmented__item segmented__item--disabled" role="tab" aria-selected="false" aria-disabled="true" title="Notebook arrives later">
              <NotebookIcon /> Notebook
            </span>
          </div>
          <div
            className="model-chip"
            data-testid="model-chip"
            title={[connection === "live" ? "Connected to learnt" : "Connecting to learnt", tutor?.readiness.detail].filter(Boolean).join(" · ")}
          >
            <span className={`status-dot${connection === "live" && !notReady ? "" : " status-dot--off"}`} />
            <strong>{label}</strong>
            {demo ? <span className="pill pill--demo">Demo</span> : tutor?.readiness.provider ? <span className="meta">· {tutor.readiness.provider}</span> : null}
          </div>
        </header>
        <SplitPane storageKey={`learnt:split:${lessonId}`} left={chat} right={canvas} value={view.view.split} onChange={view.setSplit} />
      </main>
    </div>
  );
}
