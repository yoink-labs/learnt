import { plainProse } from "@learnt/protocol/markdown";
import { Prose } from "../markdown/Prose.tsx";
import { ChessDiagram } from "../chess/ChessBoard.tsx";
import { useId, useState, type FormEvent } from "react";
import { LABEL_MAX, layoutObjects, placedBounds, ringCenter, type CanvasObject, type PlacedObject } from "@learnt/protocol";
import { assetUrl } from "../api.ts";
import { MathText } from "../math/MathText.tsx";

export function DiagramArt({ objects, imageSource = assetUrl }: { objects: CanvasObject[]; imageSource?: (hash: string) => string | undefined }) {
  const marker = useId();
  const placed = layoutObjects(objects);
  const bounds = placed.map(placedBounds);
  if (!bounds.length) return null;
  const x = Math.min(...bounds.map((box) => box.x));
  const y = Math.min(...bounds.map((box) => box.y));
  const right = Math.max(...bounds.map((box) => box.x + box.width));
  const bottom = Math.max(...bounds.map((box) => box.y + box.height));
  const pad = Math.max(16, Math.max(right - x, bottom - y) * 0.08);
  return (
    <svg className="notebook-diagram__art" viewBox={`${x - pad} ${y - pad} ${right - x + 2 * pad} ${bottom - y + 2 * pad}`} role="img" aria-label="Placed canvas diagram">
      <defs><marker id={marker} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={8} markerHeight={8} orient="auto">
        <path d="M 0 1 L 10 5 L 0 9 z" className="cobj__head" />
      </marker></defs>
      {placed.map((object, index) => (
        <g key={object.id} className={`cobj cobj--${object.kind} cobj--ring-${index % 3}${tutorObject(object) ? " cobj--tutor" : ""}`}>
          <DiagramShape object={object} marker={marker} imageSource={imageSource} />
        </g>
      ))}
    </svg>
  );
}

function DiagramShape({ object: o, marker, imageSource }: { object: PlacedObject; marker: string; imageSource: (hash: string) => string | undefined }) {
  const c = ringCenter(o);
  const label = (
    <foreignObject x={o.x} y={o.y} width={o.width} height={o.height}>
      <div className={`cobj__label cobj__label--${o.kind}`}>{o.transcription?.format === "text" ? o.text
        : o.author === "tutor" || o.createdBy === "tutor" || o.sourceMessageId ? <Prose text={o.text} /> : <MathText text={o.text} />}</div>
    </foreignObject>
  );
  switch (o.kind) {
    case "ring":
      return <>
        <circle cx={c.x} cy={c.y} r={o.width / 2} className="cobj__ring" />
        <line x1={c.x} y1={c.y} x2={c.x - o.width * 0.35} y2={c.y - o.width * 0.35} className="cobj__radius" />
        <circle cx={c.x} cy={c.y} r={6} className="cobj__center" />
        <text x={c.x} y={c.y + 23} textAnchor="middle" className="cobj__ring-name">{o.author === "tutor" || o.createdBy === "tutor" ? plainProse(o.text) : o.text}</text>
      </>;
    case "ellipse":
      return <><ellipse cx={c.x} cy={c.y} rx={o.width / 2} ry={o.height / 2} className="cobj__shape" />{label}</>;
    case "rect":
    case "text":
      return <><rect x={o.x} y={o.y} width={o.width} height={o.height} rx={8} className={o.kind === "text" ? "cobj__note" : "cobj__shape"} />{label}</>;
    case "chess":
      return <ChessDiagram object={o} />;
    case "image":
      return <image href={o.assetHash ? imageSource(o.assetHash) : undefined} x={o.x} y={o.y} width={o.width} height={o.height} />;
    case "pen":
      return <polyline className="cobj__stroke" points={o.points?.map((p) => `${o.x + p.x},${o.y + p.y}`).join(" ")} />;
    case "arrow":
      return o.ends && <line x1={o.ends[0].x} y1={o.ends[0].y} x2={o.ends[1].x} y2={o.ends[1].y} className="cobj__line" markerEnd={`url(#${marker})`} />;
    case "mark":
      return <circle cx={c.x} cy={c.y} r={o.width / 2} className="cobj__mark" />;
  }
}

export function tutorObject(object: CanvasObject) {
  return object.createdBy === "tutor" || object.author === "tutor";
}

export function DiagramCaption({ object, busy, save, open }: {
  object: CanvasObject;
  busy: boolean;
  save(id: string, revision: number, text: string): Promise<boolean>;
  open(id: string): void;
}) {
  const [edit, setEdit] = useState<{ revision: number; text: string } | null>(null);
  const changed = edit && object.revision !== edit.revision;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (edit && !changed && !busy && await save(object.id, edit.revision, edit.text)) {
      setEdit((current) => current === edit ? null : current);
    }
  };
  return (
    <div className="notebook-diagram__caption">
      <div className="notebook-diagram__caption-head">
        <span>{object.transcription?.format === "text" ? object.text
          : object.text ? <Prose compact text={object.text} /> : "Untitled diagram object"}</span>
        {tutorObject(object) && <span className="badge badge--tutor">Tutor</span>}
      </div>
      {edit ? (
        <form onSubmit={(event) => void submit(event)} className="notebook-diagram__label">
          <input autoFocus aria-label="Diagram label" value={edit.text} maxLength={LABEL_MAX}
            onChange={(event) => setEdit({ ...edit, text: event.target.value })} />
          <div className="notebook__actions">
            {changed ? <button type="button" className="btn btn--secondary btn--small" onClick={() => setEdit({ ...edit, revision: object.revision })}>Keep my label draft</button>
              : <button className="btn btn--primary btn--small" disabled={busy}>Save label</button>}
            <button type="button" className="link-btn" onClick={() => setEdit(null)}>Cancel</button>
          </div>
          {changed && <p className="meta" role="status">The canvas label changed. Review it above before saving your draft.</p>}
        </form>
      ) : (
        <div className="notebook__actions">
          <button type="button" className="link-btn" onClick={() => open(object.id)}>Open on canvas ↗</button>
          <button type="button" className="link-btn" disabled={object.revision < 1} onClick={() => setEdit({ revision: object.revision, text: object.text })}>Edit label</button>
        </div>
      )}
    </div>
  );
}
