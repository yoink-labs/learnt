import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { activeTurn, timeline, type TimelineItem } from "@learnt/protocol";
import { api, HttpError, newCommandId } from "../api.ts";
import { useLesson } from "../useLesson.ts";
import { ClassroomIcon, HomeIcon, NotebookIcon } from "./icons.tsx";
import { SplitPane } from "./SplitPane.tsx";

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function Item({ item }: { item: TimelineItem }) {
  if (item.kind === "message") {
    const m = item.message;
    return m.author === "learner" ? (
      <div className="msg msg--learner">
        <div className="msg__head">
          <span className="msg__who">You</span>
          <span className="msg__time">{time(m.createdAt)}</span>
        </div>
        <div className="msg__bubble">{m.text}</div>
      </div>
    ) : (
      <div className="msg msg--tutor" data-testid="tutor-message">
        <div className="msg__head">
          <span className="badge badge--tutor">Tutor</span>
          <span className="msg__time">{time(m.createdAt)}</span>
        </div>
        <div className="msg__text">{m.text}</div>
      </div>
    );
  }
  if (item.kind === "provisional") {
    return (
      <div className="msg msg--tutor msg--provisional" aria-live="polite" data-testid="provisional">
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
  const failed = item.turn.status === "failed";
  return (
    <div className={`turn-status${failed ? " turn-status--failed" : ""}`} role="status">
      {failed ? "The tutor couldn't reply to this message." : "Interrupted — the tutor stopped before finishing."}
    </div>
  );
}

interface Pending {
  commandId: string;
  text: string;
}

export function Classroom({ lessonId, demo }: { lessonId: string; demo: boolean }) {
  const { state, error, connection } = useLesson(lessonId);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);

  const items = state ? timeline(state) : [];
  const streaming = state ? activeTurn(state) : null;
  const lastText = items.at(-1);
  const scrollKey = `${items.length}:${lastText?.kind === "provisional" ? lastText.text.length : 0}`;

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [scrollKey]);

  useEffect(() => {
    document.title = state ? `${state.title} · learnt` : "learnt";
  }, [state?.title]);

  /** Send (or retry with the same command ID, so the host applies it once). */
  const submit = async (p: Pending) => {
    if (sending) return;
    setSending(true);
    setPending(p);
    setSendError(null);
    try {
      await api.command(lessonId, { commandId: p.commandId, kind: "message.send", text: p.text });
      setPending(null);
      setDraft((d) => (d.trim() === p.text ? "" : d));
    } catch (err) {
      const e = err as HttpError;
      setSendError(e.code === "turn_in_progress" ? "The tutor is still replying. Stop it or wait." : e.message);
      if (e.status >= 400 && e.status < 500) setPending(null); // rejected: keep the draft, new ID next time
    } finally {
      setSending(false);
    }
  };

  const onSend = (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || sending || streaming) return;
    const cmdId = pending && pending.text === text ? pending.commandId : newCommandId();
    void submit({ commandId: cmdId, text });
  };

  const onStop = () => {
    if (!streaming) return;
    api
      .command(lessonId, { commandId: newCommandId(), kind: "turn.cancel", turnId: streaming.id })
      .catch((err: Error) => setSendError(err.message));
  };

  const chat = (
    <section className="chat" aria-label="Conversation">
      <div
        className="chat__scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {error && <div className="turn-status turn-status--failed">{error}</div>}
        {!state && !error && <div className="empty">Loading lesson…</div>}
        {state && items.length === 0 && <div className="empty">Ask anything to begin.</div>}
        {items.map((item) => (
          <Item key={item.kind === "message" ? item.message.id : `${item.kind}-${item.kind === "status" ? item.turn.id : item.turnId}`} item={item} />
        ))}
      </div>
      <form className="composer" onSubmit={onSend}>
        <textarea
          className="composer__input"
          rows={2}
          value={draft}
          placeholder="Ask a follow-up…"
          aria-label="Message"
          onChange={(e) => {
            const val = e.target.value;
            setDraft(val);
            if (pending && val.trim() !== pending.text) setPending(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) onSend(e);
          }}
        />
        <div className="composer__bar">
          <span className="composer__hint" role={sendError ? "alert" : undefined}>
            {sendError ? (
              <>
                {sendError}
                {pending && !sending && (
                  <button type="button" className="link-btn" onClick={() => void submit(pending)}>
                    Retry
                  </button>
                )}
              </>
            ) : connection === "reconnecting" ? (
              "Reconnecting…"
            ) : streaming ? (
              "Tutor is replying"
            ) : (
              "Enter to send · Shift+Enter for a new line"
            )}
          </span>
          {streaming ? (
            <button type="button" className="btn btn--secondary btn--small" onClick={onStop}>
              Stop
            </button>
          ) : (
            <button type="submit" className="btn btn--primary btn--small" disabled={!draft.trim() || sending}>
              Send
            </button>
          )}
        </div>
      </form>
    </section>
  );

  const canvas = (
    <section className="canvas" aria-label="Canvas">
      <div className="canvas__chip chip">
        <strong>Canvas</strong>
        <span className="meta">· empty</span>
      </div>
      <div className="canvas__zoom chip">100%</div>
      <div className="canvas__empty">
        <p>Nothing on the canvas yet.</p>
        <p className="meta">Diagrams, equations and notes the tutor or you add will stay here.</p>
      </div>
    </section>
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
          <div className="model-chip" title={connection === "live" ? "Connected to the host" : "Connecting to the host"}>
            <span className={`status-dot${connection === "live" ? "" : " status-dot--off"}`} />
            {demo ? (
              <>
                Demo tutor <span className="pill pill--demo">Demo</span>
              </>
            ) : (
              "Tutor"
            )}
          </div>
        </header>
        <SplitPane storageKey={`learnt:split:${lessonId}`} left={chat} right={canvas} />
      </main>
    </div>
  );
}
