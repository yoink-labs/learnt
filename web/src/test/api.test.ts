import { describe, expect, it, vi } from "vitest";
import { api, relativeTime, titleFromQuestion } from "../api.ts";
import { parseRoute } from "../router.ts";

describe("web helpers", () => {
  it("keeps a truncated success receipt eligible for a same-ID network retry", async () => {
    vi.stubGlobal("fetch", async () => new Response('{"commandId":'));
    try {
      await expect(api.command("lesson", { commandId: "c", kind: "message.send", text: "hello" }))
        .rejects.toMatchObject({ status: 0, code: "network" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("saves the same draft revision when an older host rejects the selection field", async () => {
    const legacy = { clientId: "web", draft: "draft", draftAt: 12 };
    const body = { ...legacy, draftSelection: { start: 1, end: 3 } };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({
      error: { code: "bad_request", message: "body.draftSelection: unexpected field" },
    }, { status: 400 })).mockResolvedValueOnce(Response.json(legacy));
    vi.stubGlobal("fetch", fetch);
    try {
      await expect(api.saveReading("lesson", body)).resolves.toEqual(legacy);
      expect(fetch.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([body, legacy]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("derives a lesson title from a question", () => {
    expect(titleFromQuestion("  Why does flipping a spinning wheel turn the chair?\nmore")).toBe(
      "Why does flipping a spinning wheel turn the chair?",
    );
    const long = "word ".repeat(40);
    const title = titleFromQuestion(long, 30);
    expect(title.length).toBeLessThanOrEqual(30);
    expect(title.endsWith("…")).toBe(true);
    expect(titleFromQuestion("   ")).toBe("Untitled lesson");
  });

  it("formats relative times", () => {
    const now = Date.parse("2026-12-04T12:00:00Z");
    expect(relativeTime("2026-12-04T11:59:50Z", now)).toBe("just now");
    expect(relativeTime("2026-12-04T11:42:00Z", now)).toBe("18 min ago");
    expect(relativeTime("2026-12-03T12:00:00Z", now)).toBe("yesterday");
  });

  it("parses hash routes", () => {
    expect(parseRoute("#/lessons/lsn_1")).toEqual({ name: "lesson", lessonId: "lsn_1" });
    expect(parseRoute("")).toEqual({ name: "home" });
  });
});
