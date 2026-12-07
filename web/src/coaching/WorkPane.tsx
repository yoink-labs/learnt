import { Prose } from "../markdown/Prose.tsx";
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import {
  LABEL_MAX, type CanvasObject, type CoachingCommand, type CoachingNote,
  type CoachingResult, type CoachingState, type Question, type SelectionAttachment, type WorkMode,
} from "@learnt/protocol";
import { api, type HttpError } from "../api.ts";
import { canvasApi } from "../canvas/canvasApi.ts";
import { errorText, Intents } from "../chat.ts";
import { CodeRuns } from "./CodeRuns.tsx";
import { preserveWorkSelection } from "./selection.ts";
import "./work.css";

type Intent<T> = T extends unknown ? Omit<T, "commandId"> : never;
type WorkIntent = Intent<CoachingCommand>;

interface Props {
  lessonId: string;
  coaching?: CoachingState;
  draft?: CanvasObject;
  connected: boolean;
  replying: boolean;
  onDiscuss(attachment: SelectionAttachment): void;
}

export function WorkPane({ lessonId, coaching, draft, connected, replying, onDiscuss }: Props) {
  const intents = useRef(new Intents());
  const [error, setError] = useState("");
  const [action, setAction] = useState<string | null>(null);

  const run = async (key: string, command: WorkIntent) => {
    if (intents.current.busy(key)) return false;
    setAction(key);
    setError("");
    try {
      return await intents.current.once(key, (commandId) => api.command<CoachingResult>(lessonId, { commandId, ...command }));
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setAction(null);
    }
  };

  const reply = async (note: CoachingNote, text: string) => {
    const key = `reply:${note.id}:${text}`;
    if (intents.current.busy(key)) return false;
    setAction(key);
    setError("");
    try {
      return await intents.current.once(key, (commandId) => api.command(lessonId, {
        commandId, kind: "message.send", text, coachingNoteId: note.id,
      }));
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setAction(null);
    }
  };

  return (
    <section className="work" aria-label="Independent work">
      {error && <p className="work__error" role="alert">{error}</p>}
      {coaching && draft ? (
        <DraftEditor key={draft.id} {...{ lessonId, coaching, draft, connected, replying, run, reply, action, onDiscuss }} />
      ) : (
        <StartWork lessonId={lessonId} disabled={!connected || action !== null} start={(command) => void run(JSON.stringify(command), command)} />
      )}
    </section>
  );
}

function StartWork({ lessonId, start, disabled }: {
  lessonId: string;
  start(command: Extract<WorkIntent, { kind: "coaching.start" }>): void;
  disabled: boolean;
}) {
  const [mode, setMode] = useState<WorkMode>("writing");
  const [objective, setObjective] = useState("");
  const [allowPause, setAllowPause] = useState(false);
  const [requiresPrediction, setRequiresPrediction] = useState(false);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [questionId, setQuestionId] = useState("");
  useEffect(() => {
    let active = true;
    void canvasApi.questions(lessonId).then((data) => {
      if (active) setQuestions(data.questions.map(({ question }) => question));
    }, () => {});
    return () => { active = false; };
  }, [lessonId]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const question = questions.find((q) => q.id === questionId);
    if (objective.trim()) start({
      kind: "coaching.start", mode, objective: objective.trim(), allowPause,
      ...(mode === "code" && requiresPrediction && { requiresPrediction: true }),
      ...(question && { question: { id: question.id, version: question.version } }),
    });
  };

  return (
    <form className="work__setup" onSubmit={submit}>
      <h2>Independent work</h2>
      <p>Watch along lets the tutor comment on your draft when you pause.</p>
      <fieldset>
        <legend>Practice</legend>
        <label><input type="radio" name="work-mode" checked={mode === "writing"} onChange={() => setMode("writing")} /> Writing</label>
        <label><input type="radio" name="work-mode" checked={mode === "code"} onChange={() => setMode("code")} /> Code</label>
      </fieldset>
      <label className="work__field">Learning objective
        <input value={objective} maxLength={160} onChange={(e) => setObjective(e.target.value)}
          placeholder={mode === "writing" ? "e.g. Support an argument with evidence" : "e.g. Reason about loop boundaries"} required />
      </label>
      {questions.length > 0 && <label className="work__field">Link to a question
        <select value={questionId} onChange={(e) => setQuestionId(e.target.value)}>
          <option value="">Independent practice</option>
          {questions.map((q) => <option key={q.id} value={q.id}>{q.skill.label}</option>)}
        </select>
      </label>}
      {mode === "code" && <label className="work__check">
        <input type="checkbox" checked={requiresPrediction} onChange={(e) => setRequiresPrediction(e.target.checked)} /> Require an output prediction before each run
      </label>}
      <label className="work__check"><input type="checkbox" checked={allowPause} onChange={(e) => setAllowPause(e.target.checked)} /> Allow hard pauses</label>
      <button className="btn btn--primary" disabled={disabled || !objective.trim()}>Start Watch along</button>
    </form>
  );
}

interface LocalDraft { revision: number; text: string }
function cachedDraft(key: string): LocalDraft | null {
  try {
    const draft = JSON.parse(sessionStorage.getItem(key) ?? "null") as LocalDraft | null;
    return draft && Number.isSafeInteger(draft.revision) && typeof draft.text === "string" ? draft : null;
  } catch { return null; }
}

function DraftEditor({ lessonId, coaching, draft, connected, replying, run, reply, action, onDiscuss }: {
  lessonId: string;
  coaching: CoachingState;
  draft: CanvasObject;
  connected: boolean;
  replying: boolean;
  onDiscuss: Props["onDiscuss"];
  run(key: string, command: WorkIntent): Promise<boolean>;
  reply(note: CoachingNote, text: string): Promise<boolean>;
  action: string | null;
}) {
  const cacheKey = `learnt:work:${lessonId}:${draft.id}`;
  const [pending, setPending] = useState(() => cachedDraft(cacheKey));
  const [base, setBase] = useState(draft);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [composing, setComposing] = useState(false);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [explanation, setExplanation] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const intents = useRef(new Intents());
  const editing = useRef<LocalDraft | null>(null);
  const cursor = useRef({ start: 0, end: 0, direction: "none" as "forward" | "backward" | "none" });
  const display = pending?.text ?? (draft.revision >= base.revision ? draft.text : base.text);
  const previousDisplay = useRef(display);
  const note = coaching.note;
  const paused = note?.kind === "pause";
  const saved = draft.revision >= base.revision ? draft : base;
  const conflict = !!pending && pending.revision < saved.revision && pending.text !== saved.text
    && !(editing.current && editing.current.text === saved.text && editing.current.revision + 1 === saved.revision);
  const disabled = !connected || action !== null;
  const anchor = note?.anchor;
  const canSelectAnchor = anchor && display.slice(anchor.start, anchor.end) === anchor.quote;

  const updatePending = (update: (pending: LocalDraft | null) => LocalDraft | null) => {
    setPending((current) => {
      const next = update(current);
      try {
        if (next) sessionStorage.setItem(cacheKey, JSON.stringify(next));
        else sessionStorage.removeItem(cacheKey);
      } catch { /* The in-memory draft still works when storage is disabled. */ }
      return next;
    });
  };

  useEffect(() => {
    updatePending((local) => local?.text === saved.text ? null : local);
  }, [saved.revision]);

  const save = async (local: LocalDraft) => {
    const key = JSON.stringify(local);
    if (editing.current) return;
    editing.current = local;
    setSaving(true);
    setSaveError("");
    try {
      await intents.current.once(key, async (commandId) => {
        const { result } = await api.command<CoachingResult>(lessonId, {
          kind: "coaching.edit", commandId, text: local.text, expectedRevision: local.revision,
        });
        setBase(result.draft);
        updatePending((current) => {
          if (!current || current.revision !== local.revision) return current;
          return current.text === local.text ? null : { ...current, revision: result.draft.revision };
        });
      });
    } catch (err) {
      if ((err as HttpError).code !== "work_paused") setSaveError(errorText(err));
    } finally {
      editing.current = null;
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!pending || pending.text === saved.text || conflict || paused || !connected || saving || saveError || composing) return;
    const timer = setTimeout(() => void save(pending), 220);
    return () => clearTimeout(timer);
  }, [pending, saved.text, conflict, paused, connected, saving, saveError, composing]);

  useLayoutEffect(() => {
    const previous = previousDisplay.current;
    previousDisplay.current = display;
    if (previous === display || !input.current) return;
    const range = cursor.current;
    const next = preserveWorkSelection(previous, display, range);
    input.current.setSelectionRange(next.start, next.end, range.direction);
    range.start = input.current.selectionStart;
    range.end = input.current.selectionEnd;
  }, [display]);

  const rememberCursor = (el: HTMLTextAreaElement) => {
    cursor.current = { start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection };
  };

  const focusDraft = () => input.current?.focus({ preventScroll: true });
  const clearNote = (kind: "coaching.keep_going" | "coaching.dismiss", id: string) => {
    void run(`${kind}:${id}`, { kind, noteId: id }).then((ok) => {
      if (ok) { setReplyTo(null); setExplanation(""); focusDraft(); }
    });
  };
  const sendReply = (event: FormEvent) => {
    event.preventDefault();
    if (!note || !explanation.trim() || disabled || replying) return;
    void reply(note, explanation.trim()).then((ok) => {
      if (ok) { setReplyTo(null); setExplanation(""); focusDraft(); }
    });
  };

  return (
    <div className="work__body">
      <header className="work__head">
        <div>
          <div className="work__mode">{coaching.mode === "writing" ? "Writing practice" : "Code practice"}</div>
          <h2>{coaching.objective}</h2>
        </div>
        <button className="btn btn--secondary btn--small" type="button" aria-pressed={coaching.watching} disabled={disabled}
          onClick={() => void run(`watch:${!coaching.watching}:${coaching.allowPause}`, { kind: "coaching.watch", watching: !coaching.watching, allowPause: coaching.allowPause })}>
          Watch along {coaching.watching ? "on" : "off"}
        </button>
      </header>
      {coaching.edit && (
        <div className="work__edit" role="status">
          <span className="badge badge--tutor">Tutor edit</span>
          <Prose text={coaching.edit.message} />
          <button className="link-btn" type="button" disabled={disabled || paused || !!pending || saving}
            onClick={() => void run(`undo:${coaching.edit!.id}:${saved.revision}`, { kind: "coaching.undo", editId: coaching.edit!.id, expectedRevision: saved.revision })}>Undo</button>
        </div>
      )}
      <div className="work__paper">
        <div className="work__paper-head">
          <label htmlFor="work-draft">{coaching.mode === "code" ? "Code draft" : "Writing draft"}</label>
          <span className="meta" role="status">{paused ? "Paused" : conflict ? "Review changes" : saving ? "Saving…" : !pending ? "Saved" : !connected ? "Saved in this tab" : ""}</span>
        </div>
        <textarea id="work-draft" ref={input} className={coaching.mode === "code" ? "work__source work__source--code" : "work__source"}
          value={display} maxLength={LABEL_MAX} readOnly={paused} spellCheck={false}
          placeholder={coaching.mode === "code" ? "Start writing your code…" : "Start writing your draft…"}
          onSelect={(e) => rememberCursor(e.currentTarget)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(e) => {
            const text = e.target.value;
            previousDisplay.current = text;
            rememberCursor(e.currentTarget);
            setSaveError("");
            updatePending((local) => ({ revision: local?.revision ?? saved.revision, text }));
          }}
        />
      </div>
      {conflict && (
        <div className="work__error" role="status">
          The saved draft changed. Your text is still here.
          <button type="button" className="link-btn" disabled={paused}
            onClick={() => { setSaveError(""); updatePending((local) => local && { ...local, revision: saved.revision }); }}>Save my draft</button>
          <button type="button" className="link-btn" onClick={() => { setSaveError(""); updatePending(() => null); }}>Use saved draft</button>
        </div>
      )}
      {saveError && !conflict && (
        <div className="work__error" role="alert">{saveError}
          <button className="link-btn" type="button" onClick={() => setSaveError("")}>Retry</button>
        </div>
      )}
      {coaching.mode === "code" && (
        <CodeRuns lessonId={lessonId} draft={saved} display={display} connected={connected} requiresPrediction={coaching.requiresPrediction === true} onDiscuss={onDiscuss}
          ready={connected && !paused && !conflict && !saving && !composing && !saved.deleted
            && display === saved.text && !!display.trim()} />
      )}
      {note && (
        <aside className={paused ? "work__note work__note--paused" : "work__note"} aria-label={paused ? "Hard pause" : "Tutor nudge"}>
          <div className="work__note-head" role="status">
            <span className="badge badge--tutor">Tutor</span>
            <strong>{paused ? "Hard pause" : "Nudge"}</strong>
            {paused && <span className="meta">Reply to resume your draft</span>}
          </div>
          <div className="work__anchor">
            {canSelectAnchor ? (
              <button type="button" className="work__anchor-link" onClick={() => {
                focusDraft();
                input.current?.setSelectionRange(note.anchor.start, note.anchor.end);
              }}>{coaching.mode === "code" ? `Line ${note.anchor.line}` : "Passage"} · Revision {note.anchor.revision}</button>
            ) : <span className="meta">{coaching.mode === "code" ? `Line ${note.anchor.line}` : "Passage"} · Revision {note.anchor.revision}</span>}
            <blockquote className={coaching.mode === "code" ? "work__quote work__quote--code" : "work__quote"}>{note.anchor.quote}</blockquote>
          </div>
          <div className="work__message"><Prose text={note.message} /></div>
          {!paused && (
            <div className="work__actions">
              <button type="button" className="btn btn--secondary btn--small" disabled={disabled} onClick={() => clearNote("coaching.keep_going", note.id)}>Keep going</button>
              <button type="button" className="link-btn" disabled={disabled} onClick={() => setReplyTo(note.id)}>Reply</button>
              <button type="button" className="link-btn" disabled={disabled} onClick={() => clearNote("coaching.dismiss", note.id)}>Dismiss</button>
            </div>
          )}
          {(paused || replyTo === note.id) && (
            <form className="work__reply" onSubmit={sendReply}>
              <input aria-label="Explanation for the tutor" placeholder="Explain your reasoning…" maxLength={2000}
                value={explanation} onChange={(e) => setExplanation(e.target.value)} />
              <button type="submit" className="btn btn--primary btn--small" disabled={!explanation.trim() || disabled || replying}>{paused ? "Reply and resume" : "Send reply"}</button>
            </form>
          )}
        </aside>
      )}
      <label className="work__check work__preference">
        <input type="checkbox" checked={coaching.allowPause} disabled={disabled || !coaching.watching}
          onChange={(e) => {
            const allowPause = e.target.checked;
            void run(`pauses:${allowPause}`, { kind: "coaching.watch", watching: coaching.watching, allowPause });
          }}
        /> Allow hard pauses
      </label>
    </div>
  );
}
