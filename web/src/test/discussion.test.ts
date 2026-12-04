import { describe, expect, it } from "vitest";
import { WORLD_LIMIT } from "@learnt/protocol";
import { followTutor, pauseFollowing, returnPosition, type CanvasPosition } from "../canvas/follow.ts";
import { exchangeTop, keepReplyCommand, quotedPassage, replyTextSourceOffset, selectionReference } from "../discussion.ts";

describe("discussing a selection", () => {
  it("stops following on manual pan and returns to the original position and selection", () => {
    const origin: CanvasPosition = { viewport: { x: 12, y: 20, zoom: 1.4 }, selectedObjectId: "a" };
    const passage = quotedPassage("reply", "🙂 Exact radius", 3, 8);
    const first = followTutor({ mode: "idle" }, origin, { x: 120, y: 80, zoom: 1.4 });
    const second = followTutor(first, { ...origin, selectedObjectId: "b" }, { x: 300, y: 200, zoom: 1.4 });
    expect(second).toMatchObject({ mode: "following", viewport: { x: 300 } });

    const paused = pauseFollowing(second);
    expect(paused.mode).toBe("paused");
    expect(followTutor(paused, origin, { x: 800, y: 800, zoom: 1 })).toBe(paused);
    expect(returnPosition(paused)).toEqual(origin);
    expect(passage?.preview).toBe("Exact");
    expect(selectionReference(passage)).toEqual({ kind: "passage", messageId: "reply", start: 3, end: 8 });
  });

  it("uses stored offsets for escaped dollars in rendered replies", () => {
    const source = "A \\$5 note";
    expect(replyTextSourceOffset(source, "A $5 note", 2)).toBe(2);
    expect(replyTextSourceOffset(source, "A $5 note", 4)).toBe(5);
    expect(replyTextSourceOffset(source, source, 4)).toBe(4);
  });

  it("keeps a reply using its original message ID and scrolls to that reply on backlink open", () => {
    expect(keepReplyCommand("reply-2", "one-intent", { x: -80, y: -60, zoom: 2 })).toEqual({
      kind: "canvas.keep_reply", messageId: "reply-2", commandId: "one-intent", x: -5, y: 50,
    });
    expect(keepReplyCommand("reply-2", "neg-clamp", { x: -2_000_000, y: -2_000_000, zoom: 1 })).toMatchObject({
      x: -WORLD_LIMIT, y: -WORLD_LIMIT,
    });
    const messages = [{ id: "reply-1", top: 42 }, { id: "reply-2", top: 360 }, { id: "reply-3", top: 700 }];
    expect(exchangeTop(messages, "reply-2")).toBe(348);
    expect(exchangeTop(messages, "missing")).toBeUndefined();
  });
});
