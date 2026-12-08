import { Prose } from "../markdown/Prose.tsx";
import { StudyTimer } from "./StudyTimer.tsx";
import { StudyChange } from "./StudyChange.tsx";
import { Explorations, useExplorations } from "./Explorations.tsx";
import { GlossaryDialog } from "./Glossary.tsx";
import { conceptSourceLink, glossaryExchanges } from "@learnt/protocol";
import { assessmentRunPath, navigate, type LessonTarget } from "../router.ts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { DraftSelection } from "@learnt/protocol";
import { MAX_ATTACHMENT_PAGES, WORLD_LIMIT, screenToWorld, type AssetReference, activeTurn, delimit, equationAt, handoffLabel, mathAnswer, retryableTurn, searchLink, timeline, tokenizeMath, type TimelineItem, type Turn, type SelectionAttachment, type ObjectCommandResult, type Viewport, type Attempt, type LessonObservations, type EffectiveInstructions, type Message, type PhotoAnswerTarget, type SkillStatus, type SaveCardResult, visibleObjects } from "@learnt/protocol";
import { api, assetUrl, libraryApi, newCommandId, type HttpError, type TutorInfo } from "../api.ts";
import { composerHint, composerMode, errorText, Intents, isSendKey, turnNotice, tutorLabel } from "../chat.ts";
import { useLesson } from "../useLesson.ts";
import { anchorScrollTop, atEnd, captureAnchor, type MessageTop } from "../resume.ts";
import { CLIENT_ID, useResume } from "../useResume.ts";
import { BankIcon, ClassroomIcon, HomeIcon, MoreIcon, NotebookIcon, SettingsIcon, StudyIcon } from "./icons.tsx";
import { useActionDisclosure } from "./useActionDisclosure.ts";
import { SplitPane } from "./SplitPane.tsx";
import { CanvasPane } from "../canvas/CanvasPane.tsx";
import { hasFileDrop, pastedPhotos } from "../canvas/photoImport.ts";
import { AttachButton, type AttachPicker } from "../attachments/AttachButton.tsx";
import { AssetsPanel, attachmentTitle } from "../attachments/AssetsPanel.tsx";
import { PdfCitations } from "../attachments/PdfCitations.tsx";
import type { PickedFile } from "../attachments/files.ts";
import { useAttachmentOutbox } from "../attachments/useAttachmentOutbox.ts";
import { pausedComposer } from "../attachments/outbox.ts";
import "../attachments/attachments.css";
import { exchangeTop, keepReplyCommand, quotedPassage, replySelectionRange, selectionReference } from "../discussion.ts";
import { useCanvas } from "../canvas/useCanvas.ts";
import { canvasApi } from "../canvas/canvasApi.ts";
import { NotebookPane, type NotebookIntent, type NotebookTarget } from "../notebook/NotebookPane.tsx";
import { PackLesson } from "../catalog/PackMaterial.tsx";
import { pageForObject } from "../notebook/model.ts";
import { useViewState } from "../canvas/useViewState.ts";
import { EquationEditor } from "../math/EquationEditor.tsx";
import { EquationSearch } from "../math/EquationSearch.tsx";
import { MathText } from "../math/MathText.tsx";
import { WorkPane } from "../coaching/WorkPane.tsx";
import { EvidencePanel } from "../evidence/EvidencePanel.tsx";
import { LessonConnections, type ConnectionSeed } from "../concepts/Concepts.tsx";
import { ModelRouting, RouteNotice } from "./ModelRouting.tsx";
import { embeddedMac, useClassroomShortcut, useShortcut, type Appearance } from "../settings/appearance.ts";
import { whyByTurn } from "../evidence/whyText.ts";
import type { PausedAnswerDraft, QuestionState, QuestionVersionRef } from "@learnt/protocol";

const MESSAGE_LIMIT = 20_000;
type PausedQuestion = QuestionState & {
  pendingDraft?: boolean;
  draftBaseAt?: string;
  precedingDraftWrite?: string;
  pendingAnswer?: PausedAnswerDraft;
  composerId?: string;
  pausedAt?: number;
};
export type PracticeComposerDrafts = { files: PickedFile[]; text: string; selection: DraftSelection | null; attachment: SelectionAttachment | null };
type MacRequest = { mode: "chat" | "attach" | "canvas" | "assets"; draft: string; id: number; objectId?: string };
const macWindow = window as Window & { learntMacRequest?: MacRequest; learntMacViewId?: string };

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

interface RetryState {
  busy: boolean;
  error: string | null;
}

function TurnStatus({ turn, retryable, retry, onRetry, onChooseModel }: {
  turn: Turn; retryable: boolean; retry: RetryState; onRetry: () => void; onChooseModel?: () => void;
}) {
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
          {notice.recovery === "choose_model" && onChooseModel && (
            <button type="button" className="btn btn--secondary btn--small" onClick={onChooseModel}>Choose model</button>
          )}
          {retry.error && <span className="turn-status__error" role="alert">{retry.error}</span>}
        </div>
      )}
    </div>
  );
}

function Item({ item, model, onAsk, onKeep, onConnect, citation, onPlace, kept, attemptPreview, why, onExplore, exploreDisabled, suggestion }: {
  item: TimelineItem;
  model: (turnId: string) => string | null;
  onAsk(attachment: SelectionAttachment): void;
  onKeep(messageId: string): void;
  onConnect(seed: ConnectionSeed, trigger?: HTMLElement): void;
  citation?: { start: number; end: number };
  onPlace(hash: string, page?: number): void;
  kept: boolean;
  attemptPreview: boolean;
  onExplore?: (messageId: string) => void;
  exploreDisabled: boolean;
  suggestion?: string;
  /** Opens “Why does the tutor think this?” for a reply that rests on observations. */
  why?: (turnId: string) => (() => void) | null;
}) {
  const replyText = useRef<HTMLDivElement>(null);
  const selectionActions = useRef<HTMLDivElement>(null);
  const actions = useActionDisclosure();
  const [passage, setPassage] = useState<SelectionAttachment | null>(null);
  const message = item.kind === "message" ? item.message : null;
  useEffect(() => {
    if (!message) return;
    const readSelection = () => {
      const node = replyText.current;
      const selection = document.getSelection();
      if (!node || !selection?.rangeCount || selection.isCollapsed || !node.contains(selection.getRangeAt(0).commonAncestorContainer)) {
        if (!selectionActions.current?.contains(document.activeElement)) setPassage(null);
        return;
      }
      const range = selection.getRangeAt(0);
      const { start, end } = replySelectionRange(node, range, message.text);
      setPassage(quotedPassage(message.id, message.text, start, end, selection.toString()));
    };
    document.addEventListener("selectionchange", readSelection);
    return () => document.removeEventListener("selectionchange", readSelection);
  }, [message]);
  if (item.kind === "message") {
    const m = item.message;
    const cited = citation && citation.end <= m.text.length ? (
      <blockquote className="concept-quote msg__reference" aria-label="Linked passage">{m.author === "tutor" ? <Prose text={m.text.slice(citation.start, citation.end)} /> : <MathText text={m.text.slice(citation.start, citation.end)} />}</blockquote>
    ) : null;
    const connect = (selected?: SelectionAttachment | null) => onConnect({
      source: { kind: "message", lessonId: m.lessonId, messageId: m.id,
        ...(selected?.kind === "passage" ? { range: { start: selected.start, end: selected.end } } : {}) },
      plainPreview: !!selected,
      preview: selected?.preview ?? m.text.slice(0, 250),
    }, actions.triggerProps.ref.current ?? undefined);
    const openWhy = m.author === "tutor" ? why?.(m.turnId) : null;
    const selection = passage && (
      <div className="msg__selection-actions" ref={selectionActions} role="group" aria-label="Selected passage"
        onPointerDown={(event) => event.preventDefault()}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget) && document.getSelection()?.isCollapsed) setPassage(null);
        }}>
        <button type="button" className="btn btn--secondary btn--small action-target" onClick={() => onAsk(passage)}>Ask about this</button>
        <button type="button" className="btn btn--secondary btn--small action-target" onClick={() => { connect(passage); setPassage(null); }}>Connect passage</button>
      </div>
    );
    const header = (
      <div {...actions.rootProps}>
        <div className="msg__head">
          {m.author === "learner"
            ? <span className="msg__who">{m.purpose === "math_answer" ? "You · Math answer" : "You"}</span>
            : <span className="badge badge--tutor">Tutor</span>}
          {m.author === "tutor" && model(m.turnId) && <span className="msg__model">{model(m.turnId)}</span>}
          <div className="msg__head-end">
            <span className="msg__time">{time(m.createdAt)}</span>
            <button {...actions.triggerProps} type="button" className="btn btn--quiet btn--small action-target msg__actions-trigger"
              aria-label="Message actions" title="Message actions" onClick={() => actions.setOpen(!actions.open)}><MoreIcon /></button>
          </div>
        </div>
        {actions.open && <div {...actions.panelProps} className="msg__actions-list" role="group" aria-label="Message actions">
          {onExplore && <button type="button" className="btn btn--quiet btn--small action-target" disabled={exploreDisabled}
            onClick={() => { actions.close(); onExplore(m.id); }}>Explore here</button>}
          <button type="button" className="btn btn--quiet btn--small action-target"
            onClick={() => { actions.close(); connect(); }}>Connect passage</button>
          {m.author === "tutor" && <button type="button" className="btn btn--quiet btn--small action-target" disabled={kept || attemptPreview}
            onClick={() => { actions.close(); onKeep(m.id); }}>{kept ? "Kept on canvas" : "Keep this on the canvas"}</button>}
          {openWhy && <button type="button" className="btn btn--quiet btn--small action-target" data-testid="why-link"
            onClick={() => { actions.close(); openWhy(); }}>Why does the tutor think this?</button>}
        </div>}
      </div>
    );
    return m.author === "learner" ? (
      <div className="msg msg--learner" data-testid="learner-message" data-message-id={m.id} tabIndex={-1}>
        {header}
        <div className="msg__bubble">
          {cited}
          {m.selection && <div className="msg__reference">{m.selection.preview}</div>}
          {m.text && <div ref={replyText}><MathText text={m.text} copy selectableSource /></div>}
          {m.attachments?.map((file, index) => <figure className="chat-attachment" key={file.hash + ":" + index}>
            <a href={assetUrl(file.hash)} target="_blank" rel="noreferrer" data-attachment={`${file.hash}:${file.page ?? 0}`}>
              <img src={assetUrl(file.hash, true)} alt={attachmentTitle(file)} loading="lazy" />
            </a>
            <figcaption>
              <span>{attachmentTitle(file)}</span>
              <button type="button" className="link-btn" disabled={attemptPreview} onClick={() => onPlace(file.hash, file.page)}>Keep on canvas</button>
            </figcaption>
          </figure>)}
        </div>
        {selection}
      </div>
    ) : (
      <div className="msg msg--tutor" data-testid="tutor-message" data-message-id={m.id} tabIndex={-1}>
        {header}
        {cited}
        <div className="msg__text" ref={replyText}><Prose text={m.text} copy selectableSource /></div>
        {!!m.pdfCitations?.length && <PdfCitations citations={m.pdfCitations} />}
        {m.conceptCitation && <div className="msg__related-lesson">
          <a className="link-btn" href={`#${conceptSourceLink(m.conceptCitation.source)}`}>
            {m.conceptCitation.name} · {m.conceptCitation.lessonTitle}
          </a>
        </div>}
        {m.relatedLesson && <div className="msg__related-lesson">
          <a className="link-btn" href={`#${searchLink({ kind: "message", ...m.relatedLesson })}`} target={embeddedMac ? undefined : "_blank"} rel="noopener">
            Earlier material · {m.relatedLesson.lessonTitle}
          </a>
          <a className="btn btn--secondary btn--small" href={`#${searchLink({ kind: "lesson", lessonId: m.relatedLesson.lessonId })}`}>
            Resume lesson
          </a>
        </div>}
        {suggestion && <div className="meta">Suggested exploration · <Prose compact text={suggestion} /></div>}
        {selection}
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
          <Prose text={item.text} provisional />
          <span className="caret" aria-hidden="true" />
        </div>
      </div>
    );
  }
  return null; // status items render through TurnStatus
}

// A duplicate tab may inherit sessionStorage, but it never inherits this writer ID.
const viewClient = (embeddedMac ? macWindow.learntMacViewId : undefined) ?? `${CLIENT_ID.slice(0, 80)}_${newCommandId()}`;
// Mac evidence views can read the window's saved position without replacing it.
const launchQuery = new URLSearchParams(window.location.search);
const persistPosition = !embeddedMac || (launchQuery.get("notebookSource") !== "1" && launchQuery.get("attemptPreview") !== "1");

export function Classroom({ lessonId, library, demo, target, connections, files, setFiles, appearance, practiceDrafts }: {
  lessonId: string;
  library?: string;
  demo: boolean;
  target?: LessonTarget;
  files: PickedFile[];
  appearance: Appearance;
  setFiles: (update: (current: PickedFile[]) => PickedFile[]) => void;
  connections?: true;
  practiceDrafts?: Map<string, PracticeComposerDrafts>;
}) {
  const { state, error, connection } = useLesson(lessonId, library);
  const diagnostic = state?.diagnostic;
  const [finishedLessonId, setFinishedLessonId] = useState<string>();
  const diagnosticFinished = !!diagnostic?.finishedAt || finishedLessonId === lessonId;
  const [confirmFinish, setConfirmFinish] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState("");
  const view = useViewState(lessonId, viewClient, library, persistPosition);
  const work = useCanvas(lessonId, library, {
    questionId: view.view.selectedQuestionId, save: view.setSelectedQuestion,
  }, !!diagnostic);
  const draftScope = `${library ?? "legacy"}:${lessonId}`;
  const activeClassroom = useRef<object | null>(null);
  useLayoutEffect(() => {
    activeClassroom.current = {};
    return () => { activeClassroom.current = null; };
  }, [draftScope]);
  const pauseKey = `learnt:freeform:${draftScope}`;
  const [savedPause, setPausedQuestion] = useState<PausedQuestion | null>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(pauseKey) ?? "null") as PausedQuestion | null;
      const question = saved?.question;
      return question?.lessonId === lessonId && typeof question.id === "string" && Number.isInteger(question.version)
        && typeof question.prompt === "string" && question.criteria && question.skill && saved?.status
        && Array.isArray(saved.attempts) && Array.isArray(saved.evidence) ? saved : null;
    } catch { return null; }
  });
  const pausedQuestion = diagnosticFinished ? null : savedPause;
  const [resumedQuestion, setResumedQuestion] = useState<QuestionState | null>(null);
  const [practiceTransition, setPracticeTransition] = useState(false);
  const openRevisionButton = useRef<HTMLButtonElement>(null);
  const freeformQuestion = pausedQuestion ? {
    questionId: pausedQuestion.question.id, questionVersion: pausedQuestion.question.version,
  } : undefined;
  const earlierQuestion = !diagnosticFinished && resumedQuestion && work.answerView.selected === resumedQuestion.question.id
    && work.answerView.questions.some(({ question }) => question.id === resumedQuestion.question.id && question.version !== resumedQuestion.question.version)
    ? resumedQuestion : null;
  const canvasInteraction = useRef({ panning: false, lastStep: -Infinity });
  const noteCanvasInteraction = useCallback((phase: "start" | "end" | "step") => {
    if (phase === "step") canvasInteraction.current.lastStep = performance.now();
    else canvasInteraction.current.panning = phase === "start";
  }, []);
  const isCanvasInteracting = useCallback(() =>
    canvasInteraction.current.panning || performance.now() - canvasInteraction.current.lastStep < 200, []);
  const [photoTarget, setPhotoAnswer] = useState<PhotoAnswerTarget>();
  const localPracticeDrafts = useRef(new Map<string, PracticeComposerDrafts>());
  const composerDrafts = practiceDrafts ?? localPracticeDrafts.current;
  const photoAnswer = pausedQuestion || diagnosticFinished ? undefined : photoTarget;
  const workspaceKey = `learnt:workspace:${lessonId}`;
  const [notebook, setNotebook] = useState(() => localStorage.getItem(workspaceKey) === "notebook");
  const [notebookTarget, setNotebookTarget] = useState<NotebookTarget | null>(null);
  const [notebookBusy, setNotebookBusy] = useState(false);
  const [notebookError, setNotebookError] = useState<string | null>(null);
  const notebookPending = useRef(false);
  useEffect(() => { localStorage.setItem(workspaceKey, notebook ? "notebook" : "canvas"); }, [notebook, workspaceKey]);
  const pages = state?.notebook;
  const tutorEdit = pages?.filter((page) => page.author === "tutor").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  const objects = visibleObjects(work.state).filter((object) => object.id !== state?.coaching?.objectId);
  const [draft, setDraft] = useState("");
  const paneKey = `learnt:pane:${lessonId}`;
  const [pane, setPane] = useState<"chat" | "canvas">(() => {
    try { return sessionStorage.getItem(paneKey) === "canvas" ? "canvas" : "chat"; } catch { return "chat"; }
  });
  useEffect(() => {
    try { sessionStorage.setItem(paneKey, pane); } catch { /* this window still keeps the pane */ }
  }, [pane, paneKey]);
  const [workOpen, setWorkOpen] = useState(false);
  const [workVisited, setWorkVisited] = useState(false);
  const [editor, setEditor] = useState<ReturnType<typeof equationAt> | null>(null);
  const [searching, setSearching] = useState(false);
  useShortcut(embeddedMac ? undefined : appearance.shortcuts.search, () => setSearching(true));
  const [canvasTarget, setCanvasTarget] = useState<{ id: string; sequence?: number; citation?: true; revision?: number } | null>(null);
  const [assetsOpen, setAssetsOpen] = useState(false);
  const composerPicker = useRef<AttachPicker>(null);
  const [connectionsOpen, setConnectionsOpen] = useState(!!connections);
  const [connectionSeed, setConnectionSeed] = useState<ConnectionSeed | null>(null);
  const connectionsButton = useRef<HTMLButtonElement>(null);
  const connectionsOrigin = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (connections) setConnectionsOpen(true);
  }, [connections]);
  const openConnections = (seed: ConnectionSeed | null, trigger?: HTMLElement) => {
    connectionsOrigin.current = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setConnectionSeed(seed);
    setConnectionsOpen(true);
  };
  const closeConnections = () => {
    setConnectionsOpen(false);
    setConnectionSeed(null);
    const target = connectionsOrigin.current;
    (target?.isConnected ? target : connectionsButton.current)?.focus({ preventScroll: true });
  };
  const [messageTarget, setMessageTarget] = useState<Extract<LessonTarget, { kind: "message" }> | null>(null);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [mathMode, setAnswer] = useState(false);
  const answer = !pausedQuestion && !diagnosticFinished && mathMode;
  // The canvas renders its pending question card here, above the composer (as in the classroom mockup).
  const [attemptPreview, setAttemptPreview] = useState(false);
  const [questionSlot, setQuestionSlot] = useState<HTMLDivElement | null>(null);
  const [sending, setSending] = useState(false);
  /** Text whose send failed on the network: Retry resends it with the same command ID. */
  const [unsent, setUnsent] = useState<{ text: string; answer: boolean; attachment: SelectionAttachment | null; freeformQuestion?: QuestionVersionRef; key: string } | null>(null);
  const attachmentKey = `learnt:selection:${library ?? "legacy"}:${lessonId}`;
  const [attachment, setAttachment] = useState<SelectionAttachment | null>(() => {
    try { return JSON.parse(localStorage.getItem(attachmentKey) ?? "null"); } catch { return null; }
  });
  const [kept, setKept] = useState<Set<string>>(() => new Set());
  const [keepError, setKeepError] = useState<string | null>(null);
  const keepPositions = useRef(new Map<string, Viewport>());
  const [sendError, setSendError] = useState<string | null>(null);
  const [retry, setRetry] = useState<RetryState>({ busy: false, error: null });
  const [tutor, setTutor] = useState<TutorInfo | null>(null);
  const [modelRoutingOpen, setModelRoutingOpen] = useState(false);
  const intents = useRef(new Intents());
  /** “Why does the tutor think this?” (S12): open with a focus (observation IDs) or everything (null). */
  const [why, setWhy] = useState<{ focus: string[] | null } | null>(null);
  const [observations, setObservations] = useState<LessonObservations | null>(null);
  const [observationsError, setObservationsError] = useState<string | null>(null);
  const [attemptTarget, setAttemptTarget] = useState<{ attempt: Attempt } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const focusPracticeComposer = useRef<object | null>(null);
  const [placement, setPlacement] = useState<{ text: string; selection: DraftSelection | null }>();
  const placeDraft = (text: string, selection: DraftSelection | null) => {
    setDraft(text);
    setPlacement({ text, selection });
  };
  useLayoutEffect(() => {
    const el = input.current;
    if (!placement || !el || el.value !== placement.text) return;
    const { start, end } = placement.selection ?? { start: el.value.length, end: el.value.length };
    el.setSelectionRange(start, end);
  }, [placement]);
  const pinned = useRef(true);
  const [hasUnseenActivity, setHasUnseenActivity] = useState(false);
  const { restored, keeper, noteAnchor, flushAnchor } = useResume(lessonId, viewClient, library, persistPosition);
  useLayoutEffect(() => {
    if (!focusPracticeComposer.current || focusPracticeComposer.current !== activeClassroom.current
      || !pausedQuestion || practiceTransition || !restored) return;
    focusPracticeComposer.current = null;
    input.current?.focus();
  }, [pausedQuestion, practiceTransition, restored]);
  /** The saved reading position has been applied; from now on scrolling is recorded. */
  const placed = useRef(false);
  const sendVersions = useRef(new Map<string, number>());
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== keeper.key) return;
      const shared = keeper.sharedDraft();
      if (shared !== undefined) placeDraft(shared, keeper.selection);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [keeper]);
  useEffect(() => {
    if (connection === "live") {
      void keeper.flush();
      flushAnchor(false);
    }
  }, [connection, keeper, flushAnchor]);

  const typed = useRef(false);

  const updateDraft = (text: string, selection = { start: text.length, end: text.length }, place = true) => {
    typed.current = true;
    if (place) placeDraft(text, selection);
    else setDraft(text);
    keeper.change(text, selection);
  };

  const [attachRequest, setAttachRequest] = useState(0);
  const lastMacRequest = useRef(0);
  useEffect(() => {
    const apply = () => {
      const request = macWindow.learntMacRequest;
      if (!request || request.id <= lastMacRequest.current) return;
      lastMacRequest.current = request.id;
      setNotebook(false);
      setWorkOpen(false);
      setAssetsOpen(request.mode === "assets");
      setPane(request.mode === "canvas" ? "canvas" : "chat");
      if (request.mode === "canvas" && request.objectId) openCanvasObject(request.objectId);
      if (request.mode === "attach") {
        if (request.draft && !draft && !files.length) updateDraft(request.draft);
        setAttachRequest(request.id);
      }
    };
    apply();
    window.addEventListener("learnt:mac-request", apply);
    return () => window.removeEventListener("learnt:mac-request", apply);
  });

  // Recover the saved draft, unless the learner already started typing in this view.
  useEffect(() => {
    if (restored && !typed.current) placeDraft(restored.draft, restored.selection);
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

  const sequence = state?.sequence ?? 0;
  const explorations = useExplorations(lessonId, sequence, viewClient, library);
  const items = state ? timeline(state) : [];
  const streaming = state ? activeTurn(state) : null;
  const retryable = state ? retryableTurn(state) : null;
  const mode = composerMode({ sending: sending || practiceTransition, streaming: streaming !== null });
  const lastItem = items.at(-1);
  const scrollKey = `${items.length}:${state?.messages.at(-1)?.id}:${lastItem?.kind}:${lastItem?.kind === "provisional" ? lastItem.text.length : 0}`;
  const previousScrollKey = useRef(scrollKey);

  useLayoutEffect(() => {
    const el = scroller.current;
    const changed = previousScrollKey.current !== scrollKey;
    previousScrollKey.current = scrollKey;
    if (!el || !placed.current) return;
    if (pinned.current) el.scrollTop = el.scrollHeight;
    else if (changed && (!el.clientHeight || !atEnd(el))) setHasUnseenActivity(true);
  }, [scrollKey]);

  // Reopen at the saved reading position once the lesson, its saved position and the saved
  // pane split (which sets the chat width, and so where each message sits) are all here.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (placed.current || !el || !state || !restored || !view.restored || !explorations.loaded) return;
    const place = () => {
      // A narrow classroom can reopen on Canvas, with Chat hidden until selected.
      if (placed.current || !el.clientHeight) return;
      if (target?.kind === "message") {
        pinned.current = false;
      } else {
        el.scrollTop = anchorScrollTop(restored.anchor, el, messageTops());
        pinned.current = !restored.anchor || restored.anchor.atEnd;
      }
      placed.current = true;
    };
    place();
    if (placed.current) return;
    const resize = new ResizeObserver(() => {
      place();
      if (placed.current) resize.disconnect();
    });
    resize.observe(el);
    return () => resize.disconnect();
  }, [state !== null, restored, view.restored, target?.kind, explorations.loaded]);

  const followLatest = () => {
    pinned.current = true;
    setHasUnseenActivity(false);
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const resize = new ResizeObserver(() => {
      if (placed.current && pinned.current) el.scrollTop = el.scrollHeight;
    });
    resize.observe(el);
    return () => resize.disconnect();
  }, []);

  useEffect(() => {
    document.title = state ? `${state.title} · learnt` : "learnt";
  }, [state?.title]);

  const explore = explorations.data
    ? (id: string) => {
      const el = scroller.current;
      if (el) noteAnchor(captureAnchor(el, messageTops()));
      void keeper.flush();
      void explorations.start(id, view.view);
    }
    : undefined;
  // Observations change with the lesson's committed events: refresh on each new sequence.
  const loadObservations = () =>
    api.observations(lessonId).then(
      (data) => {
        setObservations(data);
        setObservationsError(null);
      },
      (err: unknown) => setObservationsError(errorText(err)),
    );
  useEffect(() => {
    void loadObservations();
  }, [lessonId, sequence]);
  // S13: which questions are saved to the bank (a save may also come from the tutor, so refresh with the lesson).
  const [savedCards, setSavedCards] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [savingQuestion, setSavingQuestion] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const saveIds = useRef(new Map<string, string>());
  useEffect(() => {
    let live = true;
    api.lessonCards(lessonId).then((b) => live && setSavedCards(new Map(b.cards.map((c) => [c.card.questionId, c.card.id]))), () => {});
    return () => {
      live = false;
    };
  }, [lessonId, sequence]);
  const saveQuestion = (questionId: string) => {
    const commandId = saveIds.current.get(questionId) ?? newCommandId();
    saveIds.current.set(questionId, commandId);
    setSavingQuestion(questionId);
    setSaveError(null);
    api.command<SaveCardResult>(lessonId, { commandId, kind: "card.save", questionId }).then(
      (r) => {
        saveIds.current.delete(questionId);
        setSavedCards((m) => new Map(m).set(questionId, r.result.card.id));
      },
      (err: unknown) => setSaveError(errorText(err)),
    ).finally(() => setSavingQuestion(null));
  };
  const whyTurns = whyByTurn(observations);
  const whyFor = (turnId: string) => {
    const ids = whyTurns.get(turnId);
    return ids ? () => setWhy({ focus: ids }) : null;
  };

  const showMessage = (message: Message) => {
    setPane("chat");
    requestAnimationFrame(() => {
      const el = scroller.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(message.id)}"]`);
      if (!el) return;
      placed.current = true;
      pinned.current = false;
      el.scrollIntoView({ block: "center" });
      el.focus({ preventScroll: true });
      el.classList.add("msg--flash");
      setTimeout(() => el.classList.remove("msg--flash"), 1600);
    });
  };

  const correctObservation = async (observationId: string, said: string, status: SkillStatus): Promise<string | null> => {
    try {
      await once(`correct:${observationId}:${said}:${status}`, (commandId) => api.command(lessonId, { commandId, kind: "observation.correct", observationId, said, status }));
      await loadObservations();
      return null;
    } catch (err) {
      return errorText(err);
    }
  };


  // Show the configured provider and model before the first live turn.
  useEffect(() => {
    let live = true;
    api.tutor().then((t) => live && setTutor(t), () => {});
    return () => {
      live = false;
    };
  }, []);

  /** Run one learner intent at most once at a time, under a stable command ID (shared Intents). */
  const once = (key: string, run: (commandId: string) => Promise<unknown>) => intents.current.once(key, run);

  const notebookCommand = async (command: NotebookIntent | { kind: "object.label"; objectId: string; expectedRevision: number; text: string }) => {
    if (notebookPending.current) return false;
    notebookPending.current = true;
    setNotebookBusy(true);
    setNotebookError(null);
    try {
      return await once(JSON.stringify(command), async (commandId) => {
        if (command.kind === "object.label") {
          await work.sync.idle();
          const receipt = await canvasApi.command(lessonId, { commandId, ...command });
          work.sync.adopt([receipt.result.object]);
        } else {
          await api.command(lessonId, { commandId, ...command });
        }
      });
    } catch (err) {
      setNotebookError(errorText(err));
      return false;
    } finally {
      notebookPending.current = false;
      setNotebookBusy(false);
    }
  };

  const openNotebook = (pageId: string, placement: Omit<NotebookTarget, "pageId"> = {}) => {
    setPane("canvas");
    setNotebookTarget({ pageId, ...placement });
    setWorkOpen(false);
    setNotebook(true);
  };

  const openCanvasObject = (objectId: string) => {
    work.history.returnToLive();
    setNotebook(false);
    setWorkOpen(false);
    setPane("canvas");
    setCanvasTarget({ id: objectId });
  };

  const attach = (value: SelectionAttachment | null) => {
    setAttachment(value);
    if (value) localStorage.setItem(attachmentKey, JSON.stringify(value));
    else localStorage.removeItem(attachmentKey);
  };
  const currentAttachment = useRef(attachment);
  currentAttachment.current = attachment;

  const askAbout = (value: SelectionAttachment) => {
    attach(value);
    setPane("chat");
    requestAnimationFrame(() => input.current?.focus());
  };

  const discussRun = (value: SelectionAttachment) => {
    setAnswer(false);
    setPhotoAnswer(undefined);
    askAbout(value);
  };

  const transcribe = async (photo: SelectionAttachment) => {
    if (mode !== "ready" || notReady) return;
    setSending(true);
    setSendError(null);
    try {
      const selection = selectionReference(photo);
      await once(`transcribe:${JSON.stringify([selection, freeformQuestion])}`, (commandId) => libraryApi(library).command(lessonId, {
        commandId, kind: "message.send", text: "Transcribe this handwritten work.", selection, freeformQuestion,
      }));
    } catch (error) {
      setSendError(errorText(error));
      setPane("chat");
    } finally {
      setSending(false);
    }
  };

  const keepReply = (messageId: string) => {
    setWorkOpen(false);
    if (attemptPreview) return;
    setKeepError(null);
    const position = keepPositions.current.get(messageId) ?? view.view.viewport;
    keepPositions.current.set(messageId, position);
    void once(`keep:${messageId}`, async (commandId) => {
      const receipt = await api.command<ObjectCommandResult>(lessonId, keepReplyCommand(messageId, commandId, position));
      keepPositions.current.delete(messageId);
      view.setSelected(receipt.result.objectId);
      setPane("canvas");
    }).catch((error) => {
      if ((error as HttpError).status !== 0) keepPositions.current.delete(messageId);
      setKeepError(errorText(error));
    });
  };

  const openReply = (messageId: string) => {
    const origin = explorations.data?.origin;
    if (origin && !state?.messages.some((message) => message.id === messageId)) {
      navigate(`/lessons/${origin.parentId}?message=${encodeURIComponent(messageId)}`);
      return;
    }
    setPane("chat");
    requestAnimationFrame(() => {
      const el = scroller.current;
      if (!el) return;
      const top = exchangeTop(messageTops(), messageId);
      if (top === undefined) return;
      placed.current = true;
      pinned.current = false;
      el.scrollTop = top;
      el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`)?.focus({ preventScroll: true });
    });
  };

  const send = async (text: string, isAnswer: boolean, attached: SelectionAttachment | null, practice?: QuestionVersionRef) => {
    const selection = selectionReference(attached);
    const key = `send:${JSON.stringify([text, isAnswer, selection, practice])}`;
    if (intents.current.busy(key)) return;
    setSending(true);
    setSendError(null);
    const draftAt = sendVersions.current.get(key) ?? keeper.revision;
    sendVersions.current.set(key, draftAt);
    try {
      const ran = await once(key, (commandId) => libraryApi(library).command(lessonId, { commandId, kind: "message.send", text, ...(isAnswer ? { purpose: "math_answer" } : {}), freeformQuestion: practice, clientId: CLIENT_ID, draftAt, selection }));
      if (!ran) return;
      setUnsent(null);
      sendVersions.current.delete(key);
      placeDraft(keeper.sent(draftAt), keeper.selection);
      if (isAnswer) setAnswer(false);
      if (currentAttachment.current === attached) attach(null);
    } catch (err) {
      if ((err as HttpError).status !== 0) sendVersions.current.delete(key);
      setSendError(errorText(err));
      setUnsent((err as HttpError).status === 0 ? { text, answer: isAnswer, attachment: attached, freeformQuestion: practice, key } : null);
    } finally {
      if (unsent && unsent.key !== key) {
        intents.current.ids.forget(unsent.key);
        sendVersions.current.delete(unsent.key);
      }
      setSending(false);
    }
  };

  const queueingDraftAt = useRef<number>();
  const outbox = useAttachmentOutbox(lessonId, connection === "live" && !streaming, ({ command }) => {
    if (command.draftAt !== undefined) placeDraft(keeper.sent(command.draftAt), keeper.selection);
    if (command.purpose === "math_answer") setAnswer(false);
    if (JSON.stringify(selectionReference(currentAttachment.current)) === JSON.stringify(command.selection)) attach(null);
    setSendError(null);
  }, library);

  const finishDisabled = finishing || mode !== "ready" || !work.answerView.questions.length
    || !!work.answerView.submitting || !!work.answerView.recording || outbox.working || !!outbox.first;
  async function finishDiagnostic() {
    if (!diagnostic || finishDisabled) return;
    setFinishing(true);
    setFinishError("");
    try {
      await once(`finish-diagnostic:${lessonId}`, async (commandId) => {
        const { result } = await libraryApi(library).studyCommand({
          kind: "study.finish_diagnostic", goalId: diagnostic.goalId, lessonId, commandId,
        });
        if (result.diagnosticFinishedAt) setFinishedLessonId(lessonId);
      });
      setConfirmFinish(false);
    } catch (failure) {
      setFinishError(errorText(failure));
    } finally {
      setFinishing(false);
    }
  }

  const placeAsset = (hash: string, page?: number) => {
    if (attemptPreview) return;
    const clamp = (n: number) => Math.max(-WORLD_LIMIT, Math.min(WORLD_LIMIT, n));
    const { x, y } = screenToWorld(view.view.viewport, { x: 36, y: 112 });
    setKeepError(null);
    void once(`asset:${hash}:${page ?? 0}`, async (commandId) => {
      const { result } = await api.command<ObjectCommandResult>(lessonId, {
        commandId, kind: "asset.place", hash, page, x: clamp(x), y: clamp(y),
      });
      setAssetsOpen(false);
      showMatch({ kind: "canvas", id: result.objectId });
    }).catch((error) => {
      setAssetsOpen(false);
      setKeepError(errorText(error));
      setPane("chat");
    });
  };

  const openAssetReference = async (reference: AssetReference) => {
    setAssetsOpen(false);
    setNotebook(false);
    setWorkOpen(false);
    if (reference.kind === "attempt") {
      try {
        const { attempt } = await canvasApi.attempt(lessonId, reference.id);
        setPane("canvas");
        setAttemptTarget({ attempt });
      } catch (err) {
        setKeepError(errorText(err));
        setPane("chat");
      }
    } else if (reference.kind === "assessment") {
      navigate(assessmentRunPath(reference.runId, reference.id));
    } else if (reference.kind === "history") {
      setPane("canvas");
      setCanvasTarget({ id: reference.id, sequence: reference.sequence });
    } else if (reference.kind === "canvas") {
      showMatch({ kind: "canvas", id: reference.id });
    } else if (reference.kind === "notebook") {
      openNotebook(reference.id);
    } else if (reference.kind === "card") {
      navigate(`/bank/${encodeURIComponent(reference.id)}`);
    } else {
      const message = state?.messages.find((item) => item.id === reference.id);
      if (message) showMessage(message);
    }
  };

  const addFiles = (picked: PickedFile[]) => {
    if (files.length + picked.length > MAX_ATTACHMENT_PAGES) {
      setSendError(`Attach up to ${MAX_ATTACHMENT_PAGES} files per message.`);
      return;
    }
    setSendError(null);
    setFiles((current) => [...current, ...picked]);
  };

  const onSend = (e?: FormEvent) => {
    e?.preventDefault();
    const text = answer && draft.trim() ? mathAnswer(draft) : draft.trim();
    if (mode !== "ready" || outbox.first || outbox.working || (!draft.trim() && !files.length)) return;
    if ((!text && (answer || !files.length)) || text.length > MESSAGE_LIMIT) {
      setSendError("Enter one equation as your answer, up to 20,000 characters including delimiters.");
      return;
    }
    // Asking something means following the conversation again, even from a restored earlier position.
    followLatest();
    if (files.length) {
      const command = {
        commandId: newCommandId(), kind: "message.send" as const, text,
        ...(answer ? { purpose: "math_answer" as const } : {}),
        ...(!answer && photoAnswer ? { photoAnswer } : {}),
        freeformQuestion,
        clientId: CLIENT_ID, draftAt: keeper.revision, selection: selectionReference(attachment),
      };
      queueingDraftAt.current = command.draftAt;
      void outbox.queue({ lessonId, command, files }).then((queued) => {
        if (queued) {
          setFiles((current) => current.filter((file) => !files.includes(file)));
          setUnsent(null);
          setSendError(null);
          setPhotoAnswer(undefined);
        }
      }).catch(() => setSendError("Could not save the attachment draft on this device."))
        .finally(() => { queueingDraftAt.current = undefined; });
    } else void send(text, answer, attachment, freeformQuestion);
  };

  const pauseQuestion = async (question: QuestionState) => {
    if (practiceTransition) return;
    const classroom = activeClassroom.current;
    const keepComposer = (mathMode && (draft.trim() || files.length)) || (photoTarget && files.length);
    let composerId: string | undefined;
    if (keepComposer) {
      setPracticeTransition(true);
      try {
        composerId = await pausedComposer.save(draftScope, { files, text: draft, selection: keeper.selection, attachment,
          mathAnswer: mathMode, photoTarget });
      } catch {
        if (activeClassroom.current !== classroom) return;
        setSendError("Could not save the question’s attachments or math answer on this device.");
        setPracticeTransition(false);
        return;
      }
      if (activeClassroom.current !== classroom) return;
      const practice = composerDrafts.get(draftScope);
      setFiles(() => practice?.files ?? []);
      setPhotoAnswer(undefined);
      setAnswer(false);
      updateDraft(practice?.text ?? "", practice?.selection ?? undefined);
      attach(practice?.attachment ?? null);
    }
    const paused = { ...question, composerId, pendingDraft: work.answers.hasPendingDraft(question.question.id),
      pendingAnswer: work.answers.captureAnswerDraft(question.question.id),
      draftBaseAt: work.answers.savedDraftAt(question.question.id),
      precedingDraftWrite: work.answers.draftBeingSaved(question.question.id), pausedAt: Date.now() };
    try { sessionStorage.setItem(pauseKey, JSON.stringify(paused)); } catch { /* Keep the pause in this view. */ }
    focusPracticeComposer.current = classroom;
    setPausedQuestion(paused);
    setResumedQuestion(null);
    setPracticeTransition(false);
    setSendError(null);
    void work.answers.flushDraft(question.question.id);
  };

  const resumeQuestion = async () => {
    if (!pausedQuestion || practiceTransition) return;
    const classroom = activeClassroom.current;
    setPracticeTransition(true);
    const { composerId } = pausedQuestion;
    const composer = composerId ? await pausedComposer.load(composerId).catch(() => undefined) : undefined;
    await work.answers.refresh();
    if (activeClassroom.current !== classroom) return;
    const latest = work.answers.state.questions.find(({ question }) => question.id === pausedQuestion.question.id);
    const sameVersion = latest?.question.version === pausedQuestion.question.version;
    let snapshot = JSON.stringify(pausedQuestion);
    const clearPauseCache = () => {
      try {
        if (sessionStorage.getItem(pauseKey) === snapshot) sessionStorage.removeItem(pauseKey);
      } catch { /* Keep the new mode in this view. */ }
    };
    const draftBaseAt = pausedQuestion.draftBaseAt ?? pausedQuestion.draft?.updatedAt ?? "";
    // The request preceding the paused edit may have reached the host before its acknowledgement reached this tab.
    const savedDraftIsNewer = !!latest?.draft && latest.draft.updatedAt > draftBaseAt
      && latest.draft.text !== pausedQuestion.precedingDraftWrite;
    if (sameVersion && pausedQuestion.pendingDraft && !savedDraftIsNewer && latest?.draft?.text !== pausedQuestion.draft?.text) {
      work.answers.editDraft(pausedQuestion.question.id, pausedQuestion.draft?.text ?? "");
    }
    if (sameVersion && pausedQuestion.pendingAnswer) {
      work.answers.restoreAnswerDraft(pausedQuestion.question.id, pausedQuestion.pendingAnswer);
    }
    // A local draft can already be visible even while its host write is pending.
    void work.answers.flushDraft(pausedQuestion.question.id).then((saved) => { if (saved || !sameVersion) clearPauseCache(); });
    work.answers.select(pausedQuestion.question.id);
    work.history.returnToLive();
    setResumedQuestion(latest && !sameVersion ? pausedQuestion : null);
    setPausedQuestion(null);
    if (composerId) {
      try {
        if (sessionStorage.getItem(pauseKey) === snapshot) {
          const restored = JSON.stringify({ ...pausedQuestion, composerId: undefined });
          sessionStorage.setItem(pauseKey, restored);
          snapshot = restored;
        }
      } catch { /* Keep the new mode in this view. */ }
    }
    if (composer) {
      composerDrafts.set(draftScope, { files, text: draft, selection: keeper.selection, attachment });
      setFiles(() => composer.files);
      setPhotoAnswer(composer.photoTarget);
      setAnswer(composer.mathAnswer);
      updateDraft(composer.text, composer.selection ?? undefined);
      attach(composer.attachment);
      if (composerId) void pausedComposer.release(composerId).catch(() => {});
    }
    setPracticeTransition(false);
    setSendError(composerId && !composer ? "The parked composer draft is unavailable on this device." : null);
    requestAnimationFrame(() => {
      const target = openRevisionButton.current ?? questionSlot?.querySelector<HTMLButtonElement>('[data-testid="practice-freeform"]');
      target?.focus({ preventScroll: true });
    });
  };

  const onStop = () => {
    if (!streaming) return;
    once(`stop:${streaming.id}`, (commandId) => api.command(lessonId, { commandId, kind: "turn.cancel", turnId: streaming.id })).catch(
      (err: unknown) => setSendError(errorText(err)),
    );
  };

  const onRetry = (turn: Turn) => {
    const key = `retry:${turn.id}`;
    if (intents.current.busy(key)) return;
    setRetry({ busy: true, error: null });
    once(key, (commandId) => libraryApi(library).command(lessonId, { commandId, kind: "turn.retry", turnId: turn.id }))
      .then((ran) => {
        if (ran) setRetry({ busy: false, error: null });
      })
      .catch((err: unknown) => setRetry({ busy: false, error: errorText(err) }));
  };

  const routedTurns = Object.values(state?.turns ?? {}).filter((turn) => turn.route);
  const activeRoute = routedTurns.filter((turn) => turn.route?.configVersion === tutor?.routingVersion).at(-1)?.route;
  const configuredModel = tutor?.models.find((model) => model.id === tutor.routing?.tutors[0]?.modelId);
  const label = activeRoute?.active.label ?? configuredModel?.label
    ?? tutorLabel(tutor ? { demo, model: tutor.readiness.model, provider: tutor.readiness.provider } : demo ? { demo } : null);
  const provider = activeRoute?.active.provider ?? configuredModel?.provider ?? tutor?.readiness.provider;
  const lastSwitch = activeRoute?.switches.at(-1);
  const canConfigure = !!(tutor?.routing || tutor?.models.some((model) => model.classroom));
  const noticeByMessage = new Map(routedTurns.map((turn) => [turn.learnerMessageId, turn.route!]));
  const notReady = tutor && !tutor.readiness.ready;
  const modelOf = (turnId: string) => {
    const t = state?.turns[turnId];
    if (!t?.model) return null;
    return `Answered by ${t.route?.active.label ?? t.model}${t.route?.consultant ? ` · Consulted ${t.route.consultant.label}` : ""}`;
  };

  function openEditor() {
    const el = input.current;
    if (el) setEditor(equationAt(draft, el.selectionStart, el.selectionEnd));
  }

  useClassroomShortcut("equation", restored && !editor ? appearance.shortcuts.equation : undefined, openEditor);

  function showMatch(match: LessonTarget) {
    setSearching(false);
    if (match.kind === "notebook") {
      openNotebook(match.id, { blockId: match.blockId });
      return;
    }
    setNotebook(false);
    if (match.kind === "question") {
      setWorkOpen(false);
      setPane("chat");
      setCanvasTarget(null);
      setAttemptTarget(null);
      setResumedQuestion(null);
      work.history.returnToLive();
      work.answers.select(match.id);
    } else if (match.kind === "attempt") {
      setWorkOpen(false);
      void api.attempt(lessonId, match.id).then(({ attempt }) => {
        setPane("canvas");
        setAttemptTarget({ attempt });
      }).catch((err: unknown) => setSendError(errorText(err)));
    } else if (match.kind === "canvas") {
      setPane("canvas");
      if (!match.citation && match.id === state?.coaching?.objectId) {
        setWorkVisited(true);
        setWorkOpen(true);
        return;
      }
      setWorkOpen(false);
      setCanvasTarget(match);
    } else {
      setCanvasTarget(null);
      if (match.canvasSequence === undefined) {
        setPane("chat");
      } else {
        setPane("canvas");
        void work.history.showVersion(match.canvasSequence);
      }
      pinned.current = false;
      placed.current = true;
      setMessageTarget(match);
    }
  }

  useLayoutEffect(() => {
    if (!messageTarget || !view.restored) return;
    if (pane !== "chat" && !scroller.current?.clientWidth) return;
    const message = scroller.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageTarget.id)}"]`);
    const { attachment } = messageTarget;
    const link = attachment && message?.querySelector<HTMLAnchorElement>(
      `[data-attachment="${CSS.escape(`${attachment.hash}:${attachment.page}`)}"]`,
    );
    const destination = link || message;
    destination?.scrollIntoView({ block: "center" });
    destination?.focus({ preventScroll: true });
    setMessageTarget(null);
  }, [messageTarget, pane, view.restored]);

  const [guidanceOpen, setGuidanceOpen] = useState(false);
  const [guidance, setGuidance] = useState<EffectiveInstructions | null>(null);
  const [guidanceError, setGuidanceError] = useState("");
  useEffect(() => {
    if (!guidanceOpen) return;
    let current = true;
    void api.effectiveInstructions(lessonId).then((value) => {
      if (current) { setGuidance(value); setGuidanceError(""); }
    }, (failure: unknown) => { if (current) setGuidanceError(errorText(failure)); });
    return () => { current = false; };
  }, [guidanceOpen, lessonId, state?.sequence, streaming?.id]);
  function draftGuidance(scope: "focus" | "exercise") {
    updateDraft(`/${scope} ${draft.replace(/^\/(?:focus|exercise)\s*/, "")}`);
    input.current?.focus();
  }

  const previewText = answer && draft.trim() ? (mathAnswer(draft) || draft) : draft;
  const showPreview = tokenizeMath(previewText, true).some((token) => token.kind === "math");
  const glossary = glossaryExchanges(state?.messages ?? []);
  const chat = (
    <section className="chat" aria-label="Conversation">
      {connection === "reconnecting" && (
        <div className="chat__banner" role="status" data-testid="reconnecting">
          Connection to learnt lost — reconnecting to check the latest reply.
        </div>
      )}
      <Explorations explorations={explorations} />
      {glossary.length > 0 && <div className="glossary-toolbar">
        <button type="button" className="btn btn--secondary btn--small" aria-haspopup="dialog"
          onClick={() => setGlossaryOpen(true)}>Glossary</button>
      </div>}
      <div
        className="chat__scroll"
        ref={scroller}
        role="region"
        aria-label="Transcript"
        aria-live="polite"
        tabIndex={-1}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (!placed.current || !el.clientHeight) return;
          pinned.current = atEnd(el);
          if (pinned.current) setHasUnseenActivity(false);
          noteAnchor(captureAnchor(el, messageTops()));
        }}
      >
        {error && <div className="turn-status turn-status--failed">{error}</div>}
        {!state && !error && <div className="empty">Loading lesson…</div>}
        {state && items.length === 0 && (
          <div className="tutor-intro" data-testid="tutor-intro">
            <div>
              Your tutor is <strong>{label}</strong>
              {provider && !demo ? <> via {provider} on this Mac</> : null}.
            </div>
            <div className="meta">
              {demo
                ? "Demo replies are written locally; no model is called."
                : "Your questions, attachments and lesson context are shared with the tutor."}
            </div>
          </div>
        )}
        {notReady && (
          <div className="turn-status turn-status--failed" role="alert">
            The tutor isn't ready: {tutor.readiness.detail ?? "unknown reason"}. Your draft stays here.
          </div>
        )}
        {keepError && <div className="turn-status turn-status--failed" role="alert">{keepError}</div>}
        {state?.packMaterial && <PackLesson material={state.packMaterial} />}
        {items.map((item) => {
          const replyTo = item.kind === "message" && item.message.author === "tutor" ? state?.turns[item.message.turnId]?.learnerMessageId : undefined;
          const studyChange = replyTo ? state?.studyChanges?.[replyTo] : undefined;
          return item.kind === "status" ? (
            <TurnStatus
              key={`status-${item.turn.id}`}
              turn={item.turn}
              retryable={retryable?.id === item.turn.id}
              retry={retry}
              onRetry={() => onRetry(item.turn)}
              onChooseModel={canConfigure ? () => setModelRoutingOpen(true) : undefined}
            />
          ) : (
            <div key={item.kind === "message" ? item.message.id : `provisional-${item.turnId}`}>
              <Item item={item} model={modelOf}
                citation={item.kind === "message" && target?.kind === "message" && target.id === item.message.id ? target.range : undefined}
                onKeep={keepReply} onConnect={openConnections} onPlace={placeAsset} onAsk={askAbout} attemptPreview={attemptPreview} kept={item.kind === "message" && kept.has(item.message.id)} why={whyFor}
                onExplore={explore} exploreDisabled={!restored || !view.restored || explorations.busy} suggestion={replyTo ? explorations.data?.suggestions[replyTo] : undefined} />
              {studyChange && <StudyChange lessonId={lessonId} proposal={studyChange} />}
              {item.kind === "message" && item.message.author === "learner" && noticeByMessage.has(item.message.id)
                && <RouteNotice route={noticeByMessage.get(item.message.id)!} />}
            </div>
          );
        })}
      </div>
      {hasUnseenActivity && <div className="chat__latest">
        <button type="button" className="btn btn--primary btn--small action-target" onClick={() => {
          followLatest();
          scroller.current?.focus({ preventScroll: true });
        }}>Return to latest</button>
      </div>}
      <div className="question-slot" ref={setQuestionSlot} />
      {pausedQuestion && <div className="chat__banner freeform-practice">
        <span role="status"><strong>Freeform practice</strong> · Question paused</span>
        <button type="button" className="btn btn--secondary btn--small" disabled={!work.answerView.questions.length || outbox.working || sending || practiceTransition}
          onClick={() => void resumeQuestion()}>Return to question</button>
      </div>}
      {!pausedQuestion && earlierQuestion && <div className="chat__banner freeform-practice">
        <span>The tutor revised this question in another turn.</span>
        <button ref={openRevisionButton} type="button" className="btn btn--secondary btn--small" onClick={() => setResumedQuestion(null)}>Open revised question</button>
      </div>}
      <div className="composer-wrap">
        <form className={`composer composer--${mode}`} onSubmit={onSend} data-testid="composer" data-mode={mode}
          onPaste={(event) => {
            const pasted = pastedPhotos(event.clipboardData, false);
            if (pasted.length && !outbox.first && !outbox.working) { event.preventDefault(); composerPicker.current?.select(pasted); }
          }}
          onDragOver={(event) => { if (hasFileDrop(event.dataTransfer)) event.preventDefault(); }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            composerPicker.current?.select(Array.from(event.dataTransfer.files));
          }}>
          {(outbox.first?.files ?? files).length > 0 && <ul className="composer-files" aria-label="Attachments">
            {(outbox.first?.files ?? files).map((file, index) => <li key={index}>
              {attachmentTitle(file)}
              {!outbox.first && <button type="button" className="link-btn" aria-label={`Remove ${attachmentTitle(file)}`}
                onClick={() => {
                  if (files.length === 1) setPhotoAnswer(undefined);
                  setFiles((current) => current.filter((_, i) => i !== index));
                }}>×</button>}
            </li>)}
          </ul>}
          {!pausedQuestion && !diagnosticFinished && !outbox.first && !!files.length && !answer && attachment?.kind !== "code_run" && !!work.answerView.questions.length && (
            <label className="composer__selection composer-photo-target">
              <span>Send photos to</span>
              <select value={photoAnswer?.questionId ?? ""} onChange={(event) => {
                const question = work.answerView.questions.find(({ question }) => question.id === event.target.value)?.question;
                setPhotoAnswer(question && { questionId: question.id, questionVersion: question.version });
              }}>
                <option value="">Lesson chat</option>
                {work.answerView.questions.map(({ question }, index) => <option key={question.id} value={question.id}>
                  Question {index + 1}{question.skill.label.includes("$") ? "" : ` · ${question.skill.label}`}
                </option>)}
              </select>
            </label>
          )}
          {outbox.first && <div className="composer__selection" role={outbox.error ? "alert" : "status"}>
            <span>{outbox.error || (outbox.working ? "Sending attachment…" : connection !== "live"
              ? "Attachment will send when learnt reconnects." : streaming ? "Attachment will send when the tutor finishes." : "Attachment queued to send.")}</span>
            {outbox.error && <button type="button" className="link-btn" onClick={() => {
              const intent = outbox.first;
              void outbox.discard().then(() => { if (intent) setFiles(() => intent.files); }).catch((err) => setSendError(errorText(err)));
            }}>Edit attachments</button>}
          </div>}
          {attachment && (
            <div className="composer__selection">
              <div><strong>{attachment.kind === "code_run" ? "Discuss this run" : "Ask about this"}</strong>
                <div className="composer__preview">{attachment.preview}</div>
              </div>
              <button type="button" className="link-btn" aria-label="Remove selection" onClick={() => attach(null)}>×</button>
            </div>
          )}
          {guidanceOpen && !pausedQuestion && !answer && !attachment && <section className="composer-guidance" aria-label="Teaching guidance">
            {guidanceError ? <p role="alert">{guidanceError}</p> : guidance ? guidance.parts
              .filter((part) => part.source === "library prompt" || part.source === "focus override" || part.source === "exercise override")
              .map((part) => <div key={part.source}><strong>{part.title}</strong><div>{part.text}</div></div>)
              : <p role="status">Loading teaching guidance…</p>}
            <div className="composer-guidance__actions">
              <button className="link-btn" type="button" disabled={mode !== "ready"} onClick={() => draftGuidance("focus")}>Change for this focus</button>
              <button className="link-btn" type="button" disabled={mode !== "ready"} onClick={() => draftGuidance("exercise")}>Change for this exercise</button>
            </div>
          </section>}
          <textarea
            ref={input}
            className="composer__input"
            disabled={!restored || practiceTransition}
            rows={2}
            maxLength={MESSAGE_LIMIT}
            value={draft}
            placeholder={answer ? "Enter LaTeX or use the equation editor…" : items.length ? "Ask a follow-up…" : "Ask anything to begin…"}
            aria-label={answer ? "Math answer" : "Message"}
            onChange={({ currentTarget: el }) => updateDraft(el.value, { start: el.selectionStart, end: el.selectionEnd }, false)}
            onSelect={({ currentTarget: el }) => {
              // A selection-only change must not move the draft past a pending send's cutoff.
              if (!restored || queueingDraftAt.current === keeper.revision || outbox.first?.command.draftAt === keeper.revision ||
                [...sendVersions.current.values()].includes(keeper.revision)) return;
              keeper.select(el.value, { start: el.selectionStart, end: el.selectionEnd });
            }}
            onKeyDown={(e) => {
              if (isSendKey({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) onSend(e);
            }}
          />
          {showPreview && <div className="math-preview"><span className="math-preview__label">Preview</span><MathText text={previewText} provisional /></div>}
          <div className="composer__bar">
            <AttachButton ref={composerPicker} label="Add photo" showLabel onPick={addFiles} disabled={!!outbox.first || outbox.working || !outbox.loaded || practiceTransition}
              openRequest={attachRequest} />
            <span className="composer__hint" role={sendError ? "alert" : undefined}>
              {sendError ? (
                <span className="composer__error">
                  {sendError}
                  {unsent && mode === "ready" && (
                    <button type="button" className="link-btn" onClick={() => void send(unsent.text, unsent.answer, unsent.attachment, unsent.freeformQuestion)}>
                      Retry
                    </button>
                  )}
                </span>
              ) : (
                composerHint(mode, connection)
              )}
            </span>
            <div className="math-composer__actions">
              {!pausedQuestion && !answer && !attachment && <button className="btn btn--secondary btn--small" type="button"
                aria-expanded={guidanceOpen} onClick={() => setGuidanceOpen(!guidanceOpen)}>Guidance</button>}
              <button className="btn btn--secondary btn--small" type="button" disabled={!restored} title="Edit the equation at the cursor" onClick={openEditor}>Equation</button>
              {!pausedQuestion && !diagnosticFinished && attachment?.kind !== "code_run" && <button className="btn btn--secondary btn--small" type="button"
                disabled={!restored || sending} aria-pressed={answer}
                onClick={() => { setAnswer(!answer); input.current?.focus(); }}>{answer ? "Use message" : "Math answer"}</button>}
              {streaming ? (
                <button type="button" className="btn btn--secondary btn--small" onClick={onStop} data-testid="stop">
                  <span className="stop-square" aria-hidden="true" /> Stop
                </button>
              ) : (
                <button type="submit" className="btn btn--primary btn--small" disabled={(!draft.trim() && !files.length) || mode !== "ready" || !!outbox.first || outbox.working} data-testid="send">
                  {mode === "sending" ? "Sending…" : answer || (files.length && photoAnswer) ? "Submit answer" : "Send"}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </section>
  );

  const showCanvas = () => {
    setNotebook(false);
    setWorkOpen(false);
    setPane("canvas");
  };
  const showNotebook = () => {
    setNotebook(true);
    setWorkOpen(false);
    setPane("canvas");
  };
  const showWork = () => {
    setNotebook(false);
    setWorkVisited(true);
    setWorkOpen(true);
    setPane("canvas");
  };
  const handledTarget = useRef<LessonTarget>();
  useEffect(() => {
    if (state && restored && view.restored && explorations.loaded && handledTarget.current !== target) {
      if (target?.kind === "question" && !work.answerView.questions.some(({ question }) => question.id === target.id)) return;
      const previous = handledTarget.current;
      handledTarget.current = target;
      if (!connections) setConnectionsOpen(false);
      if (previous?.kind === "message" && previous.canvasSequence !== undefined) work.history.returnToLive();
      if (!target) return;
      if (target.kind === "message" && explorations.data?.origin && !state.messages.some(({ id }) => id === target.id)) {
        navigate(`/lessons/${explorations.data.origin.parentId}?message=${encodeURIComponent(target.id)}`);
      } else {
        showMatch(target);
      }
    }
  }, [target, connections, state, restored, view.restored, explorations.loaded, work.answerView.questions]);

  const onAttemptPreview = useCallback((active: boolean) => {
    setAttemptPreview(active);
    if (active) {
      setNotebook(false);
      setWorkOpen(false);
      setPane("canvas");
    }
  }, []);

  const canvas = (
    <CanvasPane
      lessonId={lessonId}
      library={library}
      work={work}
      notebookLinks={view.view.selectedObjectId && pageForObject(pages ?? [], view.view.selectedObjectId).map((page) => (
        <button key={page.id} type="button" className="btn btn--secondary btn--small"
          onClick={() => openNotebook(page.id, { objectId: view.view.selectedObjectId! })}>Notebook · {page.title} ↗</button>
      ))}
      connection={connection}
      viewport={view.view.viewport}
      selectedObjectId={view.view.selectedObjectId}
      onViewport={view.setViewport}
      onPan={noteCanvasInteraction}
      onSelect={view.setSelected}
      searchTarget={canvasTarget}
      attemptTarget={attemptTarget}
      workDraftId={state?.coaching?.objectId}
      onWhy={(id) => setWhy({ focus: [id] })}
      savedCards={savedCards}
      onSaveQuestion={saveQuestion}
      savingQuestion={savingQuestion}
      questionSlot={questionSlot}
      questionPaused={!!pausedQuestion}
      diagnosticFinished={diagnosticFinished}
      questionTarget={target?.kind === "question" ? target : undefined}
      draftScope={draftScope}
      pausedCriteria={pausedQuestion?.question.criteria}
      onPauseQuestion={(question) => void pauseQuestion(question)}
      pauseQuestionDisabled={mode !== "ready" || !!outbox.first || outbox.working}
      earlierQuestion={earlierQuestion}
      onAsk={askAbout}
      askShortcut={appearance.shortcuts.ask}
      onConnect={(object) => openConnections({
        source: { kind: "object", lessonId, objectId: object.id, revision: object.revision },
        preview: object.text,
      })}
      onTranscribe={(photo) => void transcribe(photo)}
      canTranscribe={mode === "ready" && !notReady}
      onOpenReply={openReply}
      onKeptReplies={setKept}
      onAttemptPreview={onAttemptPreview}
      tutorFocus={state?.tutorFocus}
      tutorHighlight={state?.tutorHighlight}
      restored={view.restored}
    />
  );

  const workspace = (
    <div className="classroom__workspace">
      <div className="classroom__surface" hidden={notebook || workOpen}>
        {canvas}
        {tutorEdit && !work.historyView.preview && <div className="chip notebook-canvas-notice">
          <button type="button" className="link-btn" onClick={() => openNotebook(tutorEdit.id)}>Tutor notebook edit ↗</button>
          <button type="button" className="link-btn" disabled={notebookBusy}
            onClick={() => void notebookCommand({ kind: "notebook.undo", pageId: tutorEdit.id, expectedRevision: tutorEdit.revision })}>Undo</button>
        </div>}
        {!notebook && notebookError && <div className="notebook-canvas-notice turn-status turn-status--failed" role="alert">{notebookError}</div>}
      </div>
      <div className="classroom__surface" hidden={!notebook}>
        <NotebookPane active={notebook} lessonId={lessonId} lessonTitle={state?.title ?? ""} pages={pages} objects={objects} target={notebookTarget}
          busy={notebookBusy} mathKeyboard={appearance.mathKeyboard} error={notebookError} run={notebookCommand} openCanvas={openCanvasObject} connect={openConnections}
          label={(objectId, expectedRevision, text) => notebookCommand({ kind: "object.label", objectId, expectedRevision, text })} />
      </div>
      {workVisited && <div className="classroom__work-slot" hidden={!workOpen}>
        <WorkPane lessonId={lessonId} coaching={state?.coaching} draft={state?.coachingDraft}
          connected={connection === "live"} replying={!!streaming} onDiscuss={discussRun} />
      </div>}
    </div>
  );

  return (
    <div className="app-shell app-shell--rail">
      {!embeddedMac && <nav className="rail" aria-label="Main">
        <a className="brand-dot" href="#/" title="learnt home">
          l
        </a>
        <a className="rail__item" href="#/" title="Home" aria-label="Home">
          <HomeIcon />
        </a>
        <span className="rail__item rail__item--active" title="Classroom" aria-current="page">
          <ClassroomIcon />
        </span>
        <a className="rail__item" href="#/bank" title="Question bank" aria-label="Question bank">
          <BankIcon />
        </a>
        <a className="rail__item" href="#/assessments" title="Assessments" aria-label="Assessments">
          <StudyIcon />
        </a>
        <a className="rail__item rail__settings" href="#/settings" title="Settings" aria-label="Settings"><SettingsIcon /></a>
      </nav>}
      <main className={`classroom classroom--${pane}${notebook ? " classroom--notebook" : ""}`}>
        <header className="topbar">
          <nav className="crumbs" aria-label="Breadcrumb">
            {!embeddedMac && <><a className="crumb" href="#/">
              Library
            </a>
            <span className="crumb-sep">/</span></>}
            <span className="crumb crumb--current" aria-current="page">{state?.title ?? "…"}</span>
          </nav>
          <div className="segmented" role="tablist" aria-label="Lesson view">
            <button type="button" className={`segmented__item${notebook || workOpen ? "" : " segmented__item--active"}`}
              role="tab" aria-selected={!notebook && !workOpen}
              onClick={showCanvas}>Canvas</button>
            <button type="button" className={`segmented__item${notebook ? " segmented__item--active" : ""}`}
              role="tab" aria-selected={notebook} onClick={showNotebook}>
              <NotebookIcon /> Notebook
              {tutorEdit && <span className="notebook-tab__dot" title="Tutor edit available" aria-hidden="true" />}
            </button>
            <button type="button" className={`segmented__item${workOpen ? " segmented__item--active" : ""}`} role="tab" aria-selected={workOpen}
              aria-label={state?.coaching?.note ? "Independent work, tutor comment" : "Independent work"}
              onClick={showWork}>
              Independent work{state?.coaching?.note && <span className="work__dot" aria-hidden="true" />}
            </button>
          </div>
          <div className="classroom__mobile-views" role="group" aria-label="Lesson view">
            <button type="button" className="btn btn--secondary btn--small" aria-pressed={pane === "chat"}
              onClick={() => setPane("chat")}>Chat</button>
            <button type="button" className="btn btn--secondary btn--small" aria-pressed={pane === "canvas" && !notebook && !workOpen}
              onClick={showCanvas}>Canvas</button>
            <button type="button" className="btn btn--secondary btn--small" aria-pressed={pane === "canvas" && notebook}
              onClick={showNotebook}>Notebook{tutorEdit && <span className="notebook-tab__dot" title="Tutor edit available" aria-hidden="true" />}</button>
            <button type="button" className="btn btn--secondary btn--small" aria-pressed={pane === "canvas" && workOpen}
              aria-label={state?.coaching?.note ? "Independent work, tutor comment" : "Independent work"}
              onClick={showWork}>Work{state?.coaching?.note && <span className="work__dot" aria-hidden="true" />}</button>
          </div>
          <button type="button" className="btn btn--secondary btn--small classroom__assets" onClick={() => setAssetsOpen(true)}>Assets</button>
          <button type="button" className="btn btn--secondary btn--small"
            onClick={() => setSearching(true)}>Find equation</button>
          <a className="btn btn--secondary btn--small" href="#/bank" data-testid="open-bank" title="Saved cards: Revisit and Practice">
            Question bank{savedCards.size ? ` · ${savedCards.size}` : ""}
          </a>
          <button type="button" className="btn btn--secondary btn--small" aria-pressed={why !== null} title="Why does the tutor think this?"
            onClick={() => setWhy(why ? null : { focus: null })} data-testid="open-evidence">
            Evidence{observations?.observations.length ? ` · ${observations.observations.length}` : ""}
          </button>
          <button ref={connectionsButton} type="button" className="btn btn--secondary btn--small"
            aria-expanded={connectionsOpen} onClick={() => connectionsOpen ? closeConnections() : openConnections(null)}>
            Connections
          </button>
          <button type="button" className="model-chip" data-testid="model-chip" disabled={!canConfigure}
            title={canConfigure ? "Configure tutor models" : tutor?.readiness.detail ?? "Tutor"}
            onClick={() => setModelRoutingOpen(true)}>
            <span className={`status-dot${connection === "live" && !notReady ? "" : " status-dot--off"}`} />
            <strong>{label}</strong>
            {demo ? <span className="pill pill--demo">Demo</span> : provider ? <span className="meta">· {provider}</span> : null}
            {lastSwitch && <span className="model-chip__reason">{handoffLabel(lastSwitch.reason)}</span>}
          </button>
        </header>
        {diagnostic && <section className="classroom-diagnostic" aria-label="Goal diagnostic">
          {diagnosticFinished ? <strong role="status">Diagnostic finished</strong> : confirmFinish ? <>
            <span>Submitted answers stay in Study Plan. Unanswered skills stay untested in this diagnostic.</span>
            <button type="button" className="btn btn--primary btn--small" disabled={finishDisabled}
              onClick={() => void finishDiagnostic()}>{finishing ? "Finishing…" : "Finish diagnostic"}</button>
            <button type="button" className="btn btn--secondary btn--small" disabled={finishing} onClick={() => { setConfirmFinish(false); setFinishError(""); }}>Cancel</button>
          </> : <button type="button" className="btn btn--secondary btn--small" disabled={finishDisabled} onClick={() => setConfirmFinish(true)}>Finish early</button>}
          {finishError && !diagnosticFinished && <span role="alert">{finishError}</span>}
          {!embeddedMac && <a className="link-btn" href={`#/study/${encodeURIComponent(diagnostic.goalId)}`}>Back to study plan</a>}
        </section>}
        {state && <StudyTimer lessonId={lessonId} />}
        {saveError && <p className="form-error" role="alert">Couldn’t confirm the save. {saveError}</p>}
        <SplitPane initial={appearance.split / 100} left={chat} right={workspace}
          compactChat={notebook} value={view.view.split} onChange={view.setSplit}
          widerCanvasRequest={state?.widerCanvasRequest}
          canvasActive={!notebook && !workOpen && !work.historyView.preview && !work.historyView.undoReview}
          isCanvasInteracting={isCanvasInteracting} />
      </main>
      {modelRoutingOpen && tutor && <ModelRouting tutor={tutor} onClose={() => setModelRoutingOpen(false)}
        onSave={async (routing) => {
          const saved = await api.saveTutorRouting(routing);
          setTutor((current) => current && { ...current, ...saved });
        }} />}
      {assetsOpen && <AssetsPanel lessonId={lessonId} title={state?.title ?? ""} sequence={sequence}
        onClose={() => setAssetsOpen(false)} onReference={(ref) => void openAssetReference(ref)} onPlace={placeAsset} />}
      {glossaryOpen && <GlossaryDialog exchanges={glossary} onClose={() => setGlossaryOpen(false)} onSource={(messageId) => {
        setGlossaryOpen(false);
        openReply(messageId);
      }} />}
      {editor && <EquationEditor latex={editor.latex} display={editor.display} mathKeyboard={appearance.mathKeyboard}
        maxLength={MESSAGE_LIMIT - draft.length + editor.end - editor.start}
        onClose={() => setEditor(null)}
        onSave={(latex, display) => {
          const replacement = delimit(latex, display);
          const caret = editor.start + replacement.length;
          updateDraft(draft.slice(0, editor.start) + replacement + draft.slice(editor.end), { start: caret, end: caret });
          setEditor(null);
          requestAnimationFrame(() => input.current?.focus());
        }}
      />}
      {why && (
        <EvidencePanel
          data={observations}
          focus={why.focus}
          error={observationsError}
          onClose={() => setWhy(null)}
          onShowAll={() => setWhy({ focus: null })}
          onShowMessage={showMessage}
          onOpenAttempt={(attempt) => {
            setWhy(null);
            setNotebook(false);
            setWorkOpen(false);
            setPane("canvas");
            setAttemptTarget({ attempt });
          }}
          onCorrect={correctObservation}
        />
      )}
      {connectionsOpen && <LessonConnections lessonId={lessonId} seed={connectionSeed} onSeed={setConnectionSeed} onClose={closeConnections} />}
      {searching && <EquationSearch lessonId={lessonId} onClose={() => setSearching(false)} onSelect={showMatch} />}
    </div>
  );
}
