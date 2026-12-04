/**
 * GPS distance rings (S10): pure geometry shared by the host (grading an
 * attempt) and the clients (drawing intersections live while a center moves).
 *
 * A ring is stored as a canvas object of kind "ring" whose box is the circle's
 * bounding square: center = (x + width/2, y + height/2), radius = width/2.
 * Moving the object moves the center; the radius (the measured distance) stays.
 * A candidate mark is a "mark" object; its position is the center of its box.
 *
 * Everything here is computed from those parameters, never stored, so the
 * intersections of a submitted canvas revision can always be recomputed.
 */
import type { CanvasObject, ObjectGeometry } from "./canvas.ts";
import type { Point } from "./viewport.ts";

export interface Circle {
  cx: number;
  cy: number;
  r: number;
}

/** Side of a candidate mark's box in world units; its position is the box center. */
export const MARK_SIZE = 24;
/** Default grading tolerance in world units (distance from a computed intersection). */
export const ANSWER_TOLERANCE = 12;
/** Numerical tolerance for "these circles touch" (world units). */
export const GEOMETRY_EPSILON = 1e-6;

export const ringCircle = (o: ObjectGeometry): Circle => ({ cx: o.x + o.width / 2, cy: o.y + o.height / 2, r: o.width / 2 });

export const ringCenter = (o: ObjectGeometry): Point => ({ x: o.x + o.width / 2, y: o.y + o.height / 2 });

/** The box of a ring with this center and radius. */
export function ringBox(center: Point, r: number): ObjectGeometry {
  return { x: center.x - r, y: center.y - r, width: 2 * r, height: 2 * r };
}

/** A candidate mark's position (its box center). */
export const markPoint = (o: ObjectGeometry): Point => ({ x: o.x + o.width / 2, y: o.y + o.height / 2 });

/** The box of a mark at `p`. */
export function markBox(p: Point, size = MARK_SIZE): ObjectGeometry {
  return { x: p.x - size / 2, y: p.y - size / 2, width: size, height: size };
}

export type CircleRelation =
  /** Two crossing points. */
  | "two"
  /** Touching at one point (outside or inside), within the tolerance. */
  | "tangent"
  /** Too far apart to meet. */
  | "separate"
  /** One circle inside the other without touching. */
  | "contained"
  /** Same circle: every point is shared. No discrete intersection. */
  | "coincident";

export interface CircleIntersection {
  relation: CircleRelation;
  points: Point[];
}

/**
 * Where two circles meet. `tolerance` (world units) decides when a near miss
 * or a near overlap counts as tangency, so a circle dragged to "just touch"
 * another reports one point instead of flickering between none and two.
 */
export function intersectCircles(a: Circle, b: Circle, tolerance = GEOMETRY_EPSILON): CircleIntersection {
  if (
    !Number.isFinite(a.cx) ||
    !Number.isFinite(a.cy) ||
    !Number.isFinite(b.cx) ||
    !Number.isFinite(b.cy) ||
    !(a.r > 0 && Number.isFinite(a.r)) ||
    !(b.r > 0 && Number.isFinite(b.r))
  ) {
    return { relation: "separate", points: [] };
  }
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const d = Math.hypot(dx, dy);
  if (d <= tolerance && Math.abs(a.r - b.r) <= tolerance) return { relation: "coincident", points: [] };
  const sum = a.r + b.r;
  const diff = Math.abs(a.r - b.r);
  if (d > sum + tolerance) return { relation: "separate", points: [] };
  if (d < diff - tolerance) return { relation: "contained", points: [] };
  if (d <= tolerance) return { relation: "contained", points: [] }; // concentric, different radii
  const ux = dx / d;
  const uy = dy / d;
  if (Math.abs(d - sum) <= tolerance || Math.abs(d - diff) <= tolerance) {
    // Tangent: the touching point lies on the line of centers.
    const outside = Math.abs(d - sum) <= Math.abs(d - diff);
    const t = outside ? a.r : a.r >= b.r ? a.r : -a.r;
    return { relation: "tangent", points: [{ x: a.cx + ux * t, y: a.cy + uy * t }] };
  }
  // Scale by max(d, a.r, b.r) and factor differences of squares to avoid overflow/underflow
  // and catastrophic cancellation for very large, very small, or near-tangent circles.
  const scale = Math.max(d, a.r, b.r);
  const ds = d / scale;
  const ra = a.r / scale;
  const rb = b.r / scale;
  const alongs = (ds + ((ra - rb) * (ra + rb)) / ds) / 2;
  const hs = Math.sqrt(Math.max(0, (ra - alongs) * (ra + alongs)));
  const along = alongs * scale;
  const h = hs * scale;
  const mx = a.cx + ux * along;
  const my = a.cy + uy * along;
  return {
    relation: "two",
    points: [
      { x: mx - uy * h, y: my + ux * h },
      { x: mx + uy * h, y: my - ux * h },
    ],
  };
}

export interface PairIntersection {
  /** Indexes into the circle list, i < j. */
  i: number;
  j: number;
  relation: CircleRelation;
  points: Point[];
}

/** Every pair's intersection, in index order. */
export function pairwiseIntersections(circles: readonly Circle[], tolerance = GEOMETRY_EPSILON): PairIntersection[] {
  const out: PairIntersection[] = [];
  for (let i = 0; i < circles.length; i++) {
    for (let j = i + 1; j < circles.length; j++) {
      const { relation, points } = intersectCircles(circles[i]!, circles[j]!, tolerance);
      out.push({ i, j, relation, points });
    }
  }
  return out;
}

/** How far `p` is from lying on the circle. */
export const offCircle = (c: Circle, p: Point) => Math.abs(Math.hypot(p.x - c.cx, p.y - c.cy) - c.r);

/**
 * Points that lie on every circle (within `tolerance`): one GPS fix for three
 * rings that agree, two candidates for two crossing rings, none when the rings
 * don't share a point. Coincident circles add no constraint beyond each other.
 * Near-duplicates (within `tolerance`) are merged by averaging.
 */
export function commonIntersections(circles: readonly Circle[], tolerance = GEOMETRY_EPSILON): Point[] {
  if (circles.length < 2) return [];
  // Drop exact duplicates so two identical rings behave like one.
  const unique: Circle[] = [];
  for (const c of circles) {
    if (!unique.some((u) => Math.hypot(u.cx - c.cx, u.cy - c.cy) <= tolerance && Math.abs(u.r - c.r) <= tolerance)) unique.push(c);
  }
  if (unique.length < 2) return [];
  const candidates = pairwiseIntersections(unique, tolerance).flatMap((p) => p.points);
  const found: Array<{ sum: Point; n: number }> = [];
  for (const p of candidates) {
    if (!unique.every((c) => offCircle(c, p) <= tolerance)) continue;
    const near = found.find((f) => Math.hypot(f.sum.x / f.n - p.x, f.sum.y / f.n - p.y) <= tolerance);
    if (near) {
      near.sum = { x: near.sum.x + p.x, y: near.sum.y + p.y };
      near.n += 1;
    } else {
      found.push({ sum: { ...p }, n: 1 });
    }
  }
  return found.map((f) => ({ x: f.sum.x / f.n, y: f.sum.y / f.n })).sort((a, b) => a.y - b.y || a.x - b.x);
}

// ---------------------------------------------------------------- grading

export type RingAnswerStatus = "correct" | "partial" | "incorrect";

export interface RingAnswerResult {
  status: RingAnswerStatus;
  correct: boolean;
  /** The computed positions every ring passes through (empty when the rings share none). */
  expected: Point[];
  /** Expected positions with a candidate mark within the tolerance. */
  found: number;
  /** Marks that are not within the tolerance of any expected position. */
  extra: number;
  /** Per submitted mark, in order: whether it is within the tolerance of an expected position. */
  marks: boolean[];
  tolerance: number;
  /** A short plain-language explanation. */
  feedback: string;
}

/**
 * Grade candidate marks against the rings' common intersections, computed from
 * the rings' parameters at submission. Correct = every common point has a mark
 * nearby and every mark is near a common point. If the rings share no point,
 * the correct answer is no marks.
 */
export function gradeRingAnswer(circles: readonly Circle[], marks: readonly Point[], tolerance = ANSWER_TOLERANCE): RingAnswerResult {
  // Grading uses a small geometric tolerance for "rings meet" (a ring placed by
  // hand is rarely exact) and the answer tolerance for "mark is at the point".
  const expected = commonIntersections(circles, Math.max(GEOMETRY_EPSILON, tolerance / 4));
  const hits = marks.map((m) => expected.some((e) => Math.hypot(e.x - m.x, e.y - m.y) <= tolerance));
  // Match each distinct candidate to at most one fix. Reassign an ambiguous mark
  // when a later fix needs it and the earlier fix has another candidate.
  const owner = new Map<number, Point>();
  function match(fix: Point, visited: Set<number>): boolean {
    return marks.some((mark, i) => {
      if (visited.has(i) || Math.hypot(fix.x - mark.x, fix.y - mark.y) > tolerance) return false;
      visited.add(i);
      const previous = owner.get(i);
      if (previous && !match(previous, visited)) return false;
      owner.set(i, fix);
      return true;
    });
  }
  const found = expected.filter((fix) => match(fix, new Set())).length;
  const extra = hits.filter((h) => !h).length;
  const n = expected.length;
  let status: RingAnswerStatus;
  let feedback: string;
  if (n === 0) {
    status = marks.length === 0 ? "correct" : "incorrect";
    feedback =
      marks.length === 0
        ? "Right — these rings don't all meet, so no position fits every distance."
        : "These rings don't all meet at one point, so no position fits every distance. Move a center back, or undo your drags.";
  } else if (found === n && extra === 0) {
    status = "correct";
    feedback = n === 1 ? "Correct — that is the only point on every ring." : `Correct — you found all ${n} points that lie on every ring.`;
  } else if (found > 0) {
    status = "partial";
    const missing = n - found;
    feedback = [
      `You found ${found} of ${n} point${n === 1 ? "" : "s"} on every ring.`,
      missing ? `${missing} more ${missing === 1 ? "point lies" : "points lie"} on all the rings.` : "",
      extra ? `${extra} mark${extra === 1 ? " isn't" : "s aren't"} on every ring.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  } else {
    status = "incorrect";
    feedback =
      marks.length === 0
        ? "Mark where the receiver could be: a point that lies on every ring."
        : "None of your marks lies on every ring. A position must be the right distance from each satellite.";
  }
  return { status, correct: status === "correct", expected, found, extra, marks: hits, tolerance, feedback };
}

/** The live (not deleted) rings and marks of a canvas, in its draw order. */
export function ringsAndMarks(objects: readonly CanvasObject[]): { rings: CanvasObject[]; marks: CanvasObject[] } {
  return {
    rings: objects.filter((o) => o.kind === "ring" && !o.deleted),
    marks: objects.filter((o) => o.kind === "mark" && !o.deleted),
  };
}
