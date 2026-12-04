import { expect, it } from "vitest";
import { preserveWorkSelection } from "../coaching/selection.ts";

it("keeps the cursor on either side of a tutor spelling correction", () => {
  const before = "Please recieve the parcel.";
  const after = "Please receive the parcel.";
  expect(preserveWorkSelection(before, after, { start: 4, end: 4 })).toEqual({ start: 4, end: 4 });
  expect(preserveWorkSelection(before, after, { start: before.length, end: before.length })).toEqual({ start: after.length, end: after.length });
});

it("preserves a selection after a length-changing fix and its Undo", () => {
  const before = "We wrote an adress.";
  const after = "We wrote an address.";
  const original = { start: before.indexOf("adress"), end: before.length };
  const selection = preserveWorkSelection(before, after, original);
  expect(after.slice(selection.start, selection.end)).toBe("address.");
  expect(preserveWorkSelection(after, before, selection)).toEqual(original);
});

it("keeps a caret at the same following character when a correction inserts a letter there", () => {
  const before = "The adress changed.";
  const after = "The address changed.";
  const boundary = before.indexOf("r");
  expect(preserveWorkSelection(before, after, { start: boundary, end: boundary })).toEqual({ start: boundary + 1, end: boundary + 1 });
});
