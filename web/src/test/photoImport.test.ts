import { expect, it } from "vitest";
import { MAX_IMAGE_BYTES, WORLD_LIMIT } from "@learnt/protocol";
import { assetUrl } from "../api.ts";
import { hasFileDrop, pastedPhotos, photoBox, validatePhotoSize } from "../canvas/photoImport.ts";

const photo = new File(["bytes"], "handwriting.PNG", { type: "image/png" });
const text = new File(["notes"], "notes.txt", { type: "text/plain" });
const fileList = (...files: File[]) => files as unknown as FileList;
const clipboard = (files: File[], items: Partial<DataTransferItem>[] = []) =>
  ({ files: fileList(...files), items: items as unknown as DataTransferItemList });

it("pastes image files once and leaves text and active editors alone", () => {
  const item = { kind: "file", getAsFile: () => photo };
  expect(pastedPhotos(clipboard([text, photo], [item]), false)).toEqual([photo]);
  expect(pastedPhotos(clipboard([], [item]), false)).toEqual([photo]);
  expect(pastedPhotos(clipboard([text]), false)).toEqual([]);
  expect(pastedPhotos(clipboard([photo], [item]), true)).toEqual([]);
  const phone = new File([], "IMG_4351.HEIC");
  expect(pastedPhotos(clipboard([phone]), false)).toEqual([phone]);
});

it("accepts only native file drops, preserves aspect ratio and bounds coordinates", () => {
  expect(hasFileDrop({ types: ["text/plain", "Files"] })).toBe(true);
  expect(hasFileDrop({ types: ["text/uri-list"] })).toBe(false);
  expect(photoBox({ hash: "", mime: "image/png", size: 200, width: 100, height: 200, createdAt: "" },
    { x: WORLD_LIMIT + 1, y: 51.6 })).toEqual({ x: WORLD_LIMIT, y: 52, width: 195, height: 390 });
  expect(() => validatePhotoSize({ size: MAX_IMAGE_BYTES })).not.toThrow();
  expect(() => validatePhotoSize({ size: MAX_IMAGE_BYTES + 1 })).toThrow(/12 MB/);
});

it("uses the authenticated asset API for canvas photos", () => {
  expect(assetUrl("abc")).toBe("/api/v1/assets/abc");
});
