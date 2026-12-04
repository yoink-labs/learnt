/**
 * Canvas layout shared by web and the native canvas: freehand path
 * simplification, path bounding boxes, and resolving attached labels and
 * arrow ends to world positions. Pure functions over committed or previewed
 * objects, so a history preview lays out exactly like the live canvas.
 */
import type { CanvasObject, ObjectGeometry, PathPoint } from "./canvas.ts";
import type { Point } from "./viewport.ts";

/** Ramer–Douglas–Peucker: drop points closer than `tolerance` to the simplified line. */
export function simplifyPath(points: readonly PathPoint[], tolerance = 1.5): PathPoint[] {
  if (points.length <= 2) return points.map((p) => ({ x: p.x, y: p.y }));
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1;
    let dist = tolerance;
    for (let i = a + 1; i < b; i++) {
      const d = segmentDistance(points[i]!, points[a]!, points[b]!);
      if (d > dist) {
        dist = d;
        worst = i;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  return points.filter((_, i) => keep[i]).map((p) => ({ x: p.x, y: p.y }));
}

function segmentDistance(p: PathPoint, a: PathPoint, b: PathPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Store a world-space path as an object: x/y/width/height is its bounding box
 * (at least 1×1) and `points` are relative to x/y, so moving it changes x/y only.
 */
export function pathToObject(world: readonly PathPoint[]): ObjectGeometry & { points: PathPoint[] } {
  const xs = world.map((p) => p.x);
  const ys = world.map((p) => p.y);
  const x = Math.round(Math.min(...xs));
  const y = Math.round(Math.min(...ys));
  const points = world.map((p) => ({ x: Math.round(p.x - x), y: Math.round(p.y - y) }));
  return {
    x,
    y,
    width: Math.max(1, ...points.map((p) => p.x)),
    height: Math.max(1, ...points.map((p) => p.y)),
    points,
  };
}

/** An object as drawn: absolute position (labels resolved), and both arrow ends in world space. */
export interface PlacedObject extends CanvasObject {
  /** Arrow only: start and end after attaching to objects. */
  ends?: [Point, Point];
}

const center = (o: ObjectGeometry): Point => ({ x: o.x + o.width / 2, y: o.y + o.height / 2 });

/** Where the line from the box's center towards `toward` leaves the box (or ellipse). */
export function edgePoint(o: ObjectGeometry & { kind: string }, toward: Point): Point {
  const c = center(o);
  const dx = toward.x - c.x;
  const dy = toward.y - c.y;
  if (!dx && !dy) return c;
  const rx = o.width / 2;
  const ry = o.height / 2;
  let t: number;
  if (o.kind === "ellipse" || o.kind === "ring") {
    t = 1 / Math.sqrt((dx * dx) / (rx * rx) + (dy * dy) / (ry * ry));
  } else {
    t = Math.min(dx ? rx / Math.abs(dx) : Infinity, dy ? ry / Math.abs(dy) : Infinity);
  }
  t = Math.min(t, 1); // `toward` inside the shape: stop there
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/**
 * Lay out visible objects. Free objects keep their stored position. A label
 * is placed relative to its anchor; a label whose anchor isn't visible (deleted,
 * or not yet created at a previewed sequence) is hidden with it. Labels can't
 * anchor to labels. Arrow ends attached to a visible object meet its edge.
 */
export function layoutObjects(objects: readonly CanvasObject[]): PlacedObject[] {
  const byId = new Map(objects.map((o) => [o.id, o]));
  const placed: PlacedObject[] = [];
  for (const o of objects) {
    if (o.anchorId) {
      const anchor = byId.get(o.anchorId);
      if (!anchor || anchor.anchorId) continue;
      placed.push({ ...o, x: anchor.x + o.x, y: anchor.y + o.y });
      continue;
    }
    placed.push(o);
  }
  const visible = new Map(placed.map((o) => [o.id, o]));
  return placed.map((o) => o.kind === "arrow" ? { ...o, ends: arrowEnds(o, visible) } : o);
}

function arrowEnds(o: CanvasObject, byId: Map<string, CanvasObject>): [Point, Point] {
  const [p0 = { x: 0, y: 0 }, p1 = { x: o.width, y: o.height }] = o.points ?? [];
  const from = o.fromId ? byId.get(o.fromId) : undefined;
  const to = o.toId ? byId.get(o.toId) : undefined;
  const fromIsBox = from && from.kind !== "arrow";
  const toIsBox = to && to.kind !== "arrow";
  let a: Point = { x: o.x + p0.x, y: o.y + p0.y };
  let b: Point = { x: o.x + p1.x, y: o.y + p1.y };
  // Aim each attached end at the other end's center (or point), then clip to the edge.
  const aimA = toIsBox ? center(to!) : b;
  const aimB = fromIsBox ? center(from!) : a;
  if (fromIsBox) a = edgePoint(from!, aimA);
  if (toIsBox) b = edgePoint(to!, aimB);
  return [a, b];
}

/** Bounding box of a placed object (arrows use their resolved ends). */
export function placedBounds(o: PlacedObject): ObjectGeometry {
  if (!o.ends) return { x: o.x, y: o.y, width: o.width, height: o.height };
  const [a, b] = o.ends;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, width: Math.max(1, Math.abs(a.x - b.x)), height: Math.max(1, Math.abs(a.y - b.y)) };
}

/** Select the foremost rendered shape. Distance is in world units. */
export function hitCanvasObject(objects: readonly PlacedObject[], point: Point, tolerance: number): PlacedObject | undefined {
  for (let i = objects.length - 1; i >= 0; i--) {
    const object = objects[i]!;
    if (object.ends) {
      if (segmentDistance(point, ...object.ends) <= tolerance) return object;
      continue;
    }
    const x = point.x - object.x;
    const y = point.y - object.y;
    if (object.kind === "pen") {
      const path = object.points ?? [];
      if (path.slice(1).some((end, j) => segmentDistance({ x, y }, path[j]!, end) <= tolerance)) return object;
      continue;
    }
    if (object.kind === "ring") {
      const radius = object.width / 2;
      const distance = Math.hypot(x - radius, y - radius);
      if (distance <= tolerance || Math.abs(distance - radius) <= tolerance) return object;
      continue;
    }
    if (object.kind === "ellipse") {
      const rx = object.width / 2;
      const ry = object.height / 2;
      if (Math.hypot((x - rx) / (rx + tolerance), (y - ry) / (ry + tolerance)) <= 1) return object;
      continue;
    }
    if (x >= -tolerance && x <= object.width + tolerance && y >= -tolerance && y <= object.height + tolerance) return object;
  }
  return undefined;
}
