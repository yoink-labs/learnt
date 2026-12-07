import { describe, expect, it } from "vitest";
import type { BridgeErrorBody, TutorRouting } from "@learnt/protocol";
import { AdapterError } from "@learnt/bridge";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";
import { lessonEvent, lessonSnapshot } from "../src/protocol.ts";
import { RoutingFake, question } from "./routing-fake.ts";

const config: TutorRouting = {
  tutors: [{ modelId: "haiku", effort: "low" }, { modelId: "blocked", effort: null }, { modelId: "sonnet", effort: "medium" }],
  consultant: { modelId: "opus", effort: "high" },
  auto: true,
  fallbackOnProviderFailure: false,
};
const limit: BridgeErrorBody = { code: "rate_limited", message: "Usage limit reached", recoverable: true, resetAt: "2099-01-01T00:00:00Z" };
const failure: BridgeErrorBody = { code: "provider_busy", message: "Provider busy", recoverable: true };
const edit = { name: "create_object", actionId: "1", args: { object: { kind: "text", x: 50, y: 60, width: 200, height: 70, text: "Common denominator: 6" } } };

function save(host: Running, routing = config, origin = host.origin) {
  return host.request("PUT", "/api/v1/tutor/routing", { headers: { origin }, body: routing });
}

function command(host: Running, lesson: string, body: Record<string, unknown>) {
  return host.post(`/api/v1/lessons/${lesson}/commands`, { commandId: cid(), ...body });
}

describe("configured tutor routing", () => {
  it("sends the cached crop to a successor and retains it on a rejected send", async () => {
    let reject = true;
    let handoff = false;
    const tutor = new RoutingFake((model, _prompt, sink) => {
      if (reject) sink.error(failure);
      else if (handoff && model === "haiku") sink.error(limit);
      else sink.completed("I can see the two overlapping shapes.", model);
    });
    const host = await startHost(tempDir(), { adapter: "daex", tutor });
    await save(host);
    const lesson = await host.createLesson();
    const other = await host.createLesson("Independent lesson");
    const shape = { kind: "ellipse", x: 60, y: 80, width: 100, height: 100, text: "Receiver" };
    const create = await command(host, lesson, { kind: "object.create", object: shape });
    const otherShape = await command(host, other, { kind: "object.create", object: shape });
    const objectId = create.json().result.object.id;
    const ask = async (lessonId: string, id = objectId) => {
      const sent = await command(host, lessonId, { kind: "message.send", text: "What does this overlap mean?",
        selection: { kind: "object", objectId: id, revision: 1 } });
      expect(sent.status, sent.text).toBe(200);
      await host.waitSettled(lessonId);
      return sent.json().result.turnId;
    };
    const rejected = await ask(lesson);
    const initial = tutor.sends.at(-1)!.prompt.context!;
    expect(initial.visualRegionPng).toBeInstanceOf(Uint8Array);
    reject = false;
    expect((await command(host, lesson, { kind: "turn.retry", turnId: rejected })).status).toBe(200);
    await host.waitSettled(lesson);
    expect(tutor.sends.at(-1)?.prompt.context?.visualRegionPng).toBe(initial.visualRegionPng);
    handoff = true;
    await ask(lesson);
    const [primary, successor] = tutor.sends.slice(-2);
    expect(primary?.model).toBe("haiku");
    expect(primary?.prompt.context?.visualRegionPng).toBeUndefined();
    expect(successor?.model).toBe("sonnet");
    expect(successor?.prompt.context?.visualRegionPng).toBe(initial.visualRegionPng);

    expect((await command(host, other, { kind: "message.send", text: "Describe this shape",
      selection: { kind: "object", objectId, revision: 1 } })).status).toBe(404);
    await ask(other, otherShape.json().result.object.id);
    const independent = tutor.sends.at(-1)?.prompt.context;
    expect(independent?.visualRegion?.id).not.toBe(initial.visualRegion?.id);
    expect(independent?.visualRegion?.objects).not.toContainEqual({ objectId, revision: 1 });
    expect(independent?.visualRegionPng).toBeDefined();
  });

  it("validates catalog eligibility, effort, order, authentication and origin", async () => {
    const host = await startHost(tempDir(), { adapter: "daex", tutor: new RoutingFake(() => {}), signedIn: false });
    expect((await save(host)).status).toBe(401);
    await host.signIn();
    expect((await save(host, config, "https://another-origin.test")).status).toBe(403);
    for (const tutors of [
      [{ modelId: "reader", effort: null }],
      [{ modelId: "missing", effort: null }],
      [{ modelId: "haiku", effort: "high" }],
      [config.tutors[0]!, config.tutors[0]!],
    ]) expect((await save(host, { ...config, tutors })).status).toBe(400);
    const saved = await save(host);
    expect(saved.status).toBe(200);
    expect(saved.json().routing).toEqual(config);
    expect((await save(host)).json()).toEqual(saved.json());
    expect((await host.get("/api/v1/tutor")).json()).toMatchObject(saved.json());
    expect((await save(host, { ...config, tutors: [], consultant: null })).json()).toEqual({ routing: null, routingVersion: null });
  });

  it("uses effort for an ordinary turn and consults one difficult question without changing tutors or granting tools", async () => {
    const tutor = new RoutingFake((model, prompt, sink) => {
      if (model === "opus") {
        expect([sink.tool, sink.canvas, sink.question]).toEqual([undefined, undefined, undefined]);
        sink.delta(0, "Private advice");
        sink.completed("Use sixths to explain the next step.", model);
        return;
      }
      if (prompt.text === "Teach me fractions") expect(sink.question?.(question)).toMatchObject({ ok: true });
      sink.completed(prompt.advice ? "Convert both fractions to sixths first." : "Let's work with fractions.", model);
    });
    const host = await startHost(tempDir(), { adapter: "daex", tutor });
    await save(host);
    const lesson = await host.createLesson("Fractions");
    await host.send(lesson, "Teach me fractions");
    const ordinary = await host.waitSettled(lesson);
    expect(ordinary.turns[0]).toMatchObject({ model: "haiku", route: { active: { id: "haiku" }, switches: [] } });
    expect(tutor.sends.map(({ model, prompt }) => [model, prompt.effort])).toEqual([["haiku", "low"]]);
    expect((await command(host, lesson, { kind: "question.submit", questionId: question.questionId, questionVersion: 1, answer: "2/5" })).status).toBe(200);
    await host.send(lesson, "Why can't I just add the denominators?");
    const snap = await host.waitSettled(lesson);
    expect(snap.turns.at(-1)).toMatchObject({ model: "haiku", route: { active: { id: "haiku" }, consultant: { id: "opus" }, switches: [] } });
    expect(snap.messages.filter((message) => message.author === "tutor").map((message) => message.text))
      .toEqual(["Let's work with fractions.", "Convert both fractions to sixths first."]);
    expect(tutor.sends[1]).toMatchObject({ model: "opus", prompt: { effort: "high", context: { exercise: { question: { id: question.questionId }, recentAttempts: [{ answer: "2/5" }] } } } });
    expect(tutor.sends[2]?.prompt.advice).toContain("Use sixths");
    expect(tutor.opens[1]).toMatchObject({ role: "consultant", history: [] });
    await host.send(lesson, "How do I rewrite one half?");
    await host.waitSettled(lesson);
    expect(tutor.sends.map(({ model }) => model)).toEqual(["haiku", "opus", "haiku", "haiku"]);
  });

  it("rehydrates a pending question and selected revision, skips a failed capability check and deduplicates edits", async () => {
    const dir = tempDir();
    let committed: unknown;
    const tutor = new RoutingFake((model, prompt, sink) => {
      if (prompt.text === "Teach me fractions") {
        sink.question?.(question);
        sink.completed("Try adding one half and one third.", model);
      } else if (model === "haiku") {
        committed = sink.tool?.(edit);
        sink.delta(0, "Discard this partial reply");
        sink.error(limit);
        sink.error(limit);
        expect(sink.tool?.({ ...edit, actionId: "late" })).toMatchObject({ code: "turn_ended" });
        sink.completed("Discard this late completion", model);
      } else {
        expect(sink.tool?.({ name: "read_current_objects", actionId: "1", args: {} })?.ok).toBe(true);
        expect(sink.tool?.({ ...edit, actionId: "successor-1" })).toEqual(committed);
        sink.delta(0, "Rewrite");
        sink.completed("Rewrite each fraction in sixths. The same question is still open.", model);
      }
    });
    const host = await startHost(dir, { adapter: "daex", tutor });
    const saved = (await save(host)).json();
    const lesson = await host.createLesson("Fractions");
    await host.send(lesson, "Teach me fractions");
    await host.waitSettled(lesson);
    const obj = await command(host, lesson, { kind: "object.create", object: { kind: "text", x: 50, y: 160, width: 200, height: 70, text: "1/2 + 1/3" } });
    const { id, revision } = obj.json().result.object;
    const draftPath = `/api/v1/lessons/${lesson}/questions/${question.questionId}/draft`;
    expect((await host.request("PUT", draftPath, { headers: { origin: host.origin }, body: { text: "3/6 + …" } })).status).toBe(200);
    const changed = await command(host, lesson, { kind: "object.update", objectId: id, expectedRevision: revision, patch: { text: "1/2 + 1/3 = ?" } });
    expect(changed.status).toBe(200);
    const ws = await host.connect();
    await ws.subscribe(lesson, (await host.snapshot(lesson)).latestSequence);
    const sent = await command(host, lesson, { kind: "message.send", text: "Help me with this", selection: { kind: "object", objectId: id, revision: 2 } });
    expect(sent.status).toBe(200);
    const turnId = sent.json().result.turnId;
    const frames = [];
    for (;;) {
      const frame = await ws.next();
      frames.push(frame);
      if (frame.kind === "event" && frame.event.type === "turn.completed") break;
    }
    await ws.close();
    const deltas = frames.filter((frame) => frame.kind === "delta");
    expect(deltas.map(({ index, text }) => [index, text])).toEqual([[0, "Discard this partial reply"], [1, "Rewrite"]]);
    const events = frames.flatMap((frame) => frame.kind === "event" ? [frame.event] : []);
    events.forEach((event) => expectValid(lessonEvent, event));
    expect(events.filter((event) => event.type === "object.created")).toHaveLength(1);
    expect(events.filter((event) => event.type === "turn.routed" && event.result.resetPreview)).toHaveLength(1);
    const snap = await host.waitSettled(lesson);
    expectValid(lessonSnapshot, snap);
    expect((await host.get(`/api/v1/lessons/${lesson}/questions`)).json().questions[0]).toMatchObject({
      question: { id: question.questionId, version: 1 }, draft: { text: "3/6 + …" },
    });
    expect(snap.objects.filter((object) => object.text === edit.args.object.text)).toHaveLength(1);
    expect(snap.turns.at(-1)).toMatchObject({
      id: turnId, model: "sonnet",
      route: { configVersion: saved.routingVersion, active: { id: "sonnet" }, switches: [{ from: { id: "haiku" }, to: { id: "sonnet" }, reason: "usage_limit" }] },
    });
    expect(tutor.opens.map(({ model }) => model)).toEqual(["haiku", "blocked", "sonnet"]);
    expect(tutor.opens.at(-1)?.history.map((message) => message.text)).toEqual(["Teach me fractions", "Try adding one half and one third."]);
    expect(tutor.sends.at(-1)?.prompt).toMatchObject({
      effort: "medium",
      context: { exercise: { question: { id: question.questionId, version: 1 } }, selectedObject: { id, revision: 2, text: "1/2 + 1/3 = ?" } },
      checkpoint: [{ tool: "create_object", result: { text: edit.args.object.text } }],
    });
    expect(tutor.sends.at(-1)?.prompt.context?.changes.some((object) => object.text === edit.args.object.text)).toBe(true);
    const successorContext = tutor.opens.at(-1)?.contextId;
    await host.stop();

    const restartedTutor = new RoutingFake((model, _prompt, sink) => sink.completed("Continuing in sixths.", model));
    const restarted = await startHost(dir, { adapter: "daex", tutor: restartedTutor });
    await restarted.send(lesson, "What comes next?");
    expect((await restarted.waitSettled(lesson)).turns.at(-1)?.model).toBe("sonnet");
    expect(restartedTutor.opens[0]?.contextId).toBe(successorContext);
    const anotherLesson = await restarted.createLesson("Another lesson");
    await restarted.send(anotherLesson, "Help me");
    expect((await restarted.waitSettled(anotherLesson)).turns[0]).toMatchObject({
      model: "sonnet", route: { switches: [{ reason: "usage_limit" }] },
    });
    expect(restartedTutor.opens.map(({ model }) => model)).toEqual(["sonnet", "blocked", "sonnet"]);
  });

  it("only hands off provider failures when enabled and keeps a retryable submission when limits exhaust the order", async () => {
    let failWith = failure;
    const tutor = new RoutingFake((model, _prompt, sink) => {
      if (model === "haiku" || failWith === limit) sink.error(failWith);
      else sink.completed("Successor reply", model);
    });
    const host = await startHost(tempDir(), { adapter: "daex", tutor });
    await save(host);
    const lesson = await host.createLesson();
    await host.send(lesson, "Try this");
    const failed = await host.waitSettled(lesson);
    expect(failed.turns[0]).toMatchObject({ status: "failed", error: { code: "provider_busy" }, route: { switches: [] } });
    expect(tutor.sends).toHaveLength(1);
    await save(host, { ...config, fallbackOnProviderFailure: true });
    await command(host, lesson, { kind: "turn.retry", turnId: failed.turns[0]!.id });
    expect((await host.waitSettled(lesson)).turns.at(-1)).toMatchObject({
      status: "completed", route: { switches: [{ reason: "provider_failure" }] },
    });

    failWith = limit;
    await host.send(lesson, "Keep this question");
    const exhausted = await host.waitSettled(lesson);
    expect(exhausted.turns.at(-1)).toMatchObject({ status: "failed", error: { recovery: "choose_model" } });
    expect(exhausted.messages.at(-1)?.text).toBe("Keep this question");
    expect(exhausted.messages.filter((message) => message.text === "Keep this question")).toHaveLength(1);
  });

  it("recovers from a limit thrown opening the primary and allows Stop to discard a consultation", async () => {
    class OpenFailure extends RoutingFake {
      override async openThread(params: Parameters<RoutingFake["openThread"]>[0]) {
        if (params.model === "haiku") throw new AdapterError("rate_limited", "Usage limit", true, "retry", limit.resetAt);
        return super.openThread(params);
      }
    }
    const tutor = new OpenFailure((model, prompt, sink) => {
      if (model === "opus") return;
      if (prompt.text === "Set a question") sink.question?.(question);
      sink.completed("Try a common denominator.", model);
    });
    const host = await startHost(tempDir(), { adapter: "daex", tutor });
    await save(host);
    const lesson = await host.createLesson();
    await host.send(lesson, "Set a question");
    expect((await host.waitSettled(lesson)).turns[0]).toMatchObject({ model: "sonnet", route: { switches: [{ reason: "usage_limit" }] } });
    await command(host, lesson, { kind: "question.submit", questionId: question.questionId, questionVersion: 1, answer: "2/5" });
    const sent = await host.send(lesson, "Help");
    const turnId = sent.json().result.turnId;
    expect(tutor.sends.at(-1)?.model).toBe("opus");
    await command(host, lesson, { kind: "turn.cancel", turnId });
    expect(tutor.cancels).toEqual([tutor.sends.at(-1)?.prompt.turnId]);
    tutor.sends.at(-1)?.sink.completed("Late advice", "opus");
    expect((await host.waitSettled(lesson)).turns.at(-1)?.status).toBe("interrupted");
    expect(tutor.sends.map(({ model }) => model)).toEqual(["sonnet", "opus"]);
  });

  it("re-consults on retry when an earlier consulted turn failed before completing", async () => {
    let failFirst = true;
    const tutor = new RoutingFake((model, prompt, sink) => {
      if (model === "opus") {
        sink.completed("Check common denominators.", model);
        return;
      }
      if (prompt.text === "Teach me fractions") {
        sink.question?.(question);
        sink.completed("Try adding one half and one third.", model);
        return;
      }
      if (failFirst) {
        failFirst = false;
        sink.error(failure);
        return;
      }
      sink.completed(prompt.advice ? "Use common denominators." : "No advice.", model);
    });
    const host = await startHost(tempDir(), { adapter: "daex", tutor });
    await save(host);
    const lesson = await host.createLesson("Fractions");
    await host.send(lesson, "Teach me fractions");
    await host.waitSettled(lesson);
    await command(host, lesson, { kind: "question.submit", questionId: question.questionId, questionVersion: 1, answer: "2/5" });
    await host.send(lesson, "Why is 2/5 wrong?");
    const failed = await host.waitSettled(lesson);
    expect(failed.turns.at(-1)).toMatchObject({ status: "failed", route: { consultant: { id: "opus" } } });
    await command(host, lesson, { kind: "turn.retry", turnId: failed.turns.at(-1)!.id });
    const retried = await host.waitSettled(lesson);
    expect(retried.turns.at(-1)).toMatchObject({ status: "completed", route: { consultant: { id: "opus" } } });
    expect(retried.messages.at(-1)?.text).toBe("Use common denominators.");
  });
});
