import { describe, expect, it } from "vitest";
import { FakeAdapter } from "./fakes.ts";
import { cid, startHost, tempDir } from "./harness.ts";

describe("restart", () => {
  it("a lesson survives a host restart", async () => {
    const dir = tempDir();
    const commandId = cid();
    const first = await startHost(dir);
    const lesson = await first.createLesson("Survives restart");
    const receipt = (await first.send(lesson, "Remember me", commandId)).json();
    const before = await first.waitSettled(lesson);
    await first.stop();

    const host = await startHost(dir, { cookie: first.cookie });
    const lessons = (await host.get("/api/v1/lessons")).json().lessons;
    expect(lessons.map((l: { id: string }) => l.id)).toEqual([lesson]);
    expect(await host.snapshot(lesson)).toEqual(before);
    // Retrying the pre-restart command still returns its original receipt, once.
    expect((await host.send(lesson, "Remember me", commandId)).json()).toEqual(receipt);
    expect((await host.snapshot(lesson)).messages).toHaveLength(2);
    // A follow-up reopens a thread with the saved history.
    await host.send(lesson, "And next?");
    const snap = await host.waitSettled(lesson);
    expect(snap.messages.map((m) => m.author)).toEqual(["learner", "tutor", "learner", "tutor"]);
    const opens = host.fake.calls.filter(([m]) => m === "thread.open").map(([, p]) => p);
    expect(opens[0]!.history).toEqual([
      { author: "learner", text: "Remember me" },
      { author: "tutor", text: before.messages[1]!.text },
    ]);
  });

  it("an incomplete turn is interrupted on restart", async () => {
    const dir = tempDir();
    const first = await startHost(dir, { tutor: new FakeAdapter({ auto: false }) });
    const lesson = await first.createLesson();
    const turnId = (await first.send(lesson, "Cut off mid-reply")).json().result.turnId;
    await first.stop();

    const host = await startHost(dir, { cookie: first.cookie });
    const snap = await host.snapshot(lesson);
    expect(snap.turns[0]!.id).toBe(turnId);
    expect(snap.turns[0]!.status).toBe("interrupted");
    expect(snap.messages.map((m) => m.text)).toEqual(["Cut off mid-reply"]);
    const last = host.host.store.eventsAfter(lesson, 0).at(-1)!;
    expect(last.type).toBe("turn.interrupted");
    expect(last.type === "turn.interrupted" && last.result.reason).toBe("host_restart");
    expect(last.sequence).toBe(4);
    expect(snap.latestSequence).toBe(4);
  });
});
