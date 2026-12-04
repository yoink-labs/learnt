import { describe, expect, it } from "vitest";
import {
  ANSWER_TOLERANCE,
  commonIntersections,
  edgePoint,
  gradeRingAnswer,
  intersectCircles,
  markBox,
  markPoint,
  pairwiseIntersections,
  ringBox,
  ringCircle,
  type Circle,
  type Point,
} from "../src/index.ts";

const c = (cx: number, cy: number, r: number): Circle => ({ cx, cy, r });
const close = (p: Point | undefined, x: number, y: number, digits = 9) => {
  expect(p).toBeDefined();
  expect(p!.x).toBeCloseTo(x, digits);
  expect(p!.y).toBeCloseTo(y, digits);
};
const sorted = (ps: Point[]) => [...ps].sort((a, b) => a.x - b.x || a.y - b.y);

// The GPS fixture: receiver R = (300, 260); 3-4-5 triangles keep distances whole.
const R = { x: 300, y: 260 };
const A = c(180, 170, 150);
const B = c(400, 185, 125);
const C = c(360, 340, 100);

describe("ring parameters", () => {
  it("a ring's box is its bounding square; the center is the box center", () => {
    const box = ringBox({ x: 180, y: 170 }, 150);
    expect(box).toEqual({ x: 30, y: 20, width: 300, height: 300 });
    expect(ringCircle(box)).toEqual(A);
  });

  it("a mark's position is its box center", () => {
    expect(markPoint(markBox({ x: 10, y: -4 }))).toEqual({ x: 10, y: -4 });
  });

  it("labels attach to a ring's circle edge, not its box corner", () => {
    const p = edgePoint({ kind: "ring", ...ringBox({ x: 0, y: 0 }, 50) }, { x: 100, y: 100 });
    expect(Math.hypot(p.x, p.y)).toBeCloseTo(50, 9);
  });
});

describe("intersectCircles", () => {
  it("two crossing circles meet at two points on both circles", () => {
    const { relation, points } = intersectCircles(c(0, 0, 5), c(8, 0, 5));
    expect(relation).toBe("two");
    expect(sorted(points)).toEqual([
      { x: 4, y: -3 },
      { x: 4, y: 3 },
    ]);
  });

  it("works for any orientation", () => {
    const a = c(-3, 7, 10);
    const b = c(5, -2, 6);
    const { relation, points } = intersectCircles(a, b);
    expect(relation).toBe("two");
    for (const p of points) {
      expect(Math.hypot(p.x - a.cx, p.y - a.cy)).toBeCloseTo(a.r, 9);
      expect(Math.hypot(p.x - b.cx, p.y - b.cy)).toBeCloseTo(b.r, 9);
    }
  });

  it("externally tangent circles touch at one point", () => {
    const { relation, points } = intersectCircles(c(0, 0, 3), c(5, 0, 2));
    expect(relation).toBe("tangent");
    expect(points).toHaveLength(1);
    close(points[0], 3, 0);
  });

  it("internally tangent circles touch at one point, whichever is larger", () => {
    const big = intersectCircles(c(0, 0, 10), c(3, 0, 7));
    expect(big.relation).toBe("tangent");
    close(big.points[0], 10, 0);
    const small = intersectCircles(c(3, 0, 7), c(0, 0, 10));
    expect(small.relation).toBe("tangent");
    close(small.points[0], 10, 0);
  });

  it("separate and nested circles don't meet", () => {
    expect(intersectCircles(c(0, 0, 2), c(10, 0, 2))).toEqual({ relation: "separate", points: [] });
    expect(intersectCircles(c(0, 0, 10), c(1, 0, 2))).toEqual({ relation: "contained", points: [] });
    expect(intersectCircles(c(0, 0, 10), c(0, 0, 4))).toEqual({ relation: "contained", points: [] });
  });

  it("identical circles are coincident, with no discrete points", () => {
    expect(intersectCircles(c(4, 4, 9), c(4, 4, 9))).toEqual({ relation: "coincident", points: [] });
  });

  it("a near miss within the tolerance counts as tangent (no flicker while dragging)", () => {
    const gap = 0.4;
    expect(intersectCircles(c(0, 0, 50), c(100 + gap, 0, 50)).relation).toBe("separate");
    const t = intersectCircles(c(0, 0, 50), c(100 + gap, 0, 50), 0.5);
    expect(t.relation).toBe("tangent");
    close(t.points[0], 50, 0);
    // A slight overlap within the tolerance also reads as one touching point.
    expect(intersectCircles(c(0, 0, 50), c(100 - gap, 0, 50), 0.5).points).toHaveLength(1);
  });

  it("stays finite for very large and very small circles", () => {
    const big = intersectCircles(c(-900_000, 0, 600_000), c(900_000, 0, 1_200_001));
    expect(big.relation).toBe("two");
    for (const p of big.points) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    const huge = intersectCircles(c(0, 0, 5e160), c(8e160, 0, 5e160), 0);
    expect(huge.relation).toBe("two");
    expect(sorted(huge.points).map((p) => [p.x / 1e160, p.y / 1e160])).toEqual([
      [4, -3],
      [4, 3],
    ]);
    const tiny = intersectCircles(c(0, 0, 5e-160), c(8e-160, 0, 5e-160), 0);
    expect(tiny.relation).toBe("two");
    for (const p of tiny.points) {
      expect(p.x / 1e-160).toBeCloseTo(4, 9);
      expect(Math.abs(p.y / 1e-160)).toBeCloseTo(3, 9);
    }
    expect(intersectCircles(c(0, 0, 0), c(1, 0, 1)).points).toEqual([]);
    expect(intersectCircles(c(0, 0, -5), c(1, 0, 5)).points).toEqual([]);
  });
});

describe("commonIntersections", () => {
  it("two rings: both crossing points are candidates", () => {
    const pts = commonIntersections([A, B]);
    expect(pts).toHaveLength(2);
    expect(pts.some((p) => Math.hypot(p.x - R.x, p.y - R.y) < 1e-6)).toBe(true);
  });

  it("three rings that agree: one GPS fix at the receiver", () => {
    const pts = commonIntersections([A, B, C], 1e-6);
    expect(pts).toHaveLength(1);
    close(pts[0], R.x, R.y, 6);
  });

  it("three rings with a moved center share no point", () => {
    expect(commonIntersections([A, B, { ...C, cx: C.cx + 40 }], 1e-6)).toEqual([]);
  });

  it("merges near-duplicates within the tolerance", () => {
    // Nudge C by a hair: the three pairwise crossings near R are within the tolerance.
    const pts = commonIntersections([A, B, { ...C, cx: C.cx + 0.2 }], 0.5);
    expect(pts).toHaveLength(1);
    expect(Math.hypot(pts[0]!.x - R.x, pts[0]!.y - R.y)).toBeLessThan(0.5);
  });

  it("tangent rings share their one touching point", () => {
    expect(commonIntersections([c(0, 0, 3), c(5, 0, 2)])).toHaveLength(1);
  });

  it("separate rings, a single ring and duplicates of one ring have no discrete common point", () => {
    expect(commonIntersections([c(0, 0, 1), c(10, 0, 1)])).toEqual([]);
    expect(commonIntersections([A])).toEqual([]);
    expect(commonIntersections([A, { ...A }])).toEqual([]);
  });

  it("a duplicate ring doesn't change the answer", () => {
    expect(commonIntersections([A, B, { ...A }])).toHaveLength(2);
  });

  it("pairwise intersections list every pair in order", () => {
    const pairs = pairwiseIntersections([A, B, C]);
    expect(pairs.map((p) => [p.i, p.j])).toEqual([
      [0, 1],
      [0, 2],
      [1, 2],
    ]);
    expect(pairs.every((p) => p.relation === "two")).toBe(true);
  });
});

describe("gradeRingAnswer", () => {
  it("correct: a mark within the tolerance of the one fix", () => {
    const r = gradeRingAnswer([A, B, C], [{ x: R.x + 5, y: R.y - 4 }]);
    expect(r).toMatchObject({ status: "correct", correct: true, found: 1, extra: 0, marks: [true], tolerance: ANSWER_TOLERANCE });
    close(r.expected[0], R.x, R.y, 3);
  });

  it("partial: the fix plus a pairwise-only crossing", () => {
    const decoy = commonIntersections([A, B]).find((p) => Math.hypot(p.x - R.x, p.y - R.y) > 1)!;
    const r = gradeRingAnswer([A, B, C], [R, decoy]);
    expect(r).toMatchObject({ status: "partial", correct: false, found: 1, extra: 1, marks: [true, false] });
  });

  it("partial: one of two candidates for two rings", () => {
    const r = gradeRingAnswer([A, B], [R]);
    expect(r).toMatchObject({ status: "partial", found: 1, extra: 0 });
    expect(r.feedback).toMatch(/1 more point/);
  });

  it("one mark inside overlapping tolerance regions only identifies one fix", () => {
    const circles = [{ cx: 0, cy: 0, r: 8 }, { cx: 12, cy: 0, r: 8 }];
    const middle = { x: 6, y: 0 };
    expect(gradeRingAnswer(circles, [middle], 8)).toMatchObject({ found: 1, status: "partial" });
    expect(gradeRingAnswer(circles, [middle, { x: 6, y: -6 }], 8)).toMatchObject({ found: 2, status: "correct" });
  });

  it("incorrect: no marks, or marks off the rings", () => {
    expect(gradeRingAnswer([A, B, C], []).status).toBe("incorrect");
    expect(gradeRingAnswer([A, B, C], [{ x: 0, y: 0 }])).toMatchObject({ status: "incorrect", marks: [false] });
  });

  it("just outside the tolerance is a miss", () => {
    expect(gradeRingAnswer([A, B, C], [{ x: R.x + ANSWER_TOLERANCE + 0.5, y: R.y }]).status).toBe("incorrect");
    expect(gradeRingAnswer([A, B, C], [{ x: R.x + ANSWER_TOLERANCE - 0.5, y: R.y }]).status).toBe("correct");
  });

  it("rings moved apart: the answer is that no position fits", () => {
    const moved = [A, B, { ...C, cx: C.cx + 60 }];
    expect(gradeRingAnswer(moved, []).status).toBe("correct");
    expect(gradeRingAnswer(moved, [R]).status).toBe("incorrect");
  });

  it("a hand-placed ring a pixel off still has its fix", () => {
    const r = gradeRingAnswer([A, B, { ...C, cx: C.cx + 1 }], [R]);
    expect(r.expected).toHaveLength(1);
    expect(r.status).toBe("correct");
  });
});
