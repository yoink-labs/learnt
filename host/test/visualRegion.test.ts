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

it("includes crossing tethers and aims a ring radius at its first attached label", async () => {
  const target: CanvasObject = {
    id: "target", lessonId: "one", revision: 1, deleted: false, author: "learner", createdBy: "learner",
    createdAt: "", updatedAt: "", kind: "rect", x: 0, y: 0, width: 40, height: 40, text: "",
  };
  const ring: CanvasObject = { ...target, id: "ring", kind: "ring", x: -350, width: 100, height: 100 };
  const label: CanvasObject = { ...target, id: "label", kind: "text", anchorId: ring.id, x: 700, y: 30 };
  const cache = new VisualRegionCache();
  const crop = cache.plan("one", [target, ring, label], target.id)!;
  expect(crop.region.objects.map((o) => o.objectId)).toEqual(["target", "label"]);
  // The radius is horizontal through the right half of the ring.
  const plan = cache.plan("one", [ring, label], ring.id)!;
  const { data, info } = await sharp(await cache.image(plan, null)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const scale = info.width / plan.region.bounds.width;
  const y = Math.round((50 - plan.region.bounds.y) * scale);
  const x = Math.round((-288 - plan.region.bounds.x) * scale);
  const reds = [-1, 0, 1].flatMap((dy) =>
    Array.from({ length: 30 }, (_, dx) => data[((y + dy) * info.width + x + dx) * info.channels]!),
  );
  expect(Math.min(...reds)).toBeLessThan(140);
});
