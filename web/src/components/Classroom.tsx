import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { activeTurn, retryableTurn, timeline, tokenizeMath, type EquationMatch, type TimelineItem, type Turn } from "@learnt/protocol";
import { api, HttpError, type TutorInfo } from "../api.ts";
import { CommandIds, composerHint, composerMode, isSendKey, turnNotice, tutorLabel } from "../chat.ts";
import { useLesson } from "../useLesson.ts";
import { anchorScrollTop, captureAnchor, type MessageTop } from "../resume.ts";
import { CLIENT_ID, useResume } from "../useResume.ts";
import { ClassroomIcon, HomeIcon, NotebookIcon } from "./icons.tsx";
import { SplitPane } from "./SplitPane.tsx";
import { CanvasPane } from "../canvas/CanvasPane.tsx";
import { useViewState } from "../canvas/useViewState.ts";
import { EquationEditor } from "../math/EquationEditor.tsx";
import { EquationSearch } from "../math/EquationSearch.tsx";
import { MathText } from "../math/MathText.tsx";
import { delimit, equationAt, mathAnswer } from "../math/source.ts";

const MESSAGE_LIMIT = 20_000;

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
      <div className="msg msg--learner" data-testid="learner-message" data-message-id={m.id} tabIndex={-1}>
        <div className="msg__head">
          <span className="msg__who">{m.purpose === "math_answer" ? "You · Math answer" : "You"}</span>
          <span className="msg__time">{time(m.createdAt)}</span>
        </div>
        <div className="msg__bubble"><MathText text={m.text} copy /></div>
      </div>
    ) : (
      <div className="msg msg--tutor" data-testid="tutor-message" data-message-id={m.id} tabIndex={-1}>
        <div className="msg__head">
          <span className="badge badge--tutor">Tutor</span>
          <span className="msg__time" title={model(m.turnId) ?? undefined}>
            {time(m.createdAt)}
          </span>
        </div>
        <div className="msg__text"><MathText text={m.text} copy /></div>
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
          <MathText text={item.text} provisional />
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
  const [pane, setPane] = useState<"chat" | "canvas">("chat");
  const [editor, setEditor] = useState<ReturnType<typeof equationAt> | null>(null);
  const [searching, setSearching] = useState(false);
  const [canvasTarget, setCanvasTarget] = useState<{ id: string } | null>(null);
  const [answer, setAnswer] = useState(false);
  // The canvas renders its pending question card here, above the composer (as in the classroom mockup).
  const [questionSlot, setQuestionSlot] = useState<HTMLDivElement | null>(null);
  const [sending, setSending] = useState(false);
  /** Text whose send failed on the network: Retry resends it with the same command ID. */
  const [unsent, setUnsent] = useState<{ text: string; answer: boolean } | null>(null);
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

  const sendKey = (text: string, isAnswer: boolean) => `send:${isAnswer}:${text}`;
  const send = async (text: string, isAnswer: boolean) => {
    const key = sendKey(text, isAnswer);
    if (inFlight.current.has(key)) return;
    setSending(true);
    setSendError(null);
    const draftAt = sendVersions.current.get(key) ?? keeper.revision;
    sendVersions.current.set(key, draftAt);
    try {
      const ran = await once(key, (commandId) => api.command(lessonId, { commandId, kind: "message.send", text, ...(isAnswer ? { purpose: "math_answer" } : {}), clientId: CLIENT_ID, draftAt }));
      if (!ran) return;
      setUnsent(null);
      sendVersions.current.delete(key);
      setDraft(keeper.sent(draftAt));
      if (isAnswer) setAnswer(false);
    } catch (err) {
      if ((err as HttpError).status !== 0) sendVersions.current.delete(key);
      setSendError(errorText(err));
      setUnsent((err as HttpError).status === 0 ? { text, answer: isAnswer } : null);
    } finally {
      if (unsent) {
        const oldKey = sendKey(unsent.text, unsent.answer);
        if (oldKey !== key) {
          ids.current.forget(oldKey);
          sendVersions.current.delete(oldKey);
        }
      }
      setSending(false);
    }
  };

  const onSend = (e?: FormEvent) => {
    e?.preventDefault();
    const text = answer && draft.trim() ? mathAnswer(draft) : draft.trim();
    if (mode !== "ready" || !draft.trim()) return;
    if (!text || text.length > MESSAGE_LIMIT) {
      setSendError("Enter one equation as your answer, up to 20,000 characters including delimiters.");
      return;
    }
    // Asking something means following the conversation again, even from a restored earlier position.
    pinned.current = true;
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    void send(text, answer);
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

  function openEditor() {
    const el = input.current;
    if (el) setEditor(equationAt(draft, el.selectionStart, el.selectionEnd));
  }

  function showMatch(match: EquationMatch) {
    setSearching(false);
    if (match.kind === "canvas") {
      setPane("canvas");
      setCanvasTarget({ id: match.id });
    } else {
      setPane("chat");
      requestAnimationFrame(() => {
        const message = scroller.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(match.id)}"]`);
        message?.scrollIntoView({ block: "center" });
        message?.focus({ preventScroll: true });
      });
    }
  }

  const previewText = answer && draft.trim() ? (mathAnswer(draft) || draft) : draft;
  const showPreview = tokenizeMath(previewText, true).some((token) => token.kind === "math");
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
      <div className="question-slot" ref={setQuestionSlot} />
      <div className="composer-wrap">
        <form className={`composer composer--${mode}`} onSubmit={onSend} data-testid="composer" data-mode={mode}>
          <textarea
            ref={input}
            className="composer__input"
            disabled={!restored}
            rows={2}
            maxLength={MESSAGE_LIMIT}
            value={draft}
            placeholder={answer ? "Enter LaTeX or use the equation editor…" : items.length ? "Ask a follow-up…" : "Ask anything to begin…"}
            aria-label={answer ? "Math answer" : "Message"}
            onChange={(e) => updateDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") {
                e.preventDefault();
                openEditor();
                return;
              }
              if (isSendKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) onSend(e);
            }}
          />
          {showPreview && <div className="math-preview"><span className="math-preview__label">Preview</span><MathText text={previewText} provisional /></div>}
          <div className="composer__bar">
            <span className="composer__hint" role={sendError ? "alert" : undefined}>
              {sendError ? (
                <span className="composer__error">
                  {sendError}
                  {unsent && mode === "ready" && (
                    <button type="button" className="link-btn" onClick={() => void send(unsent.text, unsent.answer)}>
                      Retry
                    </button>
                  )}
                </span>
              ) : (
                composerHint(mode, connection)
              )}
            </span>
            <div className="math-composer__actions">
              <button className="btn btn--secondary btn--small" type="button" disabled={!restored} title="Edit the equation at the cursor (Cmd or Ctrl+E)" onClick={openEditor}>Equation</button>
              <button className="btn btn--secondary btn--small" type="button" disabled={!restored || sending} aria-pressed={answer}
                onClick={() => { setAnswer(!answer); input.current?.focus(); }}>{answer ? "Use message" : "Math answer"}</button>
              {streaming ? (
                <button type="button" className="btn btn--secondary btn--small" onClick={onStop} data-testid="stop">
                  <span className="stop-square" aria-hidden="true" /> Stop
                </button>
              ) : (
                <button type="submit" className="btn btn--primary btn--small" disabled={!draft.trim() || mode !== "ready"} data-testid="send">
                  {mode === "sending" ? "Sending…" : answer ? "Submit answer" : "Send"}
                </button>
              )}
            </div>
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
      searchTarget={canvasTarget}
      questionSlot={questionSlot}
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
      <main className={`classroom classroom--${pane}`}>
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
          <button type="button" className="classroom__pane-switch btn btn--secondary btn--small"
            onClick={() => setPane(pane === "chat" ? "canvas" : "chat")}>{pane === "chat" ? "Canvas" : "Chat"}</button>
          <button type="button" className="btn btn--secondary btn--small classroom__find"
            onClick={() => setSearching(true)}>Find equation</button>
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
      {editor && <EquationEditor latex={editor.latex} display={editor.display}
        maxLength={MESSAGE_LIMIT - draft.length + editor.end - editor.start}
        onClose={() => setEditor(null)}
        onSave={(latex, display) => {
          const replacement = delimit(latex, display);
          updateDraft(draft.slice(0, editor.start) + replacement + draft.slice(editor.end));
          setEditor(null);
          requestAnimationFrame(() => {
            input.current?.focus();
            const caret = editor.start + replacement.length;
            input.current?.setSelectionRange(caret, caret);
          });
        }}
      />}
      {searching && <EquationSearch lessonId={lessonId} onClose={() => setSearching(false)} onSelect={showMatch} />}
    </div>
  );
}
