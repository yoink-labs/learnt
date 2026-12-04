import { describe, expect, it } from "vitest";
import fixture from "../fixtures/protocol.json" with { type: "json" };
import {
  SCHEMA_VERSION,
  type BridgeOutbound,
  type BridgeRequest,
  type ClientFrame,
  type CommandReceipt,
  type CreateLessonRequest,
  type LessonCommand,
  type LessonEvent,
  type LessonSnapshot,
  type ServerFrame,
} from "../src/index.ts";

// Compile-time: the fixture must be assignable to the protocol types.
// (JSON imports widen string literals, so we cast through the exact shape checks below.)
const commands = fixture.commands as LessonCommand[];
const events = fixture.events as LessonEvent[];
const extraEvents = fixture.extraEvents as LessonEvent[];
const snapshot = fixture.snapshot as LessonSnapshot;
const receipts = fixture.receipts as CommandReceipt[];
const create = fixture.createLesson as CreateLessonRequest;
const clientFrames = fixture.clientFrames as ClientFrame[];
const serverFrames = fixture.serverFrames as ServerFrame[];
const bridgeRequests = fixture.bridge.requests as BridgeRequest[];
const bridgeOutbound = fixture.bridge.outbound as BridgeOutbound[];

const EVENT_TYPES = new Set([
  "lesson.created",
  "message.committed",
  "turn.started",
  "turn.completed",
  "turn.interrupted",
  "turn.failed",
]);

describe("shared protocol fixture", () => {
  it("has well-formed commands", () => {
    for (const c of commands) {
      expect(typeof c.commandId).toBe("string");
      expect(["message.send", "turn.cancel"]).toContain(c.kind);
    }
    expect(create.title.length).toBeGreaterThan(0);
    expect(receipts[0]?.sequence).toBeGreaterThan(0);
  });

  it("has event envelopes with schema version, sequence, type, lesson, command ID and result", () => {
    for (const e of [...events, ...extraEvents]) {
      expect(e.schemaVersion).toBe(SCHEMA_VERSION);
      expect(Number.isInteger(e.sequence)).toBe(true);
      expect(EVENT_TYPES.has(e.type)).toBe(true);
      expect(Object.keys(e).sort()).toEqual(
        ["commandId", "lessonId", "result", "schemaVersion", "sequence", "type"].sort(),
      );
    }
    events.forEach((e, i) => expect(e.sequence).toBe(i + 1));
  });

  it("snapshot latestSequence matches the last event", () => {
    expect(snapshot.latestSequence).toBe(events.at(-1)?.sequence);
    expect(snapshot.lesson.latestSequence).toBe(snapshot.latestSequence);
  });

  it("frames and bridge messages use known discriminants", () => {
    expect(clientFrames.map((f) => f.kind)).toEqual(["subscribe", "unsubscribe"]);
    expect(serverFrames.map((f) => f.kind)).toEqual(["event", "delta", "subscribed", "reset", "error"]);
    expect(bridgeRequests.map((r) => r.method)).toEqual([
      "catalog",
      "readiness",
      "thread.open",
      "thread.send",
      "thread.cancel",
    ]);
    expect(bridgeOutbound.map((m) => m.type)).toContain("turn.delta");
  });
});
