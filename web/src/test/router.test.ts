import { describe, expect, it } from "vitest";
import { parseRoute } from "../router.ts";

describe("parseRoute", () => {
  it("parses study routes and decodes goal IDs", () => {
    expect(parseRoute("#/study")).toEqual({ name: "study", goalId: undefined });
    expect(parseRoute("#/study/new")).toEqual({ name: "study", creating: true });
    expect(parseRoute("#/study/lsn%201")).toEqual({ name: "study", goalId: "lsn 1" });
  });

  it.each(["#/study/%", "#/lessons/%C0"])("recovers from malformed URL encoding in %s", (hash) => {
    expect(parseRoute(hash)).toEqual({ name: "home" });
  });

  it("parses lesson attempt targets", () => {
    expect(parseRoute("#/lessons/lsn_1?attempt=att_1")).toEqual({
      name: "lesson",
      lessonId: "lsn_1",
      target: { kind: "attempt", id: "att_1" },
    });
  });
});
