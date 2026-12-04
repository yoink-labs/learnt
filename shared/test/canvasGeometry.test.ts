import { describe, expect, it } from "vitest";
import { edgePoint, hitCanvasObject, layoutObjects, pathToObject, placedBounds, simplifyPath, type CanvasObject } from "../src/index.ts";

const o = (id: string, over: Partial<CanvasObject> = {}): CanvasObject => ({
  id,
  lessonId: "l",
  kind: "rect",
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  text: "",
  revision: 1,
  deleted: false,
  author: "learner",
  createdBy: "learner",
  createdAt: "a",
  updatedAt: "a",
  ...over,
});

describe("canvas geometry", () => {
  it("simplifies a freehand path but keeps its corners", () => {
    const line = Array.from({ length: 50 }, (_, i) => ({ x: i, y: i % 2 ? 0.2 : 0 }));
    expect(simplifyPath(line, 1)).toEqual([{ x: 0, y: 0 }, { x: 49, y: 0.2 }]);
    const corner = [...Array.from({ length: 10 }, (_, i) => ({ x: i * 10, y: 0 })), ...Array.from({ length: 10 }, (_, i) => ({ x: 90, y: (i + 1) * 10 }))];
    expect(simplifyPath(corner, 1)).toEqual([{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 90, y: 100 }]);
  });

  it("stores a path relative to its bounding box", () => {
    expect(pathToObject([{ x: 10, y: 20 }, { x: 40, y: 5 }])).toEqual({ x: 10, y: 5, width: 30, height: 15, points: [{ x: 0, y: 15 }, { x: 30, y: 0 }] });
  });

  it("places attached labels relative to their anchor and hides them with it", () => {
    const ring = o("ring", { kind: "ellipse", x: 300, y: 50 });
    const label = o("label", { kind: "text", anchorId: "ring", x: 20, y: -30, width: 80, height: 24 });
    const note = o("note", { kind: "text", x: 5, y: 5 });
    expect(layoutObjects([ring, label, note]).map((p) => [p.id, p.x, p.y])).toEqual([
      ["ring", 300, 50],
      ["label", 320, 20],
      ["note", 5, 5],
    ]);
    expect(layoutObjects([label, note]).map((p) => p.id)).toEqual(["note"]);
  });

  it("attaches arrow ends to object edges and falls back to the stored points", () => {
    const a = o("a", { x: 0, y: 0 });
    const b = o("b", { kind: "ellipse", x: 300, y: 0 });
    const arrow = o("arr", { kind: "arrow", x: 50, y: 50, width: 300, height: 1, points: [{ x: 0, y: 0 }, { x: 300, y: 0 }], fromId: "a", toId: "b" });
    const placed = layoutObjects([a, b, arrow]).find((p) => p.id === "arr")!;
    expect(placed.ends).toEqual([{ x: 100, y: 50 }, { x: 300, y: 50 }]);
    expect(placedBounds(placed)).toEqual({ x: 100, y: 50, width: 200, height: 1 });
    const label = o("label", { kind: "text", x: 20, anchorId: "b" });
    expect(layoutObjects([{ ...arrow, toId: "label" }, label, b, a])[0]!.ends?.[1]).toEqual({ x: 320, y: 50 });
    const loose = layoutObjects([arrow]).find((p) => p.id === "arr")!;
    expect(loose.ends).toEqual([{ x: 50, y: 50 }, { x: 350, y: 50 }]);
    expect(edgePoint({ ...b }, { x: 350, y: 300 })).toEqual({ x: 350, y: 100 });
  });

  it("hits a ring at its handle or outline and selects overlapping notes in paint order", () => {
    const objects = layoutObjects([
      o("ring", { kind: "ring" }),
      o("earlier", { kind: "text", x: 94, y: 92, width: 20, height: 16 }),
      o("later", { kind: "text", x: 94, y: 92, width: 20, height: 16 }),
      o("stroke", { kind: "pen", x: 200, points: [{ x: 0, y: 0 }, { x: 100, y: 100 }] }),
    ]);
    expect(hitCanvasObject(objects, { x: 50, y: 50 }, 8)?.id).toBe("ring");
    expect(hitCanvasObject(objects, { x: 50, y: 100 }, 8)?.id).toBe("ring");
    expect(hitCanvasObject(objects, { x: 50, y: 72 }, 8)).toBeUndefined();
    expect(hitCanvasObject(objects, { x: 100, y: 100 }, 8)?.id).toBe("later");
    expect(hitCanvasObject(objects, { x: 242, y: 47 }, 8)?.id).toBe("stroke");
    expect(hitCanvasObject(objects, { x: 242, y: 80 }, 8)).toBeUndefined();
  });
});
