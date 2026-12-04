import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import {
  centerOn,
  conflictFor,
  edgePoint,
  LABEL_MAX,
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
  type CanvasObject,
  type Conflict,
  type ObjectGeometry,
  type ObjectKind,
  type PlacedObject,
  type Point,
  type Viewport,
} from "@learnt/protocol";
import { useCanvas } from "./useCanvas.ts";
import type { HistoryStore, HistoryView } from "./historyStore.ts";
import { EquationEditor } from "../math/EquationEditor.tsx";
import { MathText } from "../math/MathText.tsx";
import { delimit, equationAt } from "../math/source.ts";
import "./canvas.css";

const KIND_NAME: Record<ObjectKind, string> = { text: "Note", rect: "Box", ellipse: "Circle", arrow: "Arrow", pen: "Stroke", ring: "Ring", mark: "Candidate mark" };
const nameOf = (o: CanvasObject) => (o.kind === "text" && o.anchorId ? "Label" : KIND_NAME[o.kind]);
const NEW_SIZE: Record<"rect" | "ellipse", { width: number; height: number }> = {
  rect: { width: 180, height: 100 },
  ellipse: { width: 160, height: 160 },
};
const NOTE = { width: 200, height: 56 };
const LABEL = { width: 180, height: 40 };
const NUDGE = 10;
const NUDGE_COMMIT_MS = 450;

export type Tool = "select" | "text" | "pen" | "arrow";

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

interface Nudge {
  id: string;
  base: number;
  gestureId: string;
  timer: ReturnType<typeof setTimeout>;
}

const gesture = () => `gst_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
const isBoxLike = (o: CanvasObject | undefined) => !!o && !o.anchorId && o.kind !== "arrow" && o.kind !== "pen";

function scrollableMath(target: Element): boolean {
  const math = target.closest(".equation__typeset");
  const label = math?.closest(".cobj__label");
  return !!(math && label && (math.scrollWidth > math.clientWidth || label.scrollHeight > label.clientHeight));
}

function describe(o: CanvasObject): string {
  const label = o.text.trim() ? `“${o.text.trim()}”` : o.kind === "arrow" || o.kind === "pen" ? "" : "no label";
  const parts = [nameOf(o), label, o.createdBy === "tutor" ? "made by the tutor" : ""];
  if (o.createdBy === "learner" && o.author === "tutor") parts.push("last edited by the tutor");
  if (o.createdBy === "tutor" && o.author === "learner") parts.push("last edited by you");
  return parts.filter(Boolean).join(", ");
}

export interface CanvasPaneProps {
  lessonId: string;
  viewport: Viewport;
  selectedObjectId: string | null;
  searchTarget?: { id: string } | null;
  onViewport(v: Viewport): void;
  onSelect(id: string | null): void;
}

export function CanvasPane({ lessonId, viewport, selectedObjectId, searchTarget, onViewport, onSelect }: CanvasPaneProps) {
  const { sync, state, history, historyView } = useCanvas(lessonId);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [tool, setTool] = useState<Tool>("select");
  const [drag, setDrag] = useState<Drag | null>(null);
  const [offsets, setOffsets] = useState<Record<string, Point>>({});
  const [editing, setEditing] = useState<Editing | null>(null);
  const textField = useRef<HTMLTextAreaElement>(null);
  const [equation, setEquation] = useState<ReturnType<typeof equationAt> | null>(null);
  const focusedResult = useRef<typeof searchTarget>(null);
  const nudge = useRef<Nudge | null>(null);
  // Mirrors for handlers that run outside render (timers, blur after unmount).
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const vp = useRef(viewport);
  vp.current = viewport;

  const preview = historyView.preview;
  const readOnly = preview !== null;
  const live = visibleObjects(state);
  const source = preview ? (preview.objects ?? []) : live;
  const rawById = new Map(source.map((o) => [o.id, o]));
  const placed = layoutObjects(
    readOnly ? source : source.map((o) => (offsets[o.id] ? { ...o, x: o.x + offsets[o.id]!.x, y: o.y + offsets[o.id]!.y } : o)),
  );
  // Labels draw over what they label.
  const ordered = [...placed.filter((o) => !o.anchorId), ...placed.filter((o) => o.anchorId)];
  const byId = new Map(placed.map((o) => [o.id, o]));
  const selected = selectedObjectId && !readOnly ? (byId.get(selectedObjectId) ?? null) : null;
  const conflicts = Object.values(state.conflicts);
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

  useEffect(() => {
    if (!searchTarget || searchTarget === focusedResult.current) return;
    if (readOnly) {
      history.returnToLive();
      return;
    }
    const object = byId.get(searchTarget.id);
    if (!object || !size.width || !size.height || !svg.current?.clientWidth) return;
    focusedResult.current = searchTarget;
    onSelect(object.id);
    onViewport(centerOn(viewport, placedBounds(object), size));
    svg.current.querySelector<SVGGElement>(`[data-object-id="${CSS.escape(object.id)}"]`)?.focus();
  });

  // Wheel: scroll pans, pinch / Ctrl or ⌘ + wheel zooms at the cursor. Non-passive so the page doesn't scroll.
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey && scrollableMath(e.target as Element)) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const at = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      if (e.ctrlKey || e.metaKey) onViewport(zoomAt(vp.current, Math.exp(-e.deltaY * 0.01), at));
      else onViewport(panBy(vp.current, -e.deltaX, -e.deltaY));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onViewport]);

  const local = (e: { clientX: number; clientY: number }): Point => {
    const rect = svg.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  /** The topmost object under a client point (pointer capture hides it from e.target). */
  const objectAt = (e: { clientX: number; clientY: number }): PlacedObject | undefined => {
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      const id = (el as Element).closest?.("[data-object-id]")?.getAttribute("data-object-id");
      if (id && byId.has(id)) return byId.get(id);
    }
    return undefined;
  };

  // ------------------------------------------------------------ edits

  const flushNudge = useCallback(() => {
    const n = nudge.current;
    if (!n) return;
    clearTimeout(n.timer);
    nudge.current = null;
    const off = offsetsRef.current[n.id];
    const o = visibleObjects(sync.state).find((v) => v.id === n.id);
    if (off && o && (off.x || off.y)) sync.update(n.id, { x: o.x + off.x, y: o.y + off.y }, { gestureId: n.gestureId, baseRevision: n.base });
    const { [n.id]: _done, ...rest } = offsetsRef.current;
    offsetsRef.current = rest;
    setOffsets(rest);
  }, [sync]);

  useEffect(() => flushNudge, [flushNudge]);

  // Scrubbing is read-only: drop in-progress gestures when a preview opens.
  useEffect(() => {
    if (!readOnly) return;
    flushNudge();
    setDrag(null);
    setEditing(null);
  }, [readOnly, flushNudge]);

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

  const startEditing = (o: PlacedObject) => {
    if (readOnly || o.kind === "arrow" || o.kind === "pen") return;
    flushNudge();
    setEditing({ id: o.id, kind: o.kind, text: o.text, original: o.text, base: sync.baseRevision(o.id), box: placedBounds(o) });
  };

  /** One completed text edit = one history step. */
  const commitEditing = (returnFocus = false) => {
    const ed = editingRef.current;
    if (!ed) return;
    editingRef.current = null; // once, even if blur follows
    setEditing(null);
    let id = ed.id;
    if (id === null) {
      if (ed.text.trim()) {
        id = sync.create("text", { ...ed.stored!, width: ed.box.width, height: ed.box.height }, ed.text, ed.anchorId ? { anchorId: ed.anchorId } : {}, gesture());
        onSelect(id);
        setTool("select");
      }
    } else if (ed.text !== ed.original) {
      // A label edit is based on the revision that was showing when editing began.
      sync.update(id, { text: ed.text }, { baseRevision: ed.base, gestureId: gesture() });
    }
    if (returnFocus && id) requestAnimationFrame(() => svg.current?.querySelector<SVGGElement>(`[data-object-id="${CSS.escape(id!)}"]`)?.focus());
    else if (returnFocus) svg.current?.focus();
  };

  const remove = (id: string) => {
    flushNudge();
    setEditing(null);
    sync.delete(id, { gestureId: gesture() });
    onSelect(null);
    svg.current?.focus();
  };

  const chooseTool = (t: Tool) => {
    if (readOnly) history.returnToLive();
    commitEditing();
    flushNudge();
    setTool(t);
  };

  // ------------------------------------------------------------ pointer

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || drag) return;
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
    if (o && raw && !readOnly) {
      onSelect(o.id);
      target!.focus({ preventScroll: true });
      setDrag({ kind: "move", id: o.id, start: w, origin: { x: raw.x, y: raw.y }, base: sync.baseRevision(o.id), moved: false, pointerId: e.pointerId });
    } else {
      if (!readOnly) onSelect(null);
      e.currentTarget.focus({ preventScroll: true });
      setDrag({ kind: "pan", last: local(e), pointerId: e.pointerId });
    }
  };

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const p = local(e);
    if (drag.kind === "pan") {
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
    const cancelled = e.type === "pointercancel";
    if (drag.kind === "move" && drag.moved) {
      const off = offsets[drag.id];
      // One drag = one gesture = one history step.
      if (!cancelled && off && (off.x || off.y)) {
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
    if ((e.target as Element).closest(".canvas__edit-form, .equation__typeset")) return;
    const typing = (e.target as HTMLElement).closest("textarea, input");
    const mod = e.metaKey || e.ctrlKey;
    if (typing && !(e.target as HTMLElement).matches("input[type=range]")) return;
    if (mod && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      if (editing) commitEditing();
      flushNudge();
      void (e.shiftKey ? history.redo() : history.undo());
      return;
    }
    if (mod && (e.key === "y" || e.key === "Y")) {
      e.preventDefault();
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
    if (editing || e.metaKey || e.ctrlKey || (e.target as Element).closest(".equation__typeset")) return;
    const arrows: Record<string, Point> = { ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 } };
    const dir = arrows[e.key];
    if (dir) {
      e.preventDefault();
      if (!selected) {
        onViewport(panBy(viewport, -dir.x * 60, -dir.y * 60));
        return;
      }
      // Keyboard equivalent of dragging: nudges coalesce into one move after a pause.
      const step = e.shiftKey ? NUDGE * 5 : e.altKey ? 1 : NUDGE;
      if (nudge.current && nudge.current.id !== selected.id) flushNudge();
      const n = nudge.current ?? { id: selected.id, base: sync.baseRevision(selected.id), gestureId: gesture(), timer: 0 as unknown as ReturnType<typeof setTimeout> };
      clearTimeout(n.timer);
      n.timer = setTimeout(flushNudge, NUDGE_COMMIT_MS);
      nudge.current = n;
      setOffsets((all) => {
        const cur = all[selected.id] ?? { x: 0, y: 0 };
        return { ...all, [selected.id]: { x: cur.x + dir.x * step, y: cur.y + dir.y * step } };
      });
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
  const steps = history.steps;

  return (
    <section
      className={`canvas canvas--live canvas--tool-${tool}${readOnly ? " canvas--preview" : ""}`}
      aria-label="Canvas"
      onKeyDown={onPaneKeyDown}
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
            : "Lesson canvas. Tools: V select, T text, P pen, A arrow. Drag or scroll to pan, pinch or Ctrl-scroll to zoom. Tab to an object; arrow keys move it, Enter edits its label, L attaches a label, Delete removes it. Cmd-Z undoes one step."
        }
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        onDoubleClick={(e) => {
          if (tool !== "select") return;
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
          {ordered.map((o) => {
            const isSelected = o.id === selected?.id;
            const tutor = o.createdBy === "tutor" || o.author === "tutor";
            const cls = [
              "cobj",
              `cobj--${o.kind}`,
              o.anchorId ? "cobj--label" : "",
              tutor ? "cobj--tutor" : "",
              isSelected ? "cobj--selected" : "",
              offsets[o.id] ? "cobj--moving" : "",
              !readOnly && conflictFor(state, o.id) ? "cobj--conflict" : "",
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
                role={readOnly ? "img" : "button"}
                aria-pressed={readOnly ? undefined : isSelected}
                aria-label={describe(o)}
                onFocus={() => {
                  if (!readOnly && selectedObjectId !== o.id) {
                    flushNudge();
                    onSelect(o.id);
                  }
                }}
              >
                {anchor && <Tether label={o} anchor={anchor} />}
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
                {o.kind === "pen" && <Stroke o={o} />}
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
                {(o.kind === "text" || o.kind === "rect" || o.kind === "ellipse") && editing?.id !== o.id && (
                  <foreignObject x={o.x} y={o.y} width={o.width} height={o.height} pointerEvents="none">
                    <div className={`cobj__label cobj__label--${o.kind}${o.anchorId ? " cobj__label--attached" : ""}`}>
                      {tutor && <span className="badge badge--tutor cobj__badge">Tutor</span>}
                      {o.text ? <span className="cobj__text"><MathText text={o.text} /></span> : <span className="cobj__placeholder">{o.kind === "text" ? "Empty note" : ""}</span>}
                    </div>
                  </foreignObject>
                )}
                {(o.kind === "pen" || o.kind === "arrow") && tutor && (
                  <foreignObject x={bounds.x} y={bounds.y - 22} width={52} height={20} pointerEvents="none">
                    <span className="badge badge--tutor cobj__badge">Tutor</span>
                  </foreignObject>
                )}
                {isSelected && (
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
          })}
          {drag?.kind === "pen" && (
            <polyline points={drag.points.map((p) => `${p.x},${p.y}`).join(" ")} className="cobj__stroke cobj__stroke--draft" />
          )}
          {drag?.kind === "arrow" && (
            <line x1={drag.from.x} y1={drag.from.y} x2={drag.to.x} y2={drag.to.y} className="cobj__line cobj__line--draft" markerEnd={`url(#head-${lessonId})`} />
          )}
        </g>
      </svg>

      {editing && editorBox && editorWorld && (
        <div
          className="canvas__edit-form"
          style={{
            left: editorBox.x,
            top: editorBox.y,
            width: Math.max(120, editorWorld.width * z),
          }}
          onBlur={(e) => {
            if (!equation && !e.currentTarget.contains(e.relatedTarget)) commitEditing();
          }}
        >
          <textarea
            ref={textField}
            className={`canvas__editor canvas__editor--${editing.kind}`}
            aria-label={editing.id ? `Label for ${KIND_NAME[editing.kind].toLowerCase()}` : editing.anchorId ? "New label" : "New note"}
            placeholder={editing.id ? "" : editing.anchorId ? "Label…" : "Type a note…"}
            maxLength={LABEL_MAX}
            autoFocus
            value={editing.text}
            style={{ height: Math.max(32, editorWorld.height * z), fontSize: `${14 * z}px` }}
            onChange={(e) => changeText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") {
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
          <div className="canvas__equation-entry">
            <button type="button" className="btn btn--secondary btn--small" onClick={openEquation}>Equation</button>
            {tokenizeMath(editing.text, true).some((token) => token.kind === "math") &&
              <div className="math-preview"><MathText text={editing.text} provisional /></div>}
          </div>
          {equation && <EquationEditor latex={equation.latex} display={equation.display}
            maxLength={LABEL_MAX - editing.text.length + equation.end - equation.start}
            onClose={closeEquation}
            onSave={(latex, block) => {
              const replacement = delimit(latex, block);
              const next = editing.text.slice(0, equation.start) + replacement + editing.text.slice(equation.end);
              changeText(next);
              closeEquation();
              requestAnimationFrame(() => {
                const cursor = equation.start + replacement.length;
                textField.current?.setSelectionRange(cursor, cursor);
              });
            }} />}
        </div>
      )}

      <div className="canvas__chip chip">
        <strong>Canvas</strong>
        <span className="meta">
          {readOnly
            ? ` · earlier version, ${placed.length} object${placed.length === 1 ? "" : "s"}`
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

      {preview && <PreviewBanner view={historyView} total={steps.length} onReturn={() => history.returnToLive()} />}

      {!readOnly && live.length === 0 && state.sequence > 0 && !editing && (
        <div className="canvas__empty">
          <p>Nothing on the canvas yet.</p>
          <p className="meta">Pick Text and click to write, or draw with Pen and Arrow. It stays here when you come back.</p>
        </div>
      )}

      <div className="canvas__notices">
        {conflicts.map((c) => (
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
        {deleted?.deleted && historyView.history?.undo?.objectIds.includes(deleted.id) && (
          <div className="canvas-notice" role="status">
            <span>
              Deleted {nameOf(deleted).toLowerCase()}
              {deleted.text ? ` “${deleted.text}”` : ""}.
            </span>
            <button type="button" className="link-btn" onClick={() => void history.undo()}>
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

      <div className="canvas__toolbar" role="toolbar" aria-label="Canvas tools">
        {TOOLS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`tool${tool === t.id && !readOnly ? " tool--active" : ""}`}
            aria-pressed={tool === t.id && !readOnly}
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
        <UndoButtons history={history} view={historyView} flushNudge={flushNudge} />
      </div>

      <HistoryScrubber history={history} view={historyView} />

      <div className="sr-only" aria-live="polite">
        {selected ? `Selected ${describe(selected)}, revision ${selected.revision}.` : ""}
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

function UndoButtons({ history, view, flushNudge }: { history: HistoryStore; view: HistoryView; flushNudge(): void }) {
  const undo = view.history?.undo;
  const redo = view.history?.redo;
  return (
    <>
      <button
        type="button"
        className="tool"
        disabled={!undo || view.busy}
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
        disabled={!redo || view.busy}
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
        max={Math.max(total, 1)}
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

function PreviewBanner({ view, total, onReturn }: { view: HistoryView; total: number; onReturn(): void }) {
  const p = view.preview!;
  return (
    <div className="canvas__preview-banner" role="status" data-testid="history-preview">
      <span className="canvas__preview-kicker">Viewing history</span>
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
