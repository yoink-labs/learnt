import { describe, expect, it } from "vitest";
import type { ServerFrame } from "@learnt/protocol";
import { lessonEvent, serverFrame } from "../src/protocol.ts";
import { REPLY, FakeAdapter } from "./fakes.ts";
import { expectValid, startHost, tempDir, type WsClient } from "./harness.ts";

async function subscribe(ws: WsClient, lessonId: string, after: number): Promise<ServerFrame[]> {
  const frames = await ws.subscribe(lessonId, after);
  for (const frame of frames) expectValid(serverFrame, frame);
  return frames;
}

const sequences = (frames: ServerFrame[]) => frames.flatMap((f) => (f.kind === "event" ? [f.event.sequence] : []));

describe("event stream", () => {
  it("events are contiguous and match the protocol", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    await host.send(lesson, "q1");
    await host.waitSettled(lesson);
    await host.send(lesson, "q2");
    await host.waitSettled(lesson);
    const events = host.host.store.eventsAfter(lesson, 0);
    expect(events.map((e) => e.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(events.map((e) => e.type)).toEqual([
      "lesson.created",
      "message.committed",
      "turn.started",
      "turn.completed",
      "message.committed",
      "turn.started",
      "turn.completed",
    ]);
    for (const e of events) expectValid(lessonEvent, e);
    expect((await host.snapshot(lesson)).latestSequence).toBe(7);
  });

  it("replays from a sequence in order", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    await host.send(lesson, "q1");
    await host.waitSettled(lesson);

    let ws = await host.connect();
    let frames = await subscribe(ws, lesson, 0);
    expect(sequences(frames)).toEqual([1, 2, 3, 4]);
    expect(frames.at(-1)).toEqual({ kind: "subscribed", lessonId: lesson, latestSequence: 4 });
    await ws.close();

    ws = await host.connect();
    expect(sequences(await subscribe(ws, lesson, 2))).toEqual([3, 4]);
    await ws.close();

    ws = await host.connect();
    expect(await subscribe(ws, lesson, 4)).toEqual([{ kind: "subscribed", lessonId: lesson, latestSequence: 4 }]);
    expect((await subscribe(ws, lesson, 99)).at(-1)?.kind).toBe("reset");
    await ws.close();
  });

  it("streams deltas live, then the committed message", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const ws = await host.connect();
    await subscribe(ws, lesson, 1);
    const receipt = (await host.send(lesson, "Why?")).json();
    const seen: ServerFrame[] = [];
    for (;;) {
      const frame = await ws.next();
      expectValid(serverFrame, frame);
      seen.push(frame);
      if (frame.kind === "event" && frame.event.type === "turn.completed") break;
    }
    const events = seen.flatMap((f) => (f.kind === "event" ? [f.event] : []));
    const deltas = seen.flatMap((f) => (f.kind === "delta" ? [f] : []));
    expect(events.map((e) => e.sequence)).toEqual([2, 3, 4]);
    expect(events.map((e) => e.type)).toEqual(["message.committed", "turn.started", "turn.completed"]);
    expect(events.every((e) => e.commandId === receipt.commandId)).toBe(true);
    // Deltas arrive between turn.started and turn.completed, grow monotonically, and the commit replaces them.
    const kinds = seen.map((f) => (f.kind === "event" ? f.event.type : f.kind));
    expect(kinds.indexOf("turn.started")).toBeLessThan(kinds.indexOf("delta"));
    expect(kinds.indexOf("delta")).toBeLessThan(kinds.indexOf("turn.completed"));
    expect(deltas.map((d) => d.index)).toEqual(deltas.map((_, i) => i));
    deltas.slice(1).forEach((d, i) => expect(d.text.startsWith(deltas[i]!.text)).toBe(true));
    const completed = events.at(-1)!;
    expect(deltas.at(-1)!.text).toBe(REPLY);
    expect(completed.type === "turn.completed" && completed.result.message.text).toBe(REPLY);
    expect(deltas.every((d) => d.turnId === receipt.result.turnId)).toBe(true);
    await ws.close();
  });

  it("a mid-stream subscriber gets the current preview", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const turnId = (await host.send(lesson, "Why?")).json().result.turnId;
    host.host.turns.sinkFor(turnId).delta(0, "Partial ");
    const ws = await host.connect();
    const frames = await subscribe(ws, lesson, 0);
    expect(sequences(frames)).toEqual([1, 2, 3]);
    expect(await ws.next()).toEqual({ kind: "delta", lessonId: lesson, turnId, index: 0, text: "Partial " });
    await ws.close();
  });

  it("an out-of-order delta never publishes a negative index", async () => {
    const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await host.createLesson();
    const turnId = (await host.send(lesson, "Why?")).json().result.turnId;
    const ws = await host.connect();
    await subscribe(ws, lesson, 3);
    const sink = host.host.turns.sinkFor(turnId);
    // Chunk 1 arrives before chunk 0: must not emit index=-1.
    sink.delta(1, "world");
    sink.delta(0, "hello ");
    expect(await ws.next()).toEqual({ kind: "delta", lessonId: lesson, turnId, index: 1, text: "hello world" });
    await ws.close();
  });

  it("a WebSocket disconnect cleans up its bus subscription", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson();
    const ws = await host.connect();
    await subscribe(ws, lesson, 0);
    expect(host.host.bus.subscriberCount(lesson)).toBe(1);
    await ws.close();
    for (let i = 0; i < 100 && host.host.bus.subscriberCount(lesson); i++) await new Promise((r) => setTimeout(r, 5));
    expect(host.host.bus.subscriberCount(lesson)).toBe(0);
  });
});
