import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  centerOn,
  conflictFor,
  LABEL_MAX,
  panBy,
  screenToWorld,
  visibleObjects,
  worldToScreen,
  zoomAt,
  type CanvasObject,
  type Conflict,
  type ObjectKind,
  type Point,
  type Viewport,
} from "@learnt/protocol";
import { useCanvas } from "./useCanvas.ts";
import "./canvas.css";

const KIND_NAME: Record<ObjectKind, string> = { text: "Note", rect: "Box", ellipse: "Circle" };
const NEW_SIZE: Record<ObjectKind, { width: number; height: number; text: string }> = {
  text: { width: 200, height: 56, text: "" },
  rect: { width: 180, height: 100, text: "" },
  ellipse: { width: 160, height: 160, text: "" },
};
const NUDGE = 10;
const NUDGE_COMMIT_MS = 450;

type Drag =
  | { kind: "pan"; last: Point; pointerId: number }
  | { kind: "move"; id: string; start: Point; origin: Point; base: number; moved: boolean; pointerId: number };

interface Nudge {
  id: string;
  base: number;
  gestureId: string;
  timer: ReturnType<typeof setTimeout>;
}

const gesture = () => `gst_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;

function describe(o: CanvasObject): string {
  const label = o.text.trim() ? `“${o.text.trim()}”` : "no label";
  return `${KIND_NAME[o.kind]}, ${label}${o.author === "tutor" ? ", by the tutor" : ""}`;
}

export interface CanvasPaneProps {
  lessonId: string;
  viewport: Viewport;
  selectedObjectId: string | null;
  onViewport(v: Viewport): void;
  onSelect(id: string | null): void;
}

export function CanvasPane({ lessonId, viewport, selectedObjectId, onViewport, onSelect }: CanvasPaneProps) {
  const { sync, state } = useCanvas(lessonId);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const [offsets, setOffsets] = useState<Record<string, Point>>({});
  const [editing, setEditing] = useState<{ id: string; text: string; original: string; base: number; object: CanvasObject } | null>(null);
  const nudge = useRef<Nudge | null>(null);
  // Mirrors for handlers that run outside render (timers, blur after unmount).
  const offsetsRef = useRef(offsets);
  offsetsRef.current = offsets;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const vp = useRef(viewport);
  vp.current = viewport;

  const objects = visibleObjects(state);
  const byId = new Map(objects.map((o) => [o.id, o]));
  const selected = selectedObjectId ? (byId.get(selectedObjectId) ?? null) : null;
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

  // Wheel: scroll pans, pinch / Ctrl or ⌘ + wheel zooms at the cursor. Non-passive so the page doesn't scroll.
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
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

  const at = (o: CanvasObject): CanvasObject => {
    const off = offsets[o.id];
    return off ? { ...o, x: o.x + off.x, y: o.y + off.y } : o;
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

  const create = (kind: ObjectKind) => {
    flushNudge();
    const { width, height, text } = NEW_SIZE[kind];
    const center = screenToWorld(viewport, { x: size.width / 2, y: size.height / 2 });
    const id = sync.create(kind, { x: Math.round(center.x - width / 2), y: Math.round(center.y - height / 2), width, height }, text);
    onSelect(id);
    const object = visibleObjects(sync.state).find((o) => o.id === id)!;
    setEditing({ id, text, original: text, base: 1, object });
  };

  const startEditing = (o: CanvasObject) => {
    flushNudge();
    setEditing({ id: o.id, text: o.text, original: o.text, base: sync.baseRevision(o.id), object: o });
  };

  const commitEditing = (returnFocus = false) => {
    const editing = editingRef.current;
    if (!editing) return;
    editingRef.current = null; // once, even if blur follows
    // A label edit is based on the revision that was showing when editing began.
    if (editing.text !== editing.original) sync.update(editing.id, { text: editing.text }, { baseRevision: editing.base });
    setEditing(null);
    if (returnFocus) svg.current?.querySelector<SVGGElement>(`[data-object-id="${CSS.escape(editing.id)}"]`)?.focus();
  };

  const remove = (id: string) => {
    flushNudge();
    setEditing(null);
    sync.delete(id);
    onSelect(null);
    svg.current?.focus();
  };

  // ------------------------------------------------------------ pointer

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || drag) return;
    if (editing) commitEditing();
    flushNudge();
    const target = (e.target as Element).closest<SVGGElement>("[data-object-id]");
    const o = target ? byId.get(target.dataset.objectId!) : undefined;
    (target ?? e.currentTarget).setPointerCapture(e.pointerId);
    if (o) {
      onSelect(o.id);
      target!.focus({ preventScroll: true });
      setDrag({ kind: "move", id: o.id, start: screenToWorld(viewport, local(e)), origin: { x: o.x, y: o.y }, base: sync.baseRevision(o.id), moved: false, pointerId: e.pointerId });
    } else {
      onSelect(null);
      e.currentTarget.focus({ preventScroll: true });
      setDrag({ kind: "pan", last: local(e), pointerId: e.pointerId });
    }
    e.preventDefault();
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
    const dx = Math.round(w.x - drag.start.x);
    const dy = Math.round(w.y - drag.start.y);
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 2) return;
    setOffsets((all) => ({ ...all, [drag.id]: { x: dx, y: dy } }));
    if (!drag.moved) setDrag({ ...drag, moved: true });
  };

  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (drag.kind === "move" && drag.moved) {
      const off = offsets[drag.id];
      if (e.type !== "pointercancel" && off && (off.x || off.y)) {
        sync.update(drag.id, { x: drag.origin.x + off.x, y: drag.origin.y + off.y }, { gestureId: gesture(), baseRevision: drag.base });
      }
      setOffsets(({ [drag.id]: _done, ...rest }) => rest);
    }
    setDrag(null);
  };

  // ------------------------------------------------------------ keyboard

  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    if (editing) return;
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
    if (selected && (e.key === "Enter" || e.key === "F2")) {
      e.preventDefault();
      startEditing(selected);
    } else if (selected && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      remove(selected.id);
    } else if (e.key === "Escape") {
      flushNudge();
      onSelect(null);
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
  const editingObject = editing ? (byId.get(editing.id) ?? editing.object) : null;
  const editorBox = editingObject ? worldToScreen(viewport, at(editingObject)) : null;

  return (
    <section className="canvas canvas--live" aria-label="Canvas">
      <svg
        ref={svg}
        className={`canvas__svg${drag?.kind === "pan" ? " canvas__svg--panning" : ""}`}
        tabIndex={0}
        role="application"
        aria-roledescription="canvas"
        aria-label="Lesson canvas. Drag or scroll to pan, pinch or Ctrl-scroll to zoom. Tab to an object; arrow keys move it, Enter edits its label, Delete removes it."
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
        onDoubleClick={(e) => {
          const target = (e.target as Element).closest<SVGGElement>("[data-object-id]");
          const o = target ? byId.get(target.dataset.objectId!) : undefined;
          if (o) startEditing(o);
        }}
      >
        <defs>
          <pattern id={`dots-${lessonId}`} width={20} height={20} patternUnits="userSpaceOnUse">
            <circle cx={1} cy={1} r={1.1 / z} className="canvas__dot" />
          </pattern>
        </defs>
        <g transform={`scale(${z}) translate(${-viewport.x} ${-viewport.y})`}>
          {z >= 0.35 && (
            <rect x={viewport.x} y={viewport.y} width={size.width / z} height={size.height / z} fill={`url(#dots-${lessonId})`} pointerEvents="none" />
          )}
          {objects.map((raw) => {
            const o = at(raw);
            const isSelected = o.id === selectedObjectId;
            const cls = [
              "cobj",
              `cobj--${o.kind}`,
              o.author === "tutor" ? "cobj--tutor" : "",
              isSelected ? "cobj--selected" : "",
              offsets[o.id] ? "cobj--moving" : "",
              conflictFor(state, o.id) ? "cobj--conflict" : "",
            ].join(" ");
            return (
              <g
                key={o.id}
                className={cls}
                data-object-id={o.id}
                tabIndex={0}
                role="button"
                aria-pressed={isSelected}
                aria-label={describe(o)}
                onFocus={() => {
                  if (selectedObjectId !== o.id) {
                    flushNudge();
                    onSelect(o.id);
                  }
                }}
              >
                {o.kind === "rect" && <rect x={o.x} y={o.y} width={o.width} height={o.height} rx={10} className="cobj__shape" />}
                {o.kind === "ellipse" && (
                  <ellipse cx={o.x + o.width / 2} cy={o.y + o.height / 2} rx={o.width / 2} ry={o.height / 2} className="cobj__shape" />
                )}
                {o.kind === "text" && <rect x={o.x} y={o.y} width={o.width} height={o.height} rx={6} className="cobj__note" />}
                {editing?.id !== o.id && (
                  <foreignObject x={o.x} y={o.y} width={o.width} height={o.height} pointerEvents="none">
                    <div className={`cobj__label cobj__label--${o.kind}`}>
                      {o.author === "tutor" && <span className="badge badge--tutor cobj__badge">Tutor</span>}
                      {o.text || <span className="cobj__placeholder">{o.kind === "text" ? "Empty note" : ""}</span>}
                    </div>
                  </foreignObject>
                )}
                {isSelected && (
                  <rect
                    x={o.x - 5 / z}
                    y={o.y - 5 / z}
                    width={o.width + 10 / z}
                    height={o.height + 10 / z}
                    rx={4 / z}
                    className="cobj__selection"
                    strokeWidth={1.5 / z}
                    strokeDasharray={`${4 / z} ${3 / z}`}
                  />
                )}
              </g>
            );
          })}
        </g>
      </svg>

      {editing && editingObject && editorBox && (
        <textarea
          className={`canvas__editor canvas__editor--${editingObject.kind}`}
          aria-label={`Label for ${KIND_NAME[editingObject.kind].toLowerCase()}`}
          maxLength={LABEL_MAX}
          autoFocus
          value={editing.text}
          style={{
            left: editorBox.x,
            top: editorBox.y,
            width: Math.max(80, editingObject.width * z),
            height: Math.max(32, editingObject.height * z),
            fontSize: `${14 * z}px`,
          }}
          onChange={(e) => {
            const next = { ...editing, text: e.target.value };
            editingRef.current = next;
            setEditing(next);
          }}
          onBlur={() => commitEditing()}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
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
      )}

      <div className="canvas__chip chip">
        <strong>Canvas</strong>
        <span className="meta">
          · {objects.length === 0 ? "empty" : `${objects.length} object${objects.length === 1 ? "" : "s"}`}
          {selected && ` · ${KIND_NAME[selected.kind]} rev ${selected.revision || "…"}`}
        </span>
      </div>
      <button
        type="button"
        className="canvas__zoom chip"
        title="Reset zoom to 100% (0)"
        onClick={() => {
          const reset = zoomAt(viewport, 1 / viewport.zoom, { x: size.width / 2, y: size.height / 2 });
          onViewport(selected ? centerOn(reset, selected, size) : reset);
        }}
      >
        {Math.round(z * 100)}%
      </button>

      {objects.length === 0 && state.sequence > 0 && (
        <div className="canvas__empty">
          <p>Nothing on the canvas yet.</p>
          <p className="meta">Add a note or a shape from the toolbar. It stays here when you come back.</p>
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
        {deleted?.deleted && (
          <div className="canvas-notice" role="status">
            <span>Deleted {KIND_NAME[deleted.kind].toLowerCase()}{deleted.text ? ` “${deleted.text}”` : ""}.</span>
            <button type="button" className="link-btn" onClick={() => sync.restore(deleted.id)}>
              Undo
            </button>
          </div>
        )}
        {sync.error && (
          <div className="canvas-notice canvas-notice--error" role="alert">
            {sync.error}
          </div>
        )}
      </div>

      <div className="canvas__toolbar" role="toolbar" aria-label="Canvas tools">
        <button type="button" className="tool" onClick={() => create("text")} title="Add a note">
          <span aria-hidden="true">T</span> Text
        </button>
        <button type="button" className="tool" onClick={() => create("rect")} title="Add a box">
          <span aria-hidden="true">▭</span> Box
        </button>
        <button type="button" className="tool" onClick={() => create("ellipse")} title="Add a circle">
          <span aria-hidden="true">◯</span> Circle
        </button>
        <span className="tool-sep" aria-hidden="true" />
        <button type="button" className="tool" disabled={!selected} onClick={() => selected && remove(selected.id)} title="Delete the selected object (Delete)">
          Delete
        </button>
      </div>

      <div className="sr-only" aria-live="polite">
        {selected ? `Selected ${describe(selected)}, revision ${selected.revision}.` : ""}
      </div>
    </section>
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
          This {KIND_NAME[current.kind].toLowerCase()}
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
