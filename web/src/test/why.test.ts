import { describe, expect, it } from "vitest";
import type { LessonObservations, Observation, ObservationView } from "@learnt/protocol";
import { focused, revisionLines, whyByTurn } from "../evidence/whyText.ts";

const obs = (id: string, extra: Partial<Observation> = {}): Observation => ({
  id,
  lessonId: "l",
  kind: "observation",
  topic: "gps",
  skill: { id: "gps.third-ring", label: "Using a third ring" },
  questionId: null,
  interpretation: `reading ${id}`,
  status: "unknown",
  unresolvedStep: "Using a third ring",
  evidence: [],
  said: null,
  author: "tutor",
  turnId: `t-${id}`,
  messageId: null,
  supersedes: null,
  sequence: 1,
  createdAt: "a",
  ...extra,
});

const view = (current: Observation, history: Observation[] = [], extra: Partial<ObservationView> = {}): ObservationView => ({
  current,
  history,
  local: true,
  lessonTitle: "GPS",
  evidence: [],
  exchanges: [],
  exercises: [],
  ...extra,
});

describe("Why does the tutor think this?", () => {
  const original = obs("o1");
  const correction = obs("c1", { kind: "correction", said: "I just misread the radius", interpretation: "Understands it.", supersedes: "o1", turnId: "t-c1", author: "tutor" });
  const data: LessonObservations = {
    lessonId: "l",
    topics: ["gps"],
    observations: [
      view(correction, [original], { exercises: [{ questionId: "q-fresh", turnId: "t-fresh", prompt: "Fresh" }] }),
      view(obs("o2", { skill: { id: "gps.two-rings", label: "Two rings" }, turnId: "t-o1" })),
      view(obs("x1", { lessonId: "other", turnId: "t-other" }), [], {
        local: false,
        exercises: [{ questionId: "q-cross-fresh", turnId: "t-cross-fresh", prompt: "Fresh from earlier" }],
      }),
    ],
  };

  it("links each tutor reply to the observations it recorded, corrected or offered a fresh example for — this lesson only", () => {
    const map = whyByTurn(data);
    expect(map.get("t-o1")).toEqual(["c1", "o2"]);
    expect(map.get("t-c1")).toEqual(["c1"]);
    expect(map.get("t-fresh")).toEqual(["c1"]);
    expect(map.get("t-cross-fresh")).toEqual(["x1"]);
    expect(map.has("t-other")).toBe(false);
    expect(whyByTurn(null).size).toBe(0);
  });

  it("labels a Settings-edited reading as the learner's while preserving the tutor record", () => {
    expect(revisionLines(view(obs("edited", { interpretation: "I prefer another example." }), [], { settingsEdited: true }))).toEqual([
      { id: "edited", who: "learner", text: "I prefer another example.", replaced: false },
    ]);
  });

  it("focuses on current or replaced IDs", () => {
    expect(focused(data, ["o1"]).map((v) => v.current.id)).toEqual(["c1"]);
    expect(focused(data, null)).toHaveLength(3);
  });

  it("lists the original reading as replaced, then the learner's correction in their words", () => {
    expect(revisionLines(data.observations[0]!)).toEqual([
      { id: "o1", who: "tutor", text: "reading o1", replaced: true },
      { id: "c1", who: "learner", text: "corrected: “I just misread the radius” — now read as: Understands it.", replaced: false },
    ]);
  });
});
