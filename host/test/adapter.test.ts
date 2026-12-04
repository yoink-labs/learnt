/** The real adapters (bridge/src/adapters), loaded in-process by name exactly as the launcher does. */
import { describe, expect, it } from "vitest";
import type { ServerFrame } from "@learnt/protocol";
import { join } from "node:path";
import { lessonEvent, serverFrame } from "../src/protocol.ts";
import { cid, expectValid, startHost, tempDir } from "./harness.ts";

const FAST = { LEARNT_DEMO_DELAY_MS: "0" };

describe("real adapters in-process", () => {
  it("full stack with the demo adapter", async () => {
    Object.assign(process.env, FAST);
    const host = await startHost(tempDir(), { tutor: null, adapter: "demo" });
    const lesson = await host.createLesson("Sky");
    await host.post(`/api/v1/lessons/${lesson}/commands`, {
      commandId: cid(),
      kind: "message.send",
      text: "Why is the sky blue?",
    });
    const snap = await host.waitSettled(lesson);
    expect(snap.turns[0]!.status).toBe("completed");
    expect(snap.turns[0]!.model).toBe("demo-tutor");
    expect(snap.messages[1]!.text).toContain("Demo tutor");
    const tutor = (await host.get("/api/v1/tutor")).json();
    expect(tutor.readiness.ready).toBe(true);
    expect(tutor.models[0]).toMatchObject({ id: "demo-tutor", demo: true });
  });

  it("streams demo deltas over the socket and stops a turn mid-reply", async () => {
    process.env.LEARNT_DEMO_DELAY_MS = "15";
    const host = await startHost(tempDir(), { tutor: null, adapter: "demo" });
    Object.assign(process.env, FAST);
    const lesson = await host.createLesson("Stop me");
    const ws = await host.connect();
    await ws.subscribe(lesson, 1);
    const turnId = (await host.send(lesson, "Explain entropy slowly")).json().result.turnId;
    let frame: ServerFrame;
    do {
      frame = await ws.next();
      expectValid(serverFrame, frame);
    } while (frame.kind !== "delta");
    const cancel = await host.post(`/api/v1/lessons/${lesson}/commands`, {
      commandId: cid(),
      kind: "turn.cancel",
      turnId,
    });
    expect(cancel.json().result).toEqual({ turnId, status: "interrupted" });
    await new Promise((r) => setTimeout(r, 100));
    const snap = await host.snapshot(lesson);
    expect(snap.turns[0]!.status).toBe("interrupted");
    expect(snap.messages.map((m) => m.author)).toEqual(["learner"]);
    await ws.close();
  });

  it("the real daex adapter runs in-process; with no runtime the tutor is unavailable and turns fail with a recovery hint", async () => {
    const dir = tempDir();
    const saved = process.env.LEARNT_DAEX_RUNTIME;
    process.env.LEARNT_DAEX_RUNTIME = join(dir, "no-such-daex");
    try {
      const host = await startHost(join(dir, "library"), { tutor: null, adapter: "daex" });
      expect(host.host.adapter.name).toBe("daex");
      const tutor = (await host.get("/api/v1/tutor")).json();
      expect(tutor).toMatchObject({ adapter: "daex", readiness: { ready: false, adapter: "daex", provider: null } });
      expect(tutor.readiness.detail).toContain("no-such-daex");
      const lesson = await host.createLesson();
      expect((await host.send(lesson, "hello")).status).toBe(200);
      const snap = await host.waitSettled(lesson);
      expect(snap.turns[0]!.status).toBe("failed");
      const last = host.host.store.eventsAfter(lesson, 0).at(-1)!;
      expectValid(lessonEvent, last);
      expect(last.type === "turn.failed" && last.result.error).toMatchObject({
        code: "runtime_unavailable",
        recoverable: false,
        recovery: "install",
      });
      await host.stop(); // disposes the SDK client without hanging
    } finally {
      if (saved === undefined) delete process.env.LEARNT_DAEX_RUNTIME;
      else process.env.LEARNT_DAEX_RUNTIME = saved;
    }
  });

  it("an adapter that can't load leaves the host up and the tutor unavailable", async () => {
    const host = await startHost(tempDir(), { tutor: null, adapter: "nope" });
    const tutor = (await host.get("/api/v1/tutor")).json();
    expect(tutor).toMatchObject({ adapter: "nope", readiness: { ready: false }, models: [] });
    expect(tutor.readiness.detail).toMatch(/Unknown adapter/);
    const lesson = await host.createLesson();
    await host.send(lesson, "hello");
    const last = (await host.waitSettled(lesson)) && host.host.store.eventsAfter(lesson, 0).at(-1)!;
    expect(last.type === "turn.failed" && last.result.error).toMatchObject({ code: "tutor_unavailable", recoverable: true });
  });
});
