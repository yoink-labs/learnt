import { plainProse } from "@learnt/protocol/markdown";
import { Prose } from "../markdown/Prose.tsx";
import { useClassroomShortcut } from "../settings/appearance.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  centerOn,
  equationAt,
  STATUS_TEXT,
  conflictFor,
  edgePoint,
  LABEL_MAX,
  ZOOM_MIN,
  type ObjectCommandResult,
  type ChessSource,
  objectPreview,
  layoutObjects,
  panBy,
  pathToObject,
  placedBounds,
  screenToWorld,
  simplifyPath,
  tokenizeMath,
  visibleObjects,
  worldToScreen,
  zoomAt,
  commonIntersections,
  markBox,
  markPoint,
  pairwiseIntersections,
  ringCenter,
  ringCircle,
  type Attempt,
  type CanvasObject,
  type Conflict,
  type ObjectGeometry,
  type ObjectKind,
  type PlacedObject,
  type Point,
  type Viewport,
  type SelectionAttachment,
  type TutorViewEvent,
  type QuestionState,
  type Question,
} from "@learnt/protocol";
import { api, assetUrl, HttpError, newCommandId } from "../api.ts";
import { AttachButton, type AttachPicker } from "../attachments/AttachButton.tsx";
import type { PickedFile } from "../attachments/files.ts";
import { hasFileDrop, pastedPhotos, photoBox } from "./photoImport.ts";
import { followTutor, pauseFollowing, returnPosition, type TutorFollow } from "./follow.ts";
import { useCanvas } from "./useCanvas.ts";
import { KeyboardDrag, nudgeFor } from "./keyboardDrag.ts";
import { QuestionCard } from "./QuestionCard.tsx";
import type { HistoryStore, HistoryView } from "./historyStore.ts";
import { EquationEditor } from "../math/EquationEditor.tsx";
import { MathText } from "../math/MathText.tsx";
import { replaceEquation, type EquationTarget } from "../math/equationEdit.ts";
import { jumpNotice } from "../search/jump.ts";
import { ChessBoard, ChessSetup } from "../chess/ChessBoard.tsx";
import "./canvas.css";

const KIND_NAME: Record<ObjectKind, string> = { text: "Note", rect: "Box", ellipse: "Circle", arrow: "Arrow", pen: "Stroke", ring: "Ring", mark: "Candidate mark", image: "Photo", chess: "Chessboard" };
const nameOf = (o: CanvasObject) => o.transcription ? "Transcription line " + o.transcription.line : (o.kind === "text" && o.anchorId ? "Label" : KIND_NAME[o.kind]);
const NEW_SIZE: Record<"rect" | "ellipse", { width: number; height: number }> = {
  rect: { width: 180, height: 100 },
  ellipse: { width: 160, height: 160 },
};
const NOTE = { width: 200, height: 56 };
const LABEL = { width: 180, height: 40 };
/** Screen pixels within which a new mark snaps to a ring crossing. */
const SNAP_PX = 14;
/** World tolerance for "rings cross here" while drawing (hand-placed rings are rarely exact). */
const CROSS_TOLERANCE = 0.5;

export type Tool = "select" | "text" | "pen" | "arrow" | "mark";

const TOOLS: Array<{ id: Tool; label: string; key: string; hint: string; icon: ReactNode }> = [
  { id: "select", label: "Select", key: "V", hint: "Select and move", icon: <path d="M5 3l14 9-6.5 1.5L9 20z" /> },
  { id: "text", label: "Text", key: "T", hint: "Click blank space for a note, or an object to attach a label", icon: <path d="M4 6h16M12 6v13M9 19h6" /> },
  {
    id: "pen",
    label: "Pen",
    key: "P",
    hint: "Draw freehand",
    icon: (
      <>
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
      </>
    ),
  },
  {
    id: "arrow",
    label: "Arrow",
    key: "A",
    hint: "Drag between points or objects",
    icon: (
      <>
        <line x1="5" y1="19" x2="19" y2="5" />
        <polyline points="10 5 19 5 19 14" />
      </>
    ),
  },
  {
    id: "mark",
    label: "Mark",
    key: "M",
    hint: "Click to mark a candidate position (snaps to a crossing); click a mark to remove it",
    icon: (
      <>
        <circle cx="12" cy="12" r="7" />
        <path d="M9 9l6 6M15 9l-6 6" />
      </>
    ),
  },
];

type Drag =
  | { kind: "pan"; last: Point; pointerId: number }
  | { kind: "move"; id: string; start: Point; origin: Point; base: number; moved: boolean; pointerId: number }
  | { kind: "pen"; points: Point[]; pointerId: number }
  | { kind: "arrow"; from: Point; to: Point; fromId: string | null; pointerId: number };

/** The label editor: an existing object's label, or a new note / attached label not created yet. */
interface Editing {
  id: string | null;
  kind: ObjectKind;
  text: string;
  original: string;
  base: number;
  /** World box of the editor when the object isn't on screen (new text). */
  box: ObjectGeometry;
  /** New text only: stored position (relative to the anchor for a label). */
  anchorId?: string | null;
  stored?: Point;
}

const gesture = () => `gst_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
const isBoxLike = (o: CanvasObject | undefined) => !!o && !o.anchorId && o.kind !== "arrow" && o.kind !== "pen" && o.kind !== "mark";
const r1 = (n: number) => Math.round(n * 10) / 10;
const at = (p: Point) => `(${Math.round(p.x)}, ${Math.round(p.y)})`;

function scrollableMath(target: Element): boolean {
  const math = target.closest(".equation__typeset");
  const label = math?.closest(".cobj__label");
  return !!(math && label && (math.scrollWidth > math.clientWidth || label.scrollHeight > label.clientHeight));
}

function describe(o: CanvasObject, markName?: string): string {
  if (o.kind === "mark") return `Candidate mark ${markName ?? ""} at ${at(markPoint(o))}. Arrow keys move it; Delete removes it.`.replace("  ", " ");
  const label = o.text.trim() ? `“${o.text.trim()}”` : o.kind === "arrow" || o.kind === "pen" ? "" : "no label";
  const parts = [nameOf(o), label, o.createdBy === "tutor" ? "made by the tutor" : ""];
  if (o.transcription?.uncertainty) parts.push("Uncertain reading. " + o.transcription.uncertainty);
  if (o.kind === "ring") parts.push(`center ${at(ringCenter(o))}, radius ${r1(o.width / 2)}. Arrow keys move the center: Shift for 50, Option for 1`);
  if (o.createdBy === "learner" && o.author === "tutor") parts.push("last edited by the tutor");
  if (o.createdBy === "tutor" && o.author === "learner") parts.push("last edited by you");
  return parts.filter(Boolean).join(", ");
}

export interface CanvasPaneProps {
  lessonId: string;
  work: ReturnType<typeof useCanvas>;
  notebookLinks?: ReactNode;
  viewport: Viewport;
  selectedObjectId: string | null;
  /** A search result to land on: the object's stable ID and, from library search, the revision it was found at. */
  searchTarget?: { id: string; revision?: number; citation?: true; sequence?: number } | null;
  connection?: string;
  workDraftId?: string;
  /** Open this submitted attempt as it was graded (from the evidence view, S12). A new object each time. */
  attemptTarget?: { attempt: Attempt } | null;
  /** Open “Why does the tutor think this?” for an observation (S12). */
  onWhy?(observationId: string): void;
  /** S13: saved cards by question ID, saving one, and the question being saved. */
  savedCards?: ReadonlyMap<string, string>;
  onSaveQuestion?(questionId: string): void;
  savingQuestion?: string | null;
  onViewport(v: Viewport): void;
  onPan(phase: "start" | "end" | "step"): void;
  onSelect(id: string | null): void;
  /** Where the question card renders (above the composer in the chat column); inside the canvas when absent. */
  questionSlot?: HTMLElement | null;
  questionPaused?: boolean;
  diagnosticFinished?: boolean;
  questionTarget?: { id: string; version: number };
  draftScope?: string;
  pausedCriteria?: Question["criteria"];
  onPauseQuestion?(question: QuestionState): void;
  earlierQuestion?: QuestionState | null;
  askShortcut?: string;
  onConnect(object: CanvasObject): void;
  onAsk(attachment: SelectionAttachment): void;
  onTranscribe(attachment: SelectionAttachment): void;
  canTranscribe: boolean;
  onOpenReply(messageId: string): void;
  onKeptReplies(ids: Set<string>): void;
  onAttemptPreview(active: boolean): void;
  tutorFocus?: TutorViewEvent;
  tutorHighlight?: TutorViewEvent;
  restored: boolean;
}

export function CanvasPane({
  lessonId, connection, work, notebookLinks, viewport: workViewport, selectedObjectId, searchTarget, onViewport: saveViewport, onPan, onSelect, onTranscribe, canTranscribe,
  onAsk, onConnect, askShortcut, onOpenReply, onKeptReplies, onAttemptPreview, tutorFocus, tutorHighlight, restored, questionSlot, attemptTarget, onWhy, savedCards, onSaveQuestion, savingQuestion, workDraftId,
  questionPaused, diagnosticFinished, questionTarget, draftScope, pausedCriteria, onPauseQuestion, earlierQuestion,
}: CanvasPaneProps) {
  const [follow, setFollow] = useState<TutorFollow>({ mode: "idle" });
  const handledFocus = useRef(0);
  const blockedHighlight = useRef(0);
  const { sync, state, history, historyView, answers, answerView, beforeSubmit } = work;
  useEffect(() => {
    if (attemptTarget) void answers.open(attemptTarget.attempt);
  }, [attemptTarget, answers]);
  const preview = historyView.preview;
  const undoReview = historyView.undoReview;
  const undoPlan = undoReview?.plan;
  const undoAffected = undoPlan ? undoPlan.changes.length + undoPlan.affectedAttachments.length : 0;
  const [currentUndoPlan, setCurrentUndoPlan] = useState<typeof undoPlan>();
  const showProposedUndo = currentUndoPlan !== undoPlan;
  const undoHeading = useRef<HTMLElement>(null);
  useEffect(() => { undoHeading.current?.focus(); }, [undoPlan]);
  const readOnly = preview !== null || !!undoPlan;
  const attemptPreview = !!preview?.attempt;
  const [citationView, setCitationView] = useState<{ sequence: number; viewport?: Viewport } | null>(null);
  const citationPreview = !!searchTarget?.citation && !!preview && !preview.attempt && preview.sequence === citationView?.sequence;
  const viewport = citationPreview && citationView.viewport ? citationView.viewport : !readOnly && follow.mode === "following" ? follow.viewport : workViewport;
  const onViewport = useCallback((next: Viewport) => {
    if (citationPreview) {
      setCitationView((view) => view && { ...view, viewport: next });
      return;
    }
    setFollow(pauseFollowing);
    saveViewport(next);
  }, [saveViewport, citationPreview]);
  const svg = useRef<SVGSVGElement>(null);
  const photoPicker = useRef<AttachPicker>(null);
  const dropPoint = useRef<Point>();
  const importing = useRef(false);
  const [chessSetup, setChessSetup] = useState<{ busy: boolean; error: string } | null>(null);
  const [photoStatus, setPhotoStatus] = useState<{ busy: boolean; error?: string } | null>(null);
  const pendingImport = useRef<{ file: PickedFile; point: Point; commandId: string }[]>([]);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [tool, setTool] = useState<Tool>("select");
  const [drag, setDrag] = useState<Drag | null>(null);
  const [offsets, setOffsets] = useState<Record<string, Point>>({});
  const [editing, setEditing] = useState<Editing | null>(null);
  const textField = useRef<HTMLTextAreaElement>(null);
  const [equation, setEquation] = useState<EquationTarget | null>(null);
  const [noteEquation, setNoteEquation] = useState<{ note: Editing; target: EquationTarget; trigger: HTMLButtonElement } | null>(null);
  const noteEquationFocus = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (noteEquation) return;
    noteEquationFocus.current?.focus({ preventScroll: true });
    noteEquationFocus.current = null;
  }, [noteEquation]);
  const focusedResult = useRef<typeof searchTarget>(null);
  const [jumped, setJumped] = useState<string | null>(null);
  useEffect(() => {
    setCitationView(null);
    if (!searchTarget?.citation) return;
    let active = true;
    setJumped("Loading cited canvas revision…");
    void api.objectRevisions(lessonId, searchTarget.id).then(({ revisions }) => {
      if (!active) return;
      const cited = revisions.find((entry) => entry.revision === searchTarget.revision);
      if (!cited) {
        setJumped("Cited canvas revision unavailable.");
        return;
      }
      setCitationView({ sequence: cited.sequence });
      setJumped(null);
      void history.showVersion(cited.sequence);
    }).catch(() => { if (active) setJumped("Could not load the cited canvas revision."); });
    return () => { active = false; };
  }, [lessonId, searchTarget, history]);
  // Mirrors for handlers that run outside render (timers, blur after unmount).
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const vp = useRef(viewport);
  vp.current = viewport;

  useEffect(() => {
    const ids = new Set<string>();
    for (const object of Object.values(state.objects)) {
      if (!object.deleted && object.sourceMessageId) ids.add(object.sourceMessageId);
    }
    onKeptReplies(ids);
  }, [state.objects, onKeptReplies]);

  const live = visibleObjects(state);
  let displayed = preview ? (preview.objects ?? []) : live;
  if (undoPlan) {
    const undoObjects = new Map(live.map((object) => [object.id, object]));
    for (const { current, proposed } of undoPlan.changes) {
      const object = showProposedUndo ? proposed : current;
      if (object.deleted) undoObjects.delete(object.id);
      else undoObjects.set(object.id, object);
    }
    displayed = [...undoObjects.values()];
  }
  const source = displayed.filter((object) => object.id !== workDraftId);
  const rawById = new Map(source.map((o) => [o.id, o]));
  const placed = layoutObjects(
    readOnly ? source : source.map((o) => (offsets[o.id] ? { ...o, x: o.x + offsets[o.id]!.x, y: o.y + offsets[o.id]!.y } : o)),
  );
  // Labels draw over their anchors. Read each photo's lines in transcription order.
  const ordered = [
    ...placed.filter((o) => !o.anchorId),
    ...placed.filter((o) => o.anchorId && !o.transcription),
    ...placed.filter((o) => o.transcription).sort((a, b) =>
      (a.anchorId ?? "").localeCompare(b.anchorId ?? "") || a.transcription!.line - b.transcription!.line),
  ];
  const byId = new Map(placed.map((o) => [o.id, o]));
  useEffect(() => {
    if (!citationPreview || citationView.viewport || !searchTarget || !size.width || !svg.current?.clientWidth) return;
    const cited = byId.get(searchTarget.id);
    if (cited && !preview.loading) {
      setCitationView({ sequence: preview.sequence, viewport: centerOn(workViewport, placedBounds(cited), size) });
    }
  });
  const diagramPaused = pausedCriteria?.kind === "ring_intersection";
  const protectsDraft = (id: string) => !!diagramPaused
    && (state.objects[id]?.kind === "mark" || pausedCriteria.ringIds.includes(id));
  const undoLocked = !!historyView.history?.undo?.objectIds.some(protectsDraft);
  const redoLocked = !!historyView.history?.redo?.objectIds.some(protectsDraft);
  const selected = selectedObjectId && !readOnly && !protectsDraft(selectedObjectId) ? (byId.get(selectedObjectId) ?? null) : null;
  const askSelected = () => {
    if (selected && selected.revision > 0) {
      onAsk({ kind: "object", objectId: selected.id, revision: selected.revision, preview: objectPreview(selected) });
    }
  };
  useClassroomShortcut("ask", selected && selected.revision > 0 ? askShortcut : undefined, askSelected);
  // GPS rings: crossings recomputed from the drawn (possibly mid-drag) centers and radii.
  const rings = placed.filter((o) => o.kind === "ring");
  const marks = placed.filter((o) => o.kind === "mark");
  const markNames = new Map(marks.map((m, i) => [m.id, `P${i + 1}`]));
  const crossings = useMemo(() => ringCrossings(rings), [rings.map((r) => `${r.id}:${r.x}:${r.y}:${r.width}`).join("|")]); // eslint-disable-line react-hooks/exhaustive-deps
  const ringIndex = new Map(rings.map((r, i) => [r.id, i]));
  const conflicts = Object.values(state.conflicts).filter(({ objectId }) => !protectsDraft(objectId));
  const deleted = sync.lastDeleted ? state.objects[sync.lastDeleted] : undefined;

  useLayoutEffect(() => {
    const el = svg.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    onAttemptPreview(attemptPreview);
    if (attemptPreview) setFollow(pauseFollowing);
  }, [attemptPreview, onAttemptPreview]);

  const focusTarget = tutorFocus ? byId.get(tutorFocus.result.objectId) : null;
  useLayoutEffect(() => {
    // Consume navigation received in a historical view. Returning to live
    // must not trigger an old tutor move or highlight from that interval.
    if (readOnly) {
      handledFocus.current = Math.max(handledFocus.current, tutorFocus?.sequence ?? 0);
      blockedHighlight.current = Math.max(blockedHighlight.current, tutorHighlight?.sequence ?? 0);
      return;
    }
    if (!tutorFocus || tutorFocus.sequence <= handledFocus.current || !restored || state.sequence < tutorFocus.sequence) return;
    if (drag || !size.width || !size.height || !svg.current?.clientWidth) return;
    handledFocus.current = tutorFocus.sequence;
    if (!focusTarget || focusTarget.revision < tutorFocus.result.revision) return;
    const destination = centerOn(viewport, placedBounds(focusTarget), size);
    setFollow((previous) => followTutor(previous, { viewport: workViewport, selectedObjectId }, destination));
  });

  const returnToWork = () => {
    const origin = returnPosition(follow);
    if (!origin) return;
    setFollow({ mode: "idle" });
    saveViewport(origin.viewport);
    onSelect(origin.selectedObjectId);
  };

  useEffect(() => {
    if (searchTarget?.sequence !== undefined) void history.showVersion(searchTarget.sequence);
  }, [history, searchTarget]);

  useEffect(() => {
    if (!searchTarget || searchTarget.citation || searchTarget === focusedResult.current) return;
    if (searchTarget.sequence !== undefined && (!preview || preview.loading || preview.sequence !== searchTarget.sequence)) return;
    if (readOnly && searchTarget.sequence === undefined) {
      history.returnToLive();
      return;
    }
    const object = byId.get(searchTarget.id);
    if (!object || !size.width || !size.height || !svg.current?.clientWidth) return;
    focusedResult.current = searchTarget;
    setJumped(jumpNotice(searchTarget.revision, object.revision));
    onSelect(object.id);
    const photo = object.transcription && object.anchorId ? byId.get(object.anchorId) : undefined;
    if (photo && size.width >= 540) {
      const bounds = { x: Math.min(photo.x, object.x), y: Math.min(photo.y, object.y),
        width: Math.max(photo.x + photo.width, object.x + object.width) - Math.min(photo.x, object.x),
        height: Math.max(photo.y + photo.height, object.y + object.height) - Math.min(photo.y, object.y) };
      const zoom = Math.max(ZOOM_MIN, Math.min(1, (size.width - 44) / bounds.width, (size.height - 130) / bounds.height));
      onViewport(centerOn({ ...viewport, zoom }, bounds, size));
    } else {
      onViewport(centerOn(viewport, placedBounds(object), size));
    }
    svg.current.querySelector<SVGGElement>(`[data-object-id="${CSS.escape(object.id)}"]`)?.focus();
  });

  // Wheel: scroll pans, pinch / Ctrl or ⌘ + wheel zooms at the cursor. Non-passive so the page doesn't scroll.
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const target = e.target as Element;
      if (!e.ctrlKey && !e.metaKey && (scrollableMath(target) || target.closest("[data-kept-content]"))) return;
      e.preventDefault();
      onPan("step");
      const rect = el.getBoundingClientRect();
      const at = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      if (e.ctrlKey || e.metaKey) onViewport(zoomAt(vp.current, Math.exp(-e.deltaY * 0.01), at));
      else onViewport(panBy(vp.current, -e.deltaX, -e.deltaY));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onViewport, onPan]);

  const local = (e: { clientX: number; clientY: number }): Point => {
    const rect = svg.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const flushPhotos = async () => {
    if (readOnly || importing.current || !pendingImport.current.length) return;
    importing.current = true;
    setPhotoStatus({ busy: true });
    try {
      while (pendingImport.current.length) {
        const next = pendingImport.current[0]!;
        const { file, ...importSource } = next.file;
        const asset = await api.uploadImage(file);
        const receipt = await api.command<ObjectCommandResult>(lessonId, {
          commandId: next.commandId, kind: "object.create", importSource,
          object: { kind: "image", ...photoBox(asset, next.point), assetHash: asset.hash },
        });
        pendingImport.current.shift();
        setTool("select");
        onSelect(receipt.result.objectId);
      }
      svg.current?.focus();
      setPhotoStatus(null);
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 0) pendingImport.current = [];
      setPhotoStatus({ busy: false, error: error instanceof Error ? error.message : "Could not import the photo." });
    } finally {
      importing.current = false;
    }
  };

  const addChess = async (chessSource: ChessSource) => {
    setChessSetup({ busy: true, error: "" });
    const { x, y } = screenToWorld(viewport, { x: 18, y: 104 });
    const width = Math.max(284, Math.min(630, (size.width - 36) / viewport.zoom));
    const height = width < 438 ? width + 235 : Math.max(390, width * 0.68);
    try {
      await api.command<ObjectCommandResult>(lessonId, {
        commandId: newCommandId(), kind: "object.create", chessSource,
        object: { kind: "chess", x, y, width, height },
      });
      setChessSetup(null);
      setTool("select");
      onSelect(null);
    } catch (error) {
      setChessSetup({ busy: false, error: error instanceof Error ? error.message : "Could not add the board." });
    }
  };

  const importPhotos = (files: PickedFile[]) => {
    const origin = dropPoint.current ?? screenToWorld(viewport, { x: 36, y: 112 });
    dropPoint.current = undefined;
    pendingImport.current.push(...files.map((file, index) => ({
      file, commandId: newCommandId(), point: { x: origin.x + index * 34, y: origin.y + index * 34 },
    })));
    void flushPhotos();
  };

  const retryPhotos = useRef(flushPhotos);
  retryPhotos.current = flushPhotos;
  useEffect(() => { if (connection === "live") void retryPhotos.current(); }, [connection]);

  /** The topmost object under a client point (pointer capture hides it from e.target). */
  const objectAt = (e: { clientX: number; clientY: number }): PlacedObject | undefined => {
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      const id = (el as Element).closest?.("[data-object-id]")?.getAttribute("data-object-id");
      if (id && byId.has(id)) return byId.get(id);
    }
    return undefined;
  };

  // ------------------------------------------------------------ edits

  // Keyboard equivalent of dragging: arrow presses on one object coalesce into one move (one gesture).
  const keyboard = useMemo(
    () =>
      new KeyboardDrag({
        newGestureId: gesture,
        commit: (id, off, gestureId, baseRevision) => {
          const o = visibleObjects(sync.state).find((v) => v.id === id);
          if (o) sync.update(id, { x: o.x + off.x, y: o.y + off.y }, { gestureId, baseRevision });
        },
        onOffset: (id, off) => {
          const { [id]: _done, ...rest } = offsetsRef.current;
          const next = off ? { ...rest, [id]: off } : rest;
          offsetsRef.current = next;
          setOffsets(next);
        },
      }),
    [sync],
  );
  const flushNudge = useCallback(() => keyboard.flush(), [keyboard]);
  beforeSubmit.current = flushNudge;

  useEffect(() => flushNudge, [flushNudge]);

  // History scrubbing drops in-progress gestures. Live undo review keeps text drafts.
  useEffect(() => {
    if (!readOnly) return;
    flushNudge();
    setDrag(null);
    if (!preview) return;
    setEditing(null);
    setEquation(null);
    setNoteEquation(null);
  }, [readOnly, preview, flushNudge]);

  const addShape = (kind: "rect" | "ellipse") => {
    flushNudge();
    history.returnToLive();
    const { width, height } = NEW_SIZE[kind];
    const center = screenToWorld(viewport, { x: size.width / 2, y: size.height / 2 });
    const box = { x: Math.round(center.x - width / 2), y: Math.round(center.y - height / 2), width, height };
    const id = sync.create(kind, box, "", {}, gesture());
    onSelect(id);
    setEditing({ id, kind, text: "", original: "", base: 1, box });
  };

  /** Open the editor for new text at a world point: a label when it lands on a box-like object, else a free note. */
  const startNewText = (w: Point, target: PlacedObject | undefined) => {
    const anchor = isBoxLike(target) ? target! : undefined;
    const dims = anchor ? LABEL : NOTE;
    const box = { x: Math.round(w.x), y: Math.round(w.y - (anchor ? dims.height / 2 : 0)), ...dims };
    const stored = anchor ? { x: box.x - anchor.x, y: box.y - anchor.y } : { x: box.x, y: box.y };
    setEditing({ id: null, kind: "text", text: "", original: "", base: 0, box, anchorId: anchor?.id ?? null, stored });
  };

  /** Attach a label to the selected object, just above its top-right. */
  const labelSelected = () => {
    if (!selected || !isBoxLike(selected)) return;
    flushNudge();
    const box = { x: Math.round(selected.x + selected.width * 0.55), y: Math.round(selected.y - LABEL.height - 8), ...LABEL };
    setEditing({ id: null, kind: "text", text: "", original: "", base: 0, box, anchorId: selected.id, stored: { x: box.x - selected.x, y: box.y - selected.y } });
  };

  const editObject = (o: PlacedObject): Editing => ({
    id: o.id, kind: o.kind, text: o.text, original: o.text, base: sync.baseRevision(o.id), box: placedBounds(o),
  });

  const startEditing = (o: PlacedObject) => {
    if (readOnly || protectsDraft(o.id) || o.kind === "arrow" || o.kind === "pen" || o.kind === "mark") return;
    flushNudge();
    setEditing(editObject(o));
  };

  const saveLabel = (ed: Editing) => {
    // A label edit is based on the revision that was showing when editing began.
    if (ed.id && ed.text !== ed.original) sync.update(ed.id, { text: ed.text }, { baseRevision: ed.base, gestureId: gesture() });
  };

  /** One completed text edit = one history step. */
  const commitEditing = (returnFocus = false) => {
    const ed = editingRef.current;
    if (!ed) return;
    editingRef.current = null; // once, even if blur follows
    setEditing(null);
    let id = ed.id;
    const line = id ? rawById.get(id)?.transcription : undefined;
    if (line && line.format !== "text") {
      const value = ed.text.trim();
      const tokens = tokenizeMath(value);
      const token = tokens.length === 1 && tokens[0]?.kind === "math" ? tokens[0] : null;
      ed.text = "$$" + (token?.latex ?? value) + "$$";
    }
    if (id === null) {
      if (ed.text.trim()) {
        id = sync.create("text", { ...ed.stored!, width: ed.box.width, height: ed.box.height }, ed.text, ed.anchorId ? { anchorId: ed.anchorId } : {}, gesture());
        onSelect(id);
        setTool("select");
      }
    } else saveLabel(ed);
    if (returnFocus && id) requestAnimationFrame(() => svg.current?.querySelector<SVGGElement>(`[data-object-id="${CSS.escape(id!)}"]`)?.focus());
    else if (returnFocus) svg.current?.focus();
  };

  const remove = (id: string) => {
    if (protectsDraft(id)) return;
    flushNudge();
    setEditing(null);
    sync.delete(id, { gestureId: gesture() });
    onSelect(null);
    svg.current?.focus();
  };

  /** A candidate mark at a world point: one gesture. */
  const placeMark = (p: Point) => {
    if (diagramPaused) return;
    flushNudge();
    history.returnToLive();
    sync.create("mark", markBox({ x: r1(p.x), y: r1(p.y) }), "", {}, gesture());
  };

  /** The crossing nearest a world point, within the snap distance on screen. */
  const snapToCrossing = (w: Point): Point => {
    let best: Point = w;
    let dist = SNAP_PX / viewport.zoom;
    for (const c of crossings.points) {
      const d = Math.hypot(c.p.x - w.x, c.p.y - w.y);
      if (d <= dist) {
        dist = d;
        best = c.p;
      }
    }
    return best;
  };

  /** The mark already on a crossing, if any. */
  const markAt = (p: Point) => marks.find((m) => Math.hypot(markPoint(m).x - p.x, markPoint(m).y - p.y) <= 1);

  /** Keyboard: Enter on a crossing marks it, or removes the mark that is there. */
  const toggleCrossing = (p: Point) => {
    if (readOnly || diagramPaused) return;
    const there = markAt(p);
    if (there) {
      flushNudge();
      sync.delete(there.id, { gestureId: gesture() });
    } else {
      placeMark(p);
    }
  };

  /** Check my answer: commit any pending edit, then submit the marks on the canvas. */
  const checkAnswer = () => {
    const q = answers.current;
    if (!q || questionPaused || diagnosticFinished || earlierQuestion) return;
    if (editingRef.current) commitEditing();
    flushNudge();
    void answers.submit(q.question.id, q.question.version, () =>
      visibleObjects(sync.state)
        .filter((o) => o.kind === "mark")
        .map((o) => o.id),
      () => Object.fromEntries(visibleObjects(sync.state).map((o) => [o.id, o.revision])),
    );
  };

  const chooseTool = (t: Tool) => {
    if (preview?.attempt || (diagramPaused && t === "mark")) return;
    if (readOnly) history.returnToLive();
    commitEditing();
    flushNudge();
    setTool(t);
  };

  // ------------------------------------------------------------ pointer

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || drag || (e.target as Element).closest("[data-reply-link], [data-chess-interactive], .prose a, .equation__edit, .equation__copy")) return;
    if (scrollableMath(e.target as Element)) return;
    if (editing) commitEditing();
    flushNudge();
    const target = (e.target as Element).closest<SVGGElement>("[data-object-id]");
    const o = target ? byId.get(target.dataset.objectId!) : undefined;
    const w = screenToWorld(viewport, local(e));
    e.preventDefault();
    if (!readOnly && tool === "text") {
      startNewText(w, o);
      return;
    }
    if (!readOnly && !diagramPaused && tool === "mark") {
      // Click a mark to remove it; anywhere else places one (snapped to a nearby crossing).
      // Keep keyboard focus on the canvas so shortcuts (V, Esc, ⌘Z) still work.
      e.currentTarget.focus({ preventScroll: true });
      if (o?.kind === "mark") remove(o.id);
      else placeMark(snapToCrossing(w));
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    if (!readOnly && tool === "pen") {
      onSelect(null);
      setDrag({ kind: "pen", points: [w], pointerId: e.pointerId });
      return;
    }
    if (!readOnly && tool === "arrow") {
      onSelect(null);
      setDrag({ kind: "arrow", from: w, to: w, fromId: isBoxLike(o) ? o!.id : null, pointerId: e.pointerId });
      return;
    }
    const raw = o ? rawById.get(o.id) : undefined;
    if (o && raw && !readOnly && !protectsDraft(o.id)) {
      onSelect(o.id);
      target!.focus({ preventScroll: true });
      setDrag({ kind: "move", id: o.id, start: w, origin: { x: raw.x, y: raw.y }, base: sync.baseRevision(o.id), moved: false, pointerId: e.pointerId });
    } else {
      if (!readOnly) onSelect(null);
      e.currentTarget.focus({ preventScroll: true });
      onPan("start");
      setDrag({ kind: "pan", last: local(e), pointerId: e.pointerId });
    }
  };

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const p = local(e);
    if (drag.kind === "pan") {
      if (p.x === drag.last.x && p.y === drag.last.y) return;
      onViewport(panBy(viewport, p.x - drag.last.x, p.y - drag.last.y));
      setDrag({ ...drag, last: p });
      return;
    }
    const w = screenToWorld(viewport, p);
    if (drag.kind === "pen") {
      const last = drag.points.at(-1)!;
      if (Math.hypot(w.x - last.x, w.y - last.y) * viewport.zoom >= 1.5) setDrag({ ...drag, points: [...drag.points, w] });
      return;
    }
    if (drag.kind === "arrow") {
      setDrag({ ...drag, to: w });
      return;
    }
    const dx = Math.round(w.x - drag.start.x);
    const dy = Math.round(w.y - drag.start.y);
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 2) return;
    setOffsets((all) => ({ ...all, [drag.id]: { x: dx, y: dy } }));
    if (!drag.moved) setDrag({ ...drag, moved: true });
  };

  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (drag.kind === "pan") onPan("end");
    const cancelled = e.type !== "pointerup";
    if (drag.kind === "move" && drag.moved) {
      const off = offsets[drag.id];
      // One drag = one gesture = one history step.
      if (!cancelled && !protectsDraft(drag.id) && off && (off.x || off.y)) {
        sync.update(drag.id, { x: drag.origin.x + off.x, y: drag.origin.y + off.y }, { gestureId: gesture(), baseRevision: drag.base });
      }
      setOffsets(({ [drag.id]: _done, ...rest }) => rest);
    } else if (drag.kind === "pen" && !cancelled) {
      const pts = drag.points.length > 1 ? drag.points : [drag.points[0]!, { x: drag.points[0]!.x + 1, y: drag.points[0]!.y + 1 }];
      const simple = simplifyPath(pts, 1.2 / viewport.zoom);
      const { points, ...box } = pathToObject(simple.length > 1 ? simple : pts);
      sync.create("pen", box, "", { points }, gesture());
    } else if (drag.kind === "arrow" && !cancelled) {
      const end = objectAt(e);
      const toId = isBoxLike(end) && end!.id !== drag.fromId ? end!.id : null;
      const long = Math.hypot(drag.to.x - drag.from.x, drag.to.y - drag.from.y) * viewport.zoom >= 8;
      if (long || toId) {
        const { points, ...box } = pathToObject([drag.from, drag.to]);
        const id = sync.create("arrow", box, "", { points, ...(drag.fromId ? { fromId: drag.fromId } : {}), ...(toId ? { toId } : {}) }, gesture());
        onSelect(id);
      }
    }
    setDrag(null);
  };

  // ------------------------------------------------------------ keyboard

  /** Shortcuts for the whole pane (tools, undo); typing in the label editor keeps its own. */
  const onPaneKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.target as Element).closest(".canvas__edit-form, .equation-dialog, .equation__typeset, .equation__edit, .equation__copy, [data-chess-interactive]")) return;
    const typing = (e.target as HTMLElement).closest("textarea, input");
    const mod = e.metaKey || e.ctrlKey;
    if (typing && !(e.target as HTMLElement).matches("input[type=range]")) return;
    if (mod && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      if (e.shiftKey ? redoLocked : undoLocked) return;
      if (editing) commitEditing();
      flushNudge();
      void (e.shiftKey ? history.redo() : history.undo());
      return;
    }
    if (mod && (e.key === "y" || e.key === "Y")) {
      e.preventDefault();
      if (redoLocked) return;
      flushNudge();
      void history.redo();
      return;
    }
    if (readOnly && e.key === "Escape") {
      e.preventDefault();
      history.returnToLive();
      svg.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    if (editing || e.metaKey || e.ctrlKey || (e.target as Element).closest(".equation__typeset, .equation__edit, .equation__copy, [data-chess-interactive]")) return;
    const step = nudgeFor(e);
    if (step) {
      e.preventDefault();
      if (!selected) {
        onPan("step");
        onViewport(panBy(viewport, -Math.sign(step.x) * 60, -Math.sign(step.y) * 60));
        return;
      }
      // Keyboard equivalent of dragging (a ring's center, a mark, any object): one gesture after a pause.
      keyboard.nudge(selected.id, sync.baseRevision(selected.id), step);
      return;
    }
    const key = e.key.toLowerCase();
    const shortcut = TOOLS.find((t) => t.key.toLowerCase() === key);
    if (shortcut && !e.altKey) {
      e.preventDefault();
      chooseTool(shortcut.id);
    } else if (readOnly) {
      return;
    } else if (selected && key === "l") {
      e.preventDefault();
      labelSelected();
    } else if (selected && (e.key === "Enter" || e.key === "F2")) {
      e.preventDefault();
      startEditing(selected);
    } else if (selected && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      remove(selected.id);
    } else if (e.key === "Escape") {
      flushNudge();
      if (tool !== "select") setTool("select");
      else onSelect(null);
      svg.current?.focus();
    } else if (e.key === "+" || e.key === "=") {
      onViewport(zoomAt(viewport, 1.2, { x: size.width / 2, y: size.height / 2 }));
    } else if (e.key === "-" || e.key === "_") {
      onViewport(zoomAt(viewport, 1 / 1.2, { x: size.width / 2, y: size.height / 2 }));
    } else if (e.key === "0") {
      onViewport(zoomAt(viewport, 1 / viewport.zoom, { x: size.width / 2, y: size.height / 2 }));
    }
  };

  // ------------------------------------------------------------ render

  const z = viewport.zoom;
  const editingObject = editing?.id ? byId.get(editing.id) : undefined;
  const editingProseLine = editingObject?.transcription?.format === "text";
  const editorWorld = editingObject ? placedBounds(editingObject) : (editing?.box ?? null);
  const editorBox = editorWorld ? worldToScreen(viewport, editorWorld) : null;
  const changeText = (text: string) => {
    const current = editingRef.current;
    if (!current || text.length > LABEL_MAX) return;
    const next = { ...current, text };
    editingRef.current = next;
    setEditing(next);
  };
  const openEquation = () => {
    const el = textField.current!;
    setEquation(equationAt(el.value, el.selectionStart, el.selectionEnd));
  };
  const closeEquation = () => {
    setEquation(null);
    requestAnimationFrame(() => textField.current?.focus());
  };
  const closeNoteEquation = () => {
    noteEquationFocus.current = noteEquation?.trigger ?? null;
    setNoteEquation(null);
  };
  const steps = history.steps;
  const graded = preview?.attempt ? gradedMarks(preview.attempt) : null;

  const renderObject = (o: PlacedObject) => {
    const isSelected = o.id === selected?.id;
    const highlighted = !readOnly && tutorHighlight && tutorHighlight.sequence > blockedHighlight.current
      && tutorHighlight.result.objectId === o.id && tutorHighlight.result.revision === o.revision;
    const tutor = o.createdBy === "tutor" || o.author === "tutor";
    const note = o.kind === "text" && !o.transcription && !o.chess;
    const onEditEquation = note && !readOnly && !editing ? (target: EquationTarget, trigger: HTMLButtonElement) => {
      flushNudge();
      onSelect(o.id);
      setNoteEquation({ note: editObject(o), target, trigger });
    } : undefined;
    const cls = [
      "cobj",
      `cobj--${o.kind}`,
      o.anchorId ? "cobj--label" : "",
      tutor ? "cobj--tutor" : "",
      isSelected ? "cobj--selected" : "",
      offsets[o.id] ? "cobj--moving" : "",
      !readOnly && conflictFor(state, o.id) ? "cobj--conflict" : "",
      o.kind === "ring" ? `cobj--ring-${(ringIndex.get(o.id) ?? 0) % RING_COLORS}` : "",
      graded && o.kind === "mark" ? (graded.get(o.id) ? "cobj--hit" : graded.has(o.id) ? "cobj--miss" : "") : "",
    ].join(" ");
    const bounds = placedBounds(o);
    const anchor = o.anchorId ? byId.get(o.anchorId) : undefined;
    return (
      <g
        key={o.id}
        className={cls}
        data-object-id={o.id}
        data-author={o.author}
        tabIndex={readOnly ? -1 : 0}
        role={readOnly ? "img" : o.chess || note ? "group" : "button"}
        aria-pressed={readOnly || o.chess || note ? undefined : isSelected}
        aria-current={!readOnly && note && isSelected ? "true" : undefined}
        aria-label={describe(o, markNames.get(o.id)) + (graded?.has(o.id) ? (graded.get(o.id) ? ". Graded: on every ring" : ". Graded: not on every ring") : "")}
        onFocus={() => {
          if (!readOnly && selectedObjectId !== o.id) {
            flushNudge();
            onSelect(o.id);
          }
        }}
      >
        {anchor && !o.transcription && <Tether label={o} anchor={anchor} />}
        {o.kind === "image" && o.assetHash && (
          <>
            <rect x={o.x} y={o.y} width={o.width} height={o.height} className="cobj__photo-frame" rx={4} />
            <image href={assetUrl(o.assetHash)} x={o.x} y={o.y} width={o.width} height={o.height} />
            <text x={o.x} y={o.y - 12} className="cobj__photo-caption">{o.text || "Original photo"}</text>
          </>
        )}
        {o.chess && (
          <foreignObject x={o.x} y={o.y} width={o.width} height={o.height} onDoubleClick={(event) => event.stopPropagation()}>
            <ChessBoard key={readOnly ? o.revision : o.id} object={{ ...o, chess: o.chess }} readOnly={readOnly} />
          </foreignObject>
        )}
        {o.kind === "rect" && <rect x={o.x} y={o.y} width={o.width} height={o.height} rx={10} className="cobj__shape" />}
        {o.kind === "ellipse" && (
          <ellipse cx={o.x + o.width / 2} cy={o.y + o.height / 2} rx={o.width / 2} ry={o.height / 2} className="cobj__shape" />
        )}
        {o.kind === "text" && (
          <>
            <rect x={o.x} y={o.y} width={o.width} height={o.height} rx={6} className="cobj__note" />
            {tutor && <line x1={o.x + 1.5} y1={o.y + 4} x2={o.x + 1.5} y2={o.y + o.height - 4} className="cobj__margin" />}
          </>
        )}
        {o.transcription && (readOnly || editing?.id !== o.id) && (
          <foreignObject x={o.x} y={o.y} width={o.width} height={o.height} pointerEvents="none">
            <div className="cobj__transcription">
              <span className="cobj__line-number">{o.transcription.line}</span>
              <div className="cobj__line-content">
                {o.transcription.format === "text"
                  ? <div className="cobj__line-text">{o.text}</div>
                  : <MathText text={o.text} />}
                {o.transcription.uncertainty && <span className="cobj__uncertain">Check this reading</span>}
              </div>
            </div>
          </foreignObject>
        )}
        {o.kind === "pen" && <Stroke o={o} />}
        {o.kind === "ring" && (
          <RingShape o={o} tutor={tutor} selected={isSelected} z={z} labels={placed.filter((l) => l.anchorId === o.id)} />
        )}
        {o.kind === "mark" && <MarkShape o={o} name={markNames.get(o.id) ?? ""} grade={graded?.get(o.id)} />}
        {o.kind === "arrow" && o.ends && (
          <>
            <line x1={o.ends[0].x} y1={o.ends[0].y} x2={o.ends[1].x} y2={o.ends[1].y} className="cobj__hit" />
            <line
              x1={o.ends[0].x}
              y1={o.ends[0].y}
              x2={o.ends[1].x}
              y2={o.ends[1].y}
              className="cobj__line"
              markerEnd={`url(#${tutor ? "head-tutor" : "head"}-${lessonId})`}
            />
          </>
        )}
        {!o.transcription && (o.kind === "text" || o.kind === "rect" || o.kind === "ellipse") && (readOnly || editing?.id !== o.id) && (
          <foreignObject x={o.x} y={o.y} width={o.width} height={o.sourceMessageId ? Math.max(1, o.height - 34) : o.height} pointerEvents={o.sourceMessageId || tutor ? "auto" : "none"}>
            <div data-kept-content={o.sourceMessageId ? "" : undefined} className={`cobj__label cobj__label--${o.kind}${o.anchorId ? " cobj__label--attached" : ""}`}>
              {tutor && <span className="badge badge--tutor cobj__badge">Tutor</span>}
              {o.text ? <div className="cobj__text">{tutor || o.sourceMessageId
                ? <Prose text={o.text} copy={note && !readOnly} onEditEquation={onEditEquation} />
                : <MathText text={o.text} copy={note && !readOnly} onEditEquation={onEditEquation} />}</div> : <span className="cobj__placeholder">{o.kind === "text" ? "Empty note" : ""}</span>}
            </div>
          </foreignObject>
        )}
        {(o.kind === "pen" || o.kind === "arrow") && tutor && (
          <foreignObject x={bounds.x} y={bounds.y - 22} width={52} height={20} pointerEvents="none">
            <span className="badge badge--tutor cobj__badge">Tutor</span>
          </foreignObject>
        )}
        {o.sourceMessageId && (
          <foreignObject x={o.x + 10} y={o.y + o.height - 32} width={Math.max(1, o.width - 20)} height={29}>
            <button type="button" className="link-btn cobj__backlink" data-reply-link
              onKeyDown={(event) => event.stopPropagation()} onFocus={(event) => event.stopPropagation()}
              onClick={() => onOpenReply(o.sourceMessageId!)}>↗ Original exchange</button>
          </foreignObject>
        )}
        {highlighted && (
          <rect x={bounds.x - 10 / z} y={bounds.y - 10 / z} width={bounds.width + 20 / z}
            height={bounds.height + 20 / z} rx={6 / z} className="cobj__highlight" strokeWidth={3 / z}>
            <title>Highlighted by the tutor</title>
          </rect>
        )}
        {isSelected && o.kind !== "ring" && (
          <rect
            x={bounds.x - 5 / z}
            y={bounds.y - 5 / z}
            width={bounds.width + 10 / z}
            height={bounds.height + 10 / z}
            rx={4 / z}
            className="cobj__selection"
            strokeWidth={1.5 / z}
            strokeDasharray={`${4 / z} ${3 / z}`}
          />
        )}
      </g>
    );
  };

  return (
    <section
      className={`canvas canvas--live canvas--tool-${tool}${readOnly ? " canvas--preview" : ""}`}
      aria-label="Canvas"
      onKeyDown={onPaneKeyDown}
      onPaste={(event) => {
        const editingText = event.target instanceof Element
          && !!event.target.closest("input, textarea, [contenteditable], math-field");
        const files = pastedPhotos(event.clipboardData, editingText);
        if (readOnly || !files.length) return;
        event.preventDefault();
        dropPoint.current = undefined;
        photoPicker.current?.select(files);
      }}
      onDragOver={(event) => {
        if (!hasFileDrop(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = readOnly || importing.current ? "none" : "copy";
      }}
      onDrop={(event) => {
        if (!hasFileDrop(event.dataTransfer) && !event.dataTransfer.files.length) return;
        event.preventDefault();
        if (!readOnly) {
          dropPoint.current = screenToWorld(viewport, local(event));
          photoPicker.current?.select(Array.from(event.dataTransfer.files));
        }
      }}
    >
      <svg
        ref={svg}
        className={`canvas__svg${drag?.kind === "pan" ? " canvas__svg--panning" : ""}`}
        tabIndex={0}
        role="application"
        aria-roledescription="canvas"
        aria-label={
          readOnly
            ? "Canvas history preview, read-only. Escape returns to the live canvas."
            : "Lesson canvas. Tools: V select, T text, P pen, A arrow, M mark a candidate. Drag or scroll to pan, pinch or Ctrl-scroll to zoom. Tab to an object; arrow keys move it, Enter edits its label, L attaches a label, Delete removes it. Cmd-Z undoes one step."
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onLostPointerCapture={onPointerUp}
        onKeyDown={onKeyDown}
        onDoubleClick={(e) => {
          if (tool !== "select" || (e.target as Element).closest(".equation__edit, .equation__copy")) return;
          const target = (e.target as Element).closest<SVGGElement>("[data-object-id]");
          const o = target ? byId.get(target.dataset.objectId!) : undefined;
          if (o) startEditing(o);
        }}
      >
        <defs>
          <pattern id={`dots-${lessonId}`} width={20} height={20} patternUnits="userSpaceOnUse">
            <circle cx={1} cy={1} r={1.1 / z} className="canvas__dot" />
          </pattern>
          <marker id={`head-${lessonId}`} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={8} markerHeight={8} orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" className="cobj__head" />
          </marker>
          <marker id={`head-tutor-${lessonId}`} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={8} markerHeight={8} orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" className="cobj__head cobj__head--tutor" />
          </marker>
        </defs>
        <g transform={`scale(${z}) translate(${-viewport.x} ${-viewport.y})`}>
          {z >= 0.35 && (
            <rect x={viewport.x} y={viewport.y} width={size.width / z} height={size.height / z} fill={`url(#dots-${lessonId})`} pointerEvents="none" />
          )}
          {ordered.filter((o) => o.kind !== "mark").map(renderObject)}
          {rings.length > 1 && (
            <Crossings
              crossings={crossings}
              names={rings.map((r) => r.text.trim() || "a ring")}
              marked={(p) => !!markAt(p)}
              interactive={!readOnly && !diagramPaused}
              onToggle={toggleCrossing}
              onFocus={() => {
                flushNudge();
                onSelect(null);
              }}
            />
          )}
          {ordered.filter((o) => o.kind === "mark").map(renderObject)}
          {drag?.kind === "pen" && (
            <polyline points={drag.points.map((p) => `${p.x},${p.y}`).join(" ")} className="cobj__stroke cobj__stroke--draft" />
          )}
          {drag?.kind === "arrow" && (
            <line x1={drag.from.x} y1={drag.from.y} x2={drag.to.x} y2={drag.to.y} className="cobj__line cobj__line--draft" markerEnd={`url(#head-${lessonId})`} />
          )}
        </g>
      </svg>

      {!readOnly && editing && editorBox && editorWorld && (
        <div
          className="canvas__edit-form"
          style={{
            left: editorBox.x,
            top: editorBox.y,
            width: Math.max(120, editorWorld.width * z),
          }}
          onBlur={(e) => {
            // History controls operate on committed revisions. Keep the open draft through review.
            if (e.relatedTarget instanceof Element && e.relatedTarget.closest("[data-canvas-history-action]")) return;
            if (!equation && !e.currentTarget.contains(e.relatedTarget)) commitEditing();
          }}
        >
          <textarea
            ref={textField}
            className={`canvas__editor canvas__editor--${editing.kind}`}
            aria-label={editingProseLine ? "Transcription text" : editingObject?.transcription ? "Transcription LaTeX" : editing.id ? `Label for ${KIND_NAME[editing.kind].toLowerCase()}` : editing.anchorId ? "New label" : "New note"}
            placeholder={editing.id ? "" : editing.anchorId ? "Label…" : "Type a note…"}
            maxLength={LABEL_MAX}
            autoFocus
            value={editing.text}
            style={{ height: Math.max(32, editorWorld.height * z), fontSize: `${14 * z}px` }}
            onChange={(e) => changeText(e.target.value)}
            onKeyDown={(e) => {
              if (!editingProseLine && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") {
                e.preventDefault();
                openEquation();
              } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitEditing(true);
              } else if (e.key === "Escape") {
                e.preventDefault();
                editingRef.current = null;
                setEditing(null);
                svg.current?.focus();
              }
            }}
          />
          {!editingProseLine && <div className="canvas__equation-entry">
            <button type="button" className="btn btn--secondary btn--small" onClick={openEquation}>Equation</button>
            {tokenizeMath(editing.text, true).some((token) => token.kind === "math") &&
              <div className="math-preview">{editingObject && (editingObject.createdBy === "tutor" || editingObject.author === "tutor" || editingObject.sourceMessageId) && !editingObject.transcription
                ? <Prose text={editing.text} provisional onEditEquation={editing.kind === "text" ? setEquation : undefined} />
                : <MathText text={editing.text} provisional onEditEquation={editing.kind === "text" && !editingObject?.transcription ? setEquation : undefined} />}</div>}
          </div>}
          {equation && <EquationEditor latex={equation.latex} display={equation.display}
            quotePrefixes={equation.quotePrefixes}
            maxLength={LABEL_MAX - editing.text.length + equation.end - equation.start}
            onClose={closeEquation}
            onSave={(latex, block) => {
              const edit = replaceEquation(editing.text, equation, latex, block);
              changeText(edit.text);
              closeEquation();
              requestAnimationFrame(() => textField.current?.setSelectionRange(edit.start, edit.end));
            }} />}
        </div>
      )}
      {!readOnly && noteEquation && <EquationEditor latex={noteEquation.target.latex} display={noteEquation.target.display}
        quotePrefixes={noteEquation.target.quotePrefixes}
        maxLength={LABEL_MAX - noteEquation.note.text.length + noteEquation.target.end - noteEquation.target.start}
        onClose={closeNoteEquation}
        onSave={(latex, display) => {
          const { note, target } = noteEquation;
          const { text } = replaceEquation(note.text, target, latex, display);
          saveLabel({ ...note, text });
          closeNoteEquation();
        }} />}

      <div className="canvas__chip chip">
        <strong>Canvas</strong>
        <span className="meta">
          {readOnly
            ? ` · ${undoPlan ? "undo preview" : "earlier version"}, ${placed.length} object${placed.length === 1 ? "" : "s"}`
            : ` · ${live.length === 0 ? "empty" : `${live.length} object${live.length === 1 ? "" : "s"}`}`}
          {selected && ` · ${nameOf(selected)} rev ${selected.revision || "…"}`}
        </span>
      </div>
      <button
        type="button"
        className="canvas__zoom chip"
        title="Reset zoom to 100% (0)"
        onClick={() => {
          const reset = zoomAt(viewport, 1 / viewport.zoom, { x: size.width / 2, y: size.height / 2 });
          onViewport(selected ? centerOn(reset, placedBounds(selected), size) : reset);
        }}
      >
        {Math.round(z * 100)}%
      </button>

      {!readOnly && (
        <div className="canvas__photo-tools">
          <button type="button" className="btn btn--secondary btn--small" aria-expanded={chessSetup !== null}
            onClick={() => setChessSetup({ busy: false, error: "" })}>Add chessboard</button>
          <AttachButton ref={photoPicker} label="Attach to canvas" disabled={!!photoStatus?.busy}
            onOpen={() => { dropPoint.current = undefined; }} onPick={importPhotos} />
        </div>
      )}

      {!readOnly && (follow.mode !== "idle" || selected) && (
        <div className="canvas__discussion">
          {follow.mode !== "idle" && (
            <span className="chip canvas__follow">
              <span role="status">{follow.mode === "following" ? "Following tutor" : "Tutor follow paused"}</span>
              <button type="button" className="link-btn" onClick={returnToWork}>Return</button>
            </span>
          )}
          {selected?.kind === "image" && selected.revision > 0 && !live.some((o) => o.transcription && o.anchorId === selected.id) && (
            <button type="button" className="btn btn--secondary btn--small" disabled={!canTranscribe}
              onClick={() => onTranscribe({ kind: "object", intent: "transcribe", objectId: selected.id,
                revision: selected.revision, preview: objectPreview(selected) })}>Transcribe</button>
          )}
          {selected && notebookLinks}
          {selected?.transcription && (
            <button type="button" className="btn btn--secondary btn--small" onClick={() => startEditing(selected)}>
              Edit line {selected.transcription.line}</button>
          )}
          {selected?.transcription?.uncertainty && (
            <button type="button" className="btn btn--secondary btn--small"
              title={selected.transcription.uncertainty}
              onClick={() => sync.update(selected.id, { text: selected.text }, { baseRevision: selected.revision, gestureId: gesture() })}>
              Confirm reading</button>
          )}
          {selected && selected.revision > 0 && selected.text.trim() && (
            <button type="button" className="btn btn--secondary btn--small" onClick={() => onConnect(selected)}>Connect</button>
          )}
          {selected && selected.revision > 0 && (
            <button type="button" className="btn btn--secondary btn--small"
              onClick={askSelected}>{selected.transcription ? "Ask about line " + selected.transcription.line : "Ask about this"}</button>
          )}
        </div>
      )}

      {undoPlan && (
        <div className="canvas__preview-banner canvas__undo-review" role="region" aria-label={undoReview?.author === "learner" ? "Review your undo" : "Review tutor undo"}>
          <strong ref={undoHeading} tabIndex={-1}>{showProposedUndo ? "Canvas after undo" : "Current canvas"}</strong>
          <div role="status">
            {undoAffected} {undoAffected === 1 ? "object" : "objects"} affected.
            {undoPlan.changes.some(({ overlaps }) => overlaps.length > 0) && " Undo will overwrite later changes to the affected parts."}
          </div>
          <ul className="canvas__undo-changes">
            {undoPlan.changes.map(({ current, proposed, overlaps }) => (
              <li key={current.id}>
                {current.text ? `“${current.text}”` : current.kind === "text" ? "Note" : current.kind}
                {current.deleted !== proposed.deleted
                  ? proposed.deleted ? " will be removed" : " will be restored"
                  : current.text !== proposed.text ? ` → “${proposed.text}”` : " will change"}
                {overlaps.length > 0 && " · overlaps later edits"}
              </li>
            ))}
            {undoPlan.affectedAttachments.map(({ objectId, text, effect }) => (
              <li key={objectId}>
                {text ? `“${text.slice(0, 60)}”` : effect === "arrow_changed" ? "Attached arrow" : "Attached label"}
                {{ label_hidden: " will be hidden with its anchor", label_shown: " will be shown with its anchor",
                  label_moved: " will move with its anchor", arrow_changed: " will change where it points" }[effect]}
              </li>
            ))}
          </ul>
          <div className="canvas__undo-actions">
            <button type="button" className="btn btn--secondary btn--small" onClick={() => setCurrentUndoPlan(showProposedUndo ? undoPlan : undefined)}>
              {showProposedUndo ? "Show current" : "Show after undo"}
            </button>
            <button type="button" className="btn btn--secondary btn--small" disabled={historyView.busy} onClick={() => history.cancelUndoReview()}>
              Cancel
            </button>
            <button type="button" className="btn btn--primary btn--small"
              disabled={historyView.busy || undoPlan.changes.some(({ current }) => protectsDraft(current.id))}
              onClick={() => void history.confirmUndoReview()}>
              Confirm undo
            </button>
          </div>
        </div>
      )}
      {preview && !undoPlan && <PreviewBanner citation={citationPreview ? searchTarget.revision : undefined} view={historyView}
        onReviewUndo={preview.step?.author === "tutor" && preview.step.action === "edit" && !citationPreview
          && !steps.some((step) => step.action === "undo" && step.targetGestureId === preview.step?.gestureId)
          ? () => { flushNudge(); void history.reviewTutorUndo(); }
          : undefined}
        total={steps.length} onOpenReply={onOpenReply} onReturn={() => { setCitationView(null); history.returnToLive(); }} />}

      {!readOnly && live.length === 0 && state.sequence > 0 && !editing && (
        <div className="canvas__empty">
          <p>Nothing on the canvas yet.</p>
          <p className="meta">Pick Text and click to write, or draw with Pen and Arrow. It stays here when you come back.</p>
        </div>
      )}

      <div className="canvas__notices">
        {photoStatus?.error && <div className="canvas-notice canvas-notice--error" role="alert">
          {photoStatus.error}
          {pendingImport.current.length > 0 && <button type="button" className="link-btn" onClick={() => void flushPhotos()}>Retry</button>}
        </div>}
        {!preview?.attempt && conflicts.map((c) => (
          <ConflictNotice
            key={c.objectId}
            conflict={c}
            onReapply={() => sync.reapply(c.objectId)}
            onDiscard={() => sync.discard(c.objectId)}
            onShow={() => {
              onSelect(c.objectId);
              onViewport(centerOn(viewport, c.current, size));
            }}
          />
        ))}
        {jumped && (
          <div className="canvas-notice" role="status" data-testid="jump-notice">
            <span>{jumped}</span>
            <button type="button" className="link-btn" onClick={() => setJumped(null)}>
              Dismiss
            </button>
          </div>
        )}
        {!preview?.attempt && deleted?.deleted && historyView.history?.undo?.objectIds.includes(deleted.id) && (
          <div className="canvas-notice" role="status">
            <span>
              Deleted {nameOf(deleted).toLowerCase()}
              {deleted.text ? ` “${deleted.text}”` : ""}.
            </span>
            <button type="button" className="link-btn" data-canvas-history-action onMouseDown={(e) => e.currentTarget.focus()} disabled={undoLocked} onClick={() => void history.undo()}>
              Undo
            </button>
          </div>
        )}
        {(sync.error || historyView.error) && (
          <div className="canvas-notice canvas-notice--error" role="alert">
            {sync.error ?? historyView.error}
            {historyView.error && (
              <button type="button" className="link-btn" onClick={() => history.clearError()}>
                Dismiss
              </button>
            )}
          </div>
        )}
      </div>

      {!readOnly && chessSetup && <ChessSetup {...chessSetup} onAdd={(source) => void addChess(source)} onClose={() => setChessSetup(null)} />}
      <div className="canvas__toolbar" role="toolbar" aria-label="Canvas tools">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`tool${tool === t.id && !readOnly && !(diagramPaused && t.id === "mark") ? " tool--active" : ""}`}
            aria-pressed={tool === t.id && !readOnly && !(diagramPaused && t.id === "mark")}
            disabled={!!preview?.attempt || (diagramPaused && t.id === "mark")}
            aria-keyshortcuts={t.key}
            title={`${t.label} (${t.key}) — ${t.hint}`}
            onClick={() => chooseTool(t.id)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" className="tool__icon">
              {t.icon}
            </svg>
            {t.label}
          </button>
        ))}
        <span className="tool-sep" aria-hidden="true" />
        <button type="button" className="tool" onClick={() => addShape("rect")} title="Add a box" aria-label="Add a box" disabled={readOnly}>
          <span aria-hidden="true">▭</span>
        </button>
        <button type="button" className="tool" onClick={() => addShape("ellipse")} title="Add a circle" aria-label="Add a circle" disabled={readOnly}>
          <span aria-hidden="true">◯</span>
        </button>
        <span className="tool-sep" aria-hidden="true" />
        <UndoButtons history={history} view={historyView} flushNudge={flushNudge} undoLocked={undoLocked} redoLocked={redoLocked} />
      </div>

      <HistoryScrubber history={history} view={historyView} />

      {(() => {
        const openedQuestion = !preview && questionTarget?.id === answers.current?.question.id ? questionTarget : undefined;
        const card = (
          <QuestionCard
            view={earlierQuestion && !attemptPreview ? { ...answerView, questions: [earlierQuestion], selected: earlierQuestion.question.id } : answerView}
            answers={answers}
            markCount={source.filter((o) => o.kind === "mark").length}
            marking={tool === "mark" && !readOnly}
            viewing={preview?.attempt ?? null}
            submittedQuestion={preview?.question}
            onMarkTool={() => chooseTool(tool === "mark" ? "select" : "mark")}
            onCheck={checkAnswer}
            onWhy={onWhy}
            savedCards={savedCards}
            onSave={onSaveQuestion}
            saving={savingQuestion}
            onPause={onPauseQuestion}
            draftScope={`learnt:numeric-drafts:${draftScope ?? lessonId}`}
            finished={diagnosticFinished}
            indexedVersion={openedQuestion?.version}
            hidden={questionPaused && !attemptPreview && !openedQuestion}
            readOnly={!attemptPreview && (!!earlierQuestion || !!(questionPaused && openedQuestion))}
          />
        );
        return questionSlot ? createPortal(card, questionSlot) : <div className="canvas__question">{card}</div>;
      })()}

      <div className="sr-only" aria-live="polite">
        {selected ? `Selected ${describe(selected, markNames.get(selected.id))}, revision ${selected.revision}.` : ""}
        {selected?.kind === "ring" ? ` The rings cross at ${crossings.points.length} point${crossings.points.length === 1 ? "" : "s"}.` : ""}
      </div>
    </section>
  );
}

function Stroke({ o }: { o: PlacedObject }) {
  const pts = (o.points ?? []).map((p) => `${o.x + p.x},${o.y + p.y}`).join(" ");
  return (
    <>
      <polyline points={pts} className="cobj__hit" />
      <polyline points={pts} className="cobj__stroke" />
    </>
  );
}

/** A faint line from a label to the object it is attached to. */
function Tether({ label, anchor }: { label: PlacedObject; anchor: PlacedObject }) {
  const lc = { x: label.x + label.width / 2, y: label.y + label.height / 2 };
  const a = edgePoint(anchor, lc);
  const b = edgePoint({ ...label, kind: "rect" }, { x: anchor.x + anchor.width / 2, y: anchor.y + anchor.height / 2 });
  if (Math.hypot(a.x - b.x, a.y - b.y) < 6) return null;
  return <line x1={b.x} y1={b.y} x2={a.x} y2={a.y} className="cobj__tether" />;
}

function UndoButtons({ history, view, flushNudge, undoLocked, redoLocked }: {
  history: HistoryStore; view: HistoryView; flushNudge(): void; undoLocked: boolean; redoLocked: boolean;
}) {
  const undo = view.history?.undo;
  const redo = view.history?.redo;
  return (
    <>
      <button
        type="button"
        className="tool"
        data-canvas-history-action
        onMouseDown={(e) => e.currentTarget.focus()}
        disabled={undoLocked || !undo || view.busy || !!view.preview?.attempt || !!view.undoReview}
        aria-keyshortcuts="Meta+Z Control+Z"
        title={undo ? `Undo: ${undo.summary} (⌘Z)` : "Nothing to undo"}
        onClick={() => { flushNudge(); void history.undo(); }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" className="tool__icon">
          <path d="M3 10h11a5 5 0 1 1 0 10H9" />
          <polyline points="7 6 3 10 7 14" />
        </svg>
        Undo
      </button>
      <button
        type="button"
        className="tool"
        data-canvas-history-action
        onMouseDown={(e) => e.currentTarget.focus()}
        disabled={redoLocked || !redo || view.busy || !!view.preview?.attempt || !!view.undoReview}
        aria-keyshortcuts="Meta+Shift+Z Control+Y"
        title={redo ? `Redo: ${redo.summary} (⇧⌘Z)` : "Nothing to redo"}
        onClick={() => { flushNudge(); void history.redo(); }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" className="tool__icon">
          <path d="M21 10H10a5 5 0 1 0 0 10h5" />
          <polyline points="17 6 21 10 17 14" />
        </svg>
        Redo
      </button>
    </>
  );
}

function stepText(view: HistoryView, total: number): string {
  const p = view.preview;
  if (!p) return total ? `Live, after ${total} step${total === 1 ? "" : "s"}` : "No history yet";
  if (!p.step) return `Step 0 of ${total}: before any changes`;
  return `Step ${p.position} of ${total}: ${p.step.summary}${p.step.author === "tutor" ? " (tutor)" : ""}`;
}

function HistoryScrubber({ history, view }: { history: HistoryStore; view: HistoryView }) {
  const total = history.steps.length;
  const position = history.position;
  return (
    <div className={`history-pill${view.preview ? " history-pill--preview" : ""}`} role="group" aria-label="Canvas history">
      <label htmlFor="canvas-history-range">History</label>
      <input
        id="canvas-history-range"
        type="range"
        className="history-range"
        min={0}
        max={total + 1}
        step={1}
        value={total ? position : 1}
        disabled={total === 0}
        aria-valuetext={stepText(view, total)}
        title={stepText(view, total)}
        onChange={(e) => void history.scrubTo(Number(e.target.value))}
      />
      <span className="history-pill__pos" aria-hidden="true">
        {view.preview ? `${position} / ${total}` : "Live"}
      </span>
    </div>
  );
}

function PreviewBanner({ view, total, onReturn, onOpenReply, citation, onReviewUndo }: {
  citation?: number; view: HistoryView; total: number; onReturn(): void; onOpenReply(id: string): void; onReviewUndo?: () => void;
}) {
  const p = view.preview!;
  if (p.attempt) {
    const a = p.attempt;
    const photoMessageId = "messageId" in a.result ? a.result.messageId : undefined;
    return (
      <div className="canvas__preview-banner canvas__preview-banner--attempt" role="status" data-testid="history-preview">
        <span className="canvas__preview-kicker">Submitted answer</span>
        <span>
          Attempt {a.number} · {STATUS_TEXT[a.result.status]} · {clock(a.submittedAt)} · read-only
          {photoMessageId ? " · original submission" : ", exactly as checked"}
          {p.loading && " · loading…"}
        </span>
        {photoMessageId && <button type="button" className="link-btn" onClick={() => onOpenReply(photoMessageId)}>View submitted photos ↗</button>}
        <button type="button" className="btn btn--primary btn--small" onClick={onReturn}>
          Return to live
        </button>
      </div>
    );
  }
  return (
    <div className="canvas__preview-banner" role="status" data-testid="history-preview">
      <span className="canvas__preview-kicker">{citation ? `Cited canvas revision ${citation}` : "Viewing history"}</span>
      <span>
        Step {p.position} of {total}
        {p.step ? (
          <>
            {" · "}
            {p.step.author === "tutor" && <span className="badge badge--tutor">Tutor</span>} {p.step.summary}
          </>
        ) : (
          " · before any changes"
        )}
        {p.loading && " · loading…"}
      </span>
      {onReviewUndo && (
        <button type="button" className="btn btn--secondary btn--small" disabled={p.loading || view.busy} onClick={onReviewUndo}>
          Undo tutor edit
        </button>
      )}
      <button type="button" className="btn btn--primary btn--small" onClick={onReturn}>
        Return to live
      </button>
    </div>
  );
}

function ConflictNotice({ conflict, onReapply, onDiscard, onShow }: { conflict: Conflict; onReapply(): void; onDiscard(): void; onShow(): void }) {
  const { draft, current } = conflict;
  const parts: string[] = [];
  if (draft.text !== undefined) parts.push(`label “${draft.text}”`);
  if (draft.x !== undefined || draft.y !== undefined) parts.push("move");
  if (draft.width !== undefined || draft.height !== undefined) parts.push("resize");
  if (conflict.op === "delete") parts.push("delete");
  if (conflict.op === "restore") parts.push("restore");
  const what = parts.join(", ") || "edit";
  return (
    <div className="canvas-notice canvas-notice--conflict" role="alert" data-testid="canvas-conflict">
      <div>
        <strong>{current.deleted ? "Deleted in another window." : "Changed in another window."}</strong>{" "}
        <button type="button" className="link-btn" onClick={onShow}>
          This {nameOf(current).toLowerCase()}
        </button>{" "}
        {current.deleted ? `was deleted at revision ${current.revision}` : `is now revision ${current.revision}`}
        {current.text ? ` (“${current.text}”)` : ""}. Your {what} wasn't applied and is kept here.
      </div>
      <div className="canvas-notice__actions">
        {!(current.deleted && conflict.op === "delete") && (
          <button type="button" className="btn btn--primary btn--small" onClick={onReapply}>
            {current.deleted && conflict.op === "update" ? "Restore & reapply" : "Reapply mine"}
          </button>
        )}
        <button type="button" className="btn btn--secondary btn--small" onClick={onDiscard}>
          Discard mine
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- GPS rings (S10)

/** Ring colours cycle through this many CSS variants (cobj--ring-N). */
const RING_COLORS = 3;

interface Crossing {
  p: Point;
  /** Indexes of the rings through this point. */
  rings: number[];
}

/** Where the drawn rings cross, merged so three rings through one point give one crossing. */
function ringCrossings(rings: readonly PlacedObject[]): { points: Crossing[] } {
  const circles = rings.map(ringCircle);
  const points: Crossing[] = [];
  for (const pair of pairwiseIntersections(circles, CROSS_TOLERANCE)) {
    for (const p of pair.points) {
      const near = points.find((c) => Math.hypot(c.p.x - p.x, c.p.y - p.y) <= CROSS_TOLERANCE * 2);
      if (near) near.rings = [...new Set([...near.rings, pair.i, pair.j])].sort();
      else points.push({ p, rings: [pair.i, pair.j] });
    }
  }
  // Snap a crossing shared by every ring to their common point, so a mark placed on it is exact.
  for (const c of commonIntersections(circles, CROSS_TOLERANCE)) {
    const near = points.find((x) => Math.hypot(x.p.x - c.x, x.p.y - c.y) <= CROSS_TOLERANCE * 2);
    if (near) near.p = c;
  }
  return { points: points.sort((a, b) => a.p.y - b.p.y || a.p.x - b.p.x) };
}

function listNames(names: string[]): string {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** Ring crossings as small hollow points. Each is a focusable button: Enter marks it (or removes its mark). */
function Crossings({
  crossings,
  names,
  marked,
  interactive,
  onToggle,
  onFocus,
}: {
  crossings: { points: Crossing[] };
  names: string[];
  marked(p: Point): boolean;
  interactive: boolean;
  onToggle(p: Point): void;
  onFocus(): void;
}) {
  return (
    <g className="crossings" aria-label={`${crossings.points.length} ring crossing${crossings.points.length === 1 ? "" : "s"}`} role="group">
      {crossings.points.map((c) => {
        const isMarked = marked(c.p);
        return (
          <g
            key={`${c.rings.join("-")}:${Math.round(c.p.x)}:${Math.round(c.p.y)}`}
            className={`crossing${isMarked ? " crossing--marked" : ""}`}
            data-crossing={`${r1(c.p.x)},${r1(c.p.y)}`}
            tabIndex={interactive ? 0 : -1}
            role={interactive ? "button" : "img"}
            aria-pressed={interactive ? isMarked : undefined}
            aria-label={`Crossing of ${listNames(c.rings.map((i) => names[i] ?? "a ring"))} at ${at(c.p)}${
              interactive ? `. Enter ${isMarked ? "removes the mark here" : "marks it as a candidate"}` : ""
            }`}
            onFocus={onFocus}
            onKeyDown={(e) => {
              if (!interactive || (e.key !== "Enter" && e.key !== " ")) return;
              e.preventDefault();
              e.stopPropagation();
              onToggle(c.p);
            }}
          >
            <circle cx={c.p.x} cy={c.p.y} r={9} className="crossing__focus" />
            <circle cx={c.p.x} cy={c.p.y} r={4.5} className="crossing__dot" />
          </g>
        );
      })}
    </g>
  );
}

/** A distance ring: the circle, a draggable center handle, and a radius line pointing at its distance label. */
function RingShape({ o, tutor, selected, z, labels }: { o: PlacedObject; tutor: boolean; selected: boolean; z: number; labels: PlacedObject[] }) {
  const c = ringCenter(o);
  const r = o.width / 2;
  const label = labels[0];
  const toward = label ? { x: label.x + label.width / 2, y: label.y + label.height / 2 } : { x: c.x - r, y: c.y - r };
  const edge = edgePoint({ ...o, kind: "ring" }, toward);
  return (
    <>
      <circle cx={c.x} cy={c.y} r={r} className="cobj__ring" />
      <circle cx={c.x} cy={c.y} r={r} className="cobj__hit" />
      <line x1={c.x} y1={c.y} x2={edge.x} y2={edge.y} className="cobj__radius" />
      <circle cx={c.x} cy={c.y} r={11} className="cobj__center-hit" />
      <circle cx={c.x} cy={c.y} r={7} className="cobj__center" />
      <circle cx={c.x} cy={c.y} r={2.5} className="cobj__center-dot" />
      <text x={c.x} y={c.y + 24} textAnchor="middle" className="cobj__ring-name">
        {tutor ? plainProse(o.text) : o.text}
      </text>
      {tutor && (
        <foreignObject x={c.x - 26} y={c.y + 30} width={52} height={20} pointerEvents="none">
          <span className="badge badge--tutor cobj__badge">Tutor</span>
        </foreignObject>
      )}
      {selected && (
        <circle
          cx={c.x}
          cy={c.y}
          r={15}
          className="cobj__selection"
          strokeWidth={1.5 / z}
          strokeDasharray={`${4 / z} ${3 / z}`}
        />
      )}
    </>
  );
}

/** A candidate mark: a ringed cross with its name (P1, P2…). In a reopened attempt, ✓ / ✗ shows how it was graded. */
function MarkShape({ o, name, grade }: { o: PlacedObject; name: string; grade: boolean | undefined }) {
  const p = markPoint(o);
  const r = o.width / 2;
  return (
    <>
      <circle cx={p.x} cy={p.y} r={r} className="cobj__mark" />
      <path d={`M ${p.x - 5} ${p.y - 5} L ${p.x + 5} ${p.y + 5} M ${p.x + 5} ${p.y - 5} L ${p.x - 5} ${p.y + 5}`} className="cobj__mark-x" />
      <text x={p.x} y={p.y - r - 6} textAnchor="middle" className="cobj__mark-name">
        {name}
        {grade === undefined ? "" : grade ? " ✓" : " ✗"}
      </text>
    </>
  );
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** For a reopened attempt: submitted mark ID → whether it was on every ring. */
function gradedMarks(attempt: Attempt): Map<string, boolean> {
  const marks = "marks" in attempt.result ? attempt.result.marks : [];
  return new Map(attempt.selected.map((s, i) => [s.objectId, marks[i] ?? false]));
}

