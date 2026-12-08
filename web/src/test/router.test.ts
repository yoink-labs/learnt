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

  it("keeps distinct submission IDs within an assessment round", () => {
    const run = "#/assessments/runs/run%2F1";
    expect(parseRoute(`${run}?attempt=first%2Banswer`)).toEqual({
      name: "assessments", runId: "run/1", attemptId: "first+answer",
    });
    expect(parseRoute(`${run}?attempt=revised%2Fanswer`)).toEqual({
      name: "assessments", runId: "run/1", attemptId: "revised/answer",
    });
    expect(parseRoute(run)).toEqual({ name: "assessments", runId: "run/1" });
    expect(parseRoute("#/assessments?goal=goal_1&attempt=unscoped")).toEqual({
      name: "assessments", runId: undefined,
    });
  });
});

it("opens concept-map and precise concept passage links", () => {
  expect(parseRoute("#/concepts")).toEqual({ name: "concepts" });
  expect(parseRoute("#/concepts/concept%2F1")).toEqual({ name: "concepts", conceptId: "concept/1" });
  expect(parseRoute("#/concepts/%")).toEqual({ name: "home" });
  expect(parseRoute("#/lessons/lsn_1?message=msg_1&start=3&end=25&connections=1")).toEqual({
    name: "lesson", lessonId: "lsn_1", target: { kind: "message", id: "msg_1", range: { start: 3, end: 25 } }, connections: true,
  });
  expect(parseRoute("#/lessons/lsn_1?message=msg_1&start=4&end=3")).toMatchObject({ target: { kind: "message", id: "msg_1" } });
});
