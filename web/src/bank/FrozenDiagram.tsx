import { plainProse } from "@learnt/protocol/markdown";
import { Prose } from "../markdown/Prose.tsx";
import { ChessDiagram } from "../chess/ChessBoard.tsx";
/**
 * The diagram as it was when the tutor asked (S13 Revisit):
 * read-only, from the objects at the question's canvas version. Submitted marks
 * show how they were graded.
 */
import { diagramBounds, gradedMarks, layoutObjects, markPoint, ringCenter, type Attempt, type CanvasObject, type PlacedObject, type Point } from "@learnt/protocol";
import { MathText } from "../math/MathText.tsx";
import { assetUrl } from "../api.ts";

export { diagramBounds, gradedMarks };

function Shape({ o, name, grade }: { o: PlacedObject; name: string; grade: boolean | undefined }) {
  switch (o.kind) {
    case "ring": {
      const c = ringCenter(o);
      return (
        <g className={`frozen__ring${o.author === "tutor" ? " frozen__ring--tutor" : ""}`}>
          <circle cx={c.x} cy={c.y} r={o.width / 2} />
          <circle cx={c.x} cy={c.y} r={4} className="frozen__center" />
          <text x={c.x} y={c.y + 20} textAnchor="middle">{o.author === "tutor" || o.createdBy === "tutor" ? plainProse(o.text) : o.text}</text>
        </g>
      );
    }
    case "mark": {
      const p = markPoint(o);
      return (
        <g className={`frozen__mark${grade === undefined ? "" : grade ? " frozen__mark--right" : " frozen__mark--wrong"}`} data-testid="frozen-mark">
          <circle cx={p.x} cy={p.y} r={o.width / 2} />
          <path d={`M ${p.x - 5} ${p.y - 5} L ${p.x + 5} ${p.y + 5} M ${p.x + 5} ${p.y - 5} L ${p.x - 5} ${p.y + 5}`} />
          <text x={p.x} y={p.y - o.width / 2 - 6} textAnchor="middle">
            {name}
            {grade === undefined ? "" : grade ? " ✓" : " ✗"}
          </text>
        </g>
      );
    }
    case "ellipse":
      return <ellipse className="frozen__shape" cx={o.x + o.width / 2} cy={o.y + o.height / 2} rx={o.width / 2} ry={o.height / 2} />;
    case "rect":
      return <rect className="frozen__shape" x={o.x} y={o.y} width={o.width} height={o.height} rx={6} />;
    case "chess":
      return <ChessDiagram object={o} />;
    case "image":
      return o.assetHash ? <image href={assetUrl(o.assetHash)} x={o.x} y={o.y} width={o.width} height={o.height} /> : null;
    case "arrow":
      return o.ends ? <line className="frozen__shape" x1={o.ends[0].x} y1={o.ends[0].y} x2={o.ends[1].x} y2={o.ends[1].y} /> : null;
    case "pen":
      return o.points ? <polyline className="frozen__shape" points={o.points.map((p) => `${o.x + p.x},${o.y + p.y}`).join(" ")} /> : null;
    case "text":
      return (
        <foreignObject x={o.x} y={o.y} width={o.width} height={o.height}>
          <div className="frozen__text">{o.transcription?.format === "text" ? <span className="cobj__line-text">{o.text}</span>
            : o.author === "tutor" || o.createdBy === "tutor" || o.sourceMessageId ? <Prose text={o.text} /> : <MathText text={o.text} />}</div>
        </foreignObject>
      );
    default:
      return null;
  }
}

export function FrozenDiagram({ objects, attempt, label, focusId, testId = "frozen-diagram", points = [], onMark }: {
  objects: readonly CanvasObject[];
  attempt: Attempt | null;
  label: string;
  /** S14: outline this object (a search result) among what surrounds it. */
  focusId?: string;
  testId?: string;
  points?: readonly Point[];
  onMark?: (point: Point) => void;
}) {
  const placed = layoutObjects(objects.filter((o) => !o.deleted));
  const box = diagramBounds(placed);
  const focused = focusId ? placed.filter((o) => o.id === focusId || o.anchorId === focusId) : [];
  // diagramBounds pads by 36; keep 8 of it around the outline.
  const focus = focused.length ? diagramBounds(focused) : null;
  const grades = gradedMarks(attempt);
  let n = 0;
  const names = new Map(placed.filter((o) => o.kind === "mark").map((o) => [o.id, `P${++n}`]));
  // Rings and shapes first, marks and text on top.
  const order = (o: PlacedObject) => (o.kind === "mark" ? 2 : o.kind === "text" ? 1 : 0);
  return (
    <svg
      className="frozen"
      role="img"
      aria-label={label}
      viewBox={`${box.x} ${box.y} ${box.width} ${box.height}`}
      preserveAspectRatio="xMidYMid meet"
      data-testid={testId}
      onClick={onMark && ((event) => {
        const matrix = event.currentTarget.getScreenCTM();
        if (!matrix) return;
        const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
        if (x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height) onMark({ x, y });
      })}
    >
      {[...placed].sort((a, b) => order(a) - order(b)).map((o) => (
        <Shape key={o.id} o={o} name={names.get(o.id) ?? ""} grade={grades.get(o.id)} />
      ))}
      {focus && (
        <rect className="frozen__focus" data-testid="frozen-focus" x={focus.x + 28} y={focus.y + 28} width={focus.width - 56} height={focus.height - 56} rx={10} />
      )}
      {points.map(({ x, y }, index) => <g key={index} className="frozen__mark">
        <circle cx={x} cy={y} r={8} />
        <path d={`M ${x - 5} ${y} h 10 M ${x} ${y - 5} v 10`} />
      </g>)}
    </svg>
  );
}
