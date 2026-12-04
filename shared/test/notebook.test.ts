import { describe, expect, it } from "vitest";
import { applyEvent, fromSnapshot, type LessonSnapshot, type NotebookPage, type NotebookPageEvent, type NotebookOrderEvent } from "../src/index.ts";

const date = "2026-12-04T10:00:00Z";
const lesson = { id: "lesson", title: "GPS", createdAt: date, updatedAt: date, latestSequence: 1 };
const original: LessonSnapshot = { schemaVersion: 1, lesson, latestSequence: 1, turns: [], messages: [], objects: [] };
const page: NotebookPage = {
  id: "notes", title: "Ranging", revision: 1, author: "tutor", createdBy: "tutor", updatedAt: date, blocks: [],
  source: { turnId: "turn", messageId: "message", canvasSequence: 1 },
};
const change = (sequence: number, pageId: string, next: NotebookPage | null): NotebookPageEvent => ({
  schemaVersion: 1, lessonId: lesson.id, commandId: `cmd-${sequence}`, type: "notebook.page_changed", sequence,
  result: { pageId, page: next },
});

describe("sequenced notebook protocol", () => {
  it("adds a page on replay, skips duplicate receipts and keeps chat state untouched", () => {
    const state = fromSnapshot(original);
    expect(state.notebook).toEqual([]);
    const first = change(2, page.id, page);
    const created = applyEvent(state, first);
    expect(created.notebook).toEqual([page]);
    expect(created.messages).toBe(state.messages);
    expect(created.provisional).toBe(state.provisional);
    expect(applyEvent(created, first)).toBe(created);
  });

  it("preserves stable IDs when moving or replacing a page and will not replay an undone page", () => {
    const second = { ...page, id: "second" };
    const state = fromSnapshot({ ...original, notebook: [page, second] });
    const move: NotebookOrderEvent = {
      schemaVersion: 1, lessonId: lesson.id, commandId: "move", type: "notebook.reordered", sequence: 2,
      result: { pageIds: [second.id, page.id] },
    };
    const moved = applyEvent(state, move);
    const renamed = { ...second, title: "New title", revision: 2 };
    const updated = applyEvent(moved, change(3, second.id, renamed));
    expect(updated.notebook).toEqual([renamed, page]);
    const undone = applyEvent(updated, change(4, page.id, null));
    expect(undone.notebook).toEqual([renamed]);
    expect(applyEvent(undone, change(3, page.id, page))).toBe(undone);
    expect(applyEvent(undone, change(6, page.id, page))).toMatchObject({ needsSnapshot: true, notebook: [renamed] });
  });
});
