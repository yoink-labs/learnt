import { expect, it } from "vitest";
import sharp from "sharp";
import type { CanvasObject } from "@learnt/protocol";
import { VisualRegionCache } from "../src/visualRegion.ts";

it("keys the raster by lesson, region, revisions and rendering parameters", async () => {
  const object: CanvasObject = {
    id: "shape", lessonId: "one", revision: 1, deleted: false,
    author: "learner", createdBy: "learner", createdAt: "", updatedAt: "",
    kind: "rect", x: -30, y: 15, width: 100, height: 80, text: "Signal",
  };
  const cache = new VisualRegionCache();
  const original = cache.plan("one", [object], "shape")!;
  const same = cache.plan("one", [object], "shape")!;
  expect(cache.image(original, null)).toBe(cache.image(same, null));
  expect(cache.plan("one", [{ ...object, lessonId: "two" }], "shape")).toBeUndefined();
  const otherLesson = cache.plan("two", [{ ...object, lessonId: "two" }], "shape")!;
  expect(otherLesson.region.id).not.toBe(original.region.id);

  const smaller = cache.plan("one", [object], "shape", { ...original.parameters, maxSide: 128 })!;
  expect(smaller.region.bounds).toEqual(original.region.bounds);
  expect(smaller.region.id).not.toBe(original.region.id);
  expect(await sharp(await cache.image(smaller, null)).metadata()).toMatchObject({ format: "png", width: 128 });
  const wider = cache.plan("one", [object], "shape", { ...original.parameters, padding: 60 })!;
  expect(wider.region.bounds.width).toBeGreaterThan(original.region.bounds.width);
  expect(wider.region.id).not.toBe(original.region.id);
  expect(cache.plan("one", [{ ...object, revision: 2 }], "shape")!.region.id).not.toBe(original.region.id);
});
