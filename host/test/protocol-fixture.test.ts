/** The shared fixture (shared/fixtures/protocol.json) must pass the host's runtime validators too. */
import { describe, expect, it } from "vitest";
import fixture from "@learnt/protocol/fixtures/protocol.json" with { type: "json" };
import {
  canvasHistory,
  cardRevisit,
  clientFrame,
  commandReceipt,
  createLessonRequest,
  lessonCommand,
  lessonEvent,
  lessonSnapshot,
  questionBank,
  saveViewStateRequest,
  serverFrame,
  staleRevisionError,
  viewState,
  tutorRouting,
} from "../src/protocol.ts";
import { expectValid } from "./harness.ts";

describe("shared protocol fixture against host validators", () => {
  it("commands and receipts", () => {
    for (const command of fixture.commands) expectValid(lessonCommand, command);
    expectValid(createLessonRequest, fixture.createLesson);
    for (const receipt of fixture.receipts) expectValid(commandReceipt, receipt);
    // Strict: an unknown field is rejected, as the old pydantic models did.
    expect(lessonCommand({ ...fixture.commands[0], extra: true }, "c")).toMatch(/unexpected field/);
  });

  it("events and snapshot", () => {
    for (const event of [...fixture.events, ...fixture.extraEvents]) expectValid(lessonEvent, event);
    expectValid(lessonSnapshot, fixture.snapshot);
    expect(fixture.snapshot.latestSequence).toBe(fixture.events.at(-1)?.sequence);
  });

  it("model routing and handoff", () => {
    expectValid(tutorRouting, fixture.routing.config);
    expectValid(lessonEvent, fixture.routing.handoff);
  });

  it("frames", () => {
    for (const frame of fixture.clientFrames) expectValid(clientFrame, frame);
    for (const frame of fixture.serverFrames) expectValid(serverFrame, frame);
    expect(clientFrame({ kind: "subscribe", lessonId: "l", afterSequence: -1 }, "f")).toMatch(/≥ 0/);
  });

  it("canvas commands, receipts, events, conflicts and view state", () => {
    for (const command of fixture.canvas.commands) expectValid(lessonCommand, command);
    for (const receipt of fixture.canvas.receipts) expectValid(commandReceipt, receipt);
    for (const event of fixture.canvas.events) expectValid(lessonEvent, event);
    expectValid(staleRevisionError, fixture.canvas.staleRevision);
    expectValid(saveViewStateRequest, fixture.canvas.saveViewState);
    expectValid(viewState, fixture.canvas.viewState);
    // The author is never part of a command.
    expect(lessonCommand({ ...fixture.canvas.commands[1], author: "tutor" }, "c")).toMatch(/unexpected field/);
  });

  it("annotations: labels, arrows, pen strokes, undo/redo and history", () => {
    for (const command of fixture.canvas.annotations.commands) expectValid(lessonCommand, command);
    expectValid(canvasHistory, fixture.canvas.annotations.history);
    expect(lessonCommand({ commandId: "c", kind: "object.create", object: { kind: "pen", x: 0, y: 0, width: 1, height: 1, points: [{ x: 0, y: 0 }] } }, "c")).toMatch(/at least 2 points/);
    expect(lessonCommand({ commandId: "c", kind: "canvas.undo", gestureId: "g" }, "c")).toMatch(/unexpected field/);
  });

  it("question bank (S13): save and Practice commands, receipts, card.saved, a practice question, the bank and Revisit", () => {
    for (const command of fixture.bank.commands) expectValid(lessonCommand, command);
    for (const receipt of fixture.bank.receipts) expectValid(commandReceipt, receipt);
    for (const event of fixture.bank.events) expectValid(lessonEvent, event);
    expectValid(questionBank, fixture.bank.bank);
    expectValid(cardRevisit, fixture.bank.revisit);
    // Practice only names a card; the learner can't author the practice question.
    expect(lessonCommand({ ...fixture.bank.commands[1], questionId: "q" }, "c")).toMatch(/unexpected field/);
    expect(lessonCommand({ commandId: "c", kind: "card.save", questionId: "q", reason: " " }, "c")).toMatch(/why/);
  });
});
