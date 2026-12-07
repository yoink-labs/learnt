import { DemoAdapter } from "@learnt/bridge";
import { studyDate } from "@learnt/protocol";
import { expect, it, vi } from "vitest";
import { lessonEvent, serverFrame } from "../src/protocol.ts";
import { nextStudyDay } from "../src/scheduleStudy.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, expectValid, startHost, tempDir } from "./harness.ts";

const lesson = (id: string) => `/api/v1/lessons/${id}`;

it("forks the chosen exchange and its canvas, preserves the working lesson, and reopens the saved exploration after restart", async () => {
  const directory = tempDir();
  const host = await startHost(directory);
  const parent = await host.createLesson("Practice");
  const path = lesson(parent);
  const box = { kind: "rect", x: 80, y: 60, width: 100, height: 80 };
  await host.post(path + "/commands", { kind: "object.create", commandId: cid(), objectId: "box", object: box });
  await host.post(path + "/commands", { kind: "object.create", commandId: cid(), objectId: "label",
    object: { ...box, kind: "text", text: "Original label", anchorId: "box" } });
  await host.send(parent, "Where does this diagram start?");
  const atAnchor = await host.waitSettled(parent);
  const anchor = atAnchor.messages.at(-1)!;
  await host.post(path + "/commands", { kind: "object.update", commandId: cid(), objectId: "box", expectedRevision: 1, patch: { x: 330 } });
  await host.send(parent, "This later exchange stays in the original.");
  const original = await host.waitSettled(parent);
  const draftSaved = await host.request("PUT", path + "/reading", { headers: { origin: host.origin }, body: { clientId: "learner", draft: "Return to this draft", draftAt: 5,
    anchor: { messageId: anchor.id, offset: 15, atEnd: false }, anchorAt: 5 } });
  expect(draftSaved.status, draftSaved.text).toBe(200);
  const view = { viewport: { x: -12, y: 50, zoom: 1.2 }, selectedObjectId: "box", split: 0.42 };
  const command = { kind: "exploration.start", commandId: cid(), messageId: anchor.id, clientId: "learner", view };
  const made = await host.post(path + "/explorations", command);
  expect(made.status, made.text).toBe(200);
  expect((await host.post(path + "/explorations", command)).json()).toEqual(made.json());
  const child = made.json().result.lessonId;
  const childPath = lesson(child);
  const inherited = await host.snapshot(child);
  const childBox = inherited.objects.find((object) => object.kind === "rect")!;
  expect(childBox).toMatchObject({ x: box.x, revision: 1, author: "learner" });
  expect(childBox.id).not.toBe("box");
  expect(inherited.objects.find((object) => object.kind === "text")?.anchorId).toBe(childBox.id);
  expect((await host.get(childPath + "/history")).json().undo).toBeNull();
  expect((await host.get(childPath + "/views/learner")).json().view).toMatchObject({ ...view, selectedObjectId: childBox.id });
  expect((await host.get(childPath + "/explorations")).json().origin).toMatchObject({ parentId: parent, anchor, canvasSequence: atAnchor.latestSequence });
  expect((await host.get("/api/v1/lessons")).json().lessons.map(({ id }: { id: string }) => id)).toEqual([parent]);

  await host.post(childPath + "/commands", { kind: "object.update", commandId: cid(), objectId: childBox.id,
    expectedRevision: 1, patch: { x: 1000 } });
  await host.send(child, "Continue the tangent.");
  await host.waitSettled(child);
  const opened = host.fake.calls.find(([name, body]) => name === "thread.open" && body.lessonId === child);
  expect(opened?.[1].history).toEqual(atAnchor.messages.map(({ author, text }) => ({ author, text })));
  const tangent = await host.snapshot(child);
  const nestedAnchor = tangent.messages[0]!;
  const nested = (await host.post(childPath + "/explorations", {
    kind: "exploration.start", commandId: cid(), messageId: nestedAnchor.id,
  })).json().result.lessonId;
  expect((await host.get(lesson(nested) + "/explorations")).json()).toMatchObject({
    mainLessonId: parent, origin: { parentId: child },
  });
  await host.send(nested, "Examine this detail.");
  await host.waitSettled(nested);
  const nestedThread = host.fake.calls.find(([name, body]) => name === "thread.open" && body.lessonId === nested);
  expect(nestedThread?.[1].history).toEqual([...atAnchor.messages, nestedAnchor].map(({ author, text }) => ({ author, text })));
  expect((await host.snapshot(nested)).objects.find((object) => object.kind === "rect")).toMatchObject({ x: 1000 });
  const saveNested = { kind: "exploration.save", commandId: cid() };
  const nestedReceipt = await host.post(lesson(nested) + "/explorations", saveNested);
  expect(nestedReceipt.json().result.parentId).toBe(child);
  const saved = await host.post(childPath + "/explorations", { kind: "exploration.save", commandId: cid() });
  expect(saved.json().result.parentId).toBe(parent);
  expect((await host.snapshot(parent)).objects).toEqual(original.objects);
  expect((await host.snapshot(parent)).messages).toEqual(original.messages);
  expect((await host.get(path + "/views/learner")).json().view).toMatchObject(view);
  expect((await host.get(path + "/reading?client=learner")).json()).toMatchObject({
    draft: "Return to this draft", anchor: { messageId: anchor.id, offset: 15, atEnd: false },
  });
  expect((await host.get(childPath + "/reading?client=learner")).json().draft).toBe("");
  const ws = await host.connect();
  const frames = await ws.subscribe(parent, original.latestSequence);
  frames.forEach((frame) => expectValid(serverFrame, frame));
  await ws.close();

  await host.stop();
  const restarted = await startHost(directory);
  expect((await restarted.post(path + "/explorations", command)).json()).toEqual(made.json());
  expect((await restarted.post(lesson(nested) + "/explorations", saveNested)).json()).toEqual(nestedReceipt.json());
  expect((await restarted.get(childPath + "/explorations")).json().branches).toEqual([
    expect.objectContaining({ lessonId: nested, saved: true }),
  ]);
  expect((await restarted.get(path + "/reading?client=learner")).json()).toMatchObject({
    draft: "Return to this draft", anchor: { messageId: anchor.id, offset: 15, atEnd: false },
  });
  expect((await restarted.get(path + "/explorations")).json().branches).toEqual([
    expect.objectContaining({ lessonId: child, saved: true }),
  ]);
  expect((await restarted.snapshot(child)).objects.find(({ id }) => id === childBox.id)?.x).toBe(1000);
  expect((await restarted.snapshot(child)).messages[0]?.text).toBe("Continue the tangent.");
});

it("creates one optional exploration at the learner message across repeated tools and a retried turn", async () => {
  const directory = tempDir();
  const tutor = new FakeAdapter({ auto: false });
  const host = await startHost(directory, { tutor });
  const parent = await host.createLesson();
  const path = lesson(parent);
  const object = { kind: "rect", x: 10, y: 20, width: 100, height: 100 };
  await host.post(path + "/commands", { kind: "object.create", commandId: cid(), objectId: "box", object });
  const { turnId } = (await host.send(parent, "How do pulley ratios work?")).json().result;
  await vi.waitFor(() => expect(tutor.sinks.has(turnId)).toBe(true));
  const anchor = (await host.snapshot(parent)).messages[0]!;
  await host.post(path + "/commands", { kind: "object.update", commandId: cid(), objectId: "box", expectedRevision: 1, patch: { x: 50 } });
  const reading = { clientId: "learner", draft: "Resume my original question", draftAt: 50,
    anchor: { messageId: anchor.id, offset: 15, atEnd: false }, anchorAt: 50, opened: true };
  await host.request("PUT", path + "/reading", { headers: { origin: host.origin }, body: reading });
  const readBefore = (await host.get(path + "/reading?client=learner")).json();
  const tool = tutor.sinks.get(turnId)!.tool!;
  const call = { name: "create_exploration", actionId: "offer", args: { topic: "  Pulley ratios  " } };
  expect(tool({ ...call, actionId: "invalid", args: { topic: "   " } })).toMatchObject({ ok: false, code: "bad_request" });
  const made = tool(call);
  expect(made).toMatchObject({ ok: true, value: { title: "Pulley ratios" } });
  if (!made.ok) throw new Error(made.message);
  const { lessonId: child } = made.value as { lessonId: string };
  expect(tool(call)).toEqual(made);
  expect(tool({ ...call, actionId: "fresh-action" })).toEqual(made);
  expect(tool({ ...call, actionId: "reworded", args: { topic: "Pulley leverage" } })).toEqual(made);
  expect((await host.snapshot(child)).objects).toEqual([expect.objectContaining({ x: 10, revision: 1 })]);
  expect((await host.get(lesson(child) + "/explorations")).json().origin)
    .toMatchObject({ anchor, parentId: parent, offeredByTutor: true, saved: false });
  expect((await host.get(path + "/reading?client=learner")).json()).toEqual(readBefore);
  expect((await host.snapshot(parent)).objects[0]).toMatchObject({ x: 50, revision: 2 });
  expect((await host.snapshot(parent)).turns[0]).toMatchObject({ id: turnId, status: "streaming" });
  await host.post(path + "/commands", { kind: "turn.cancel", commandId: cid(), turnId });
  const retry = (await host.post(path + "/commands", { kind: "turn.retry", commandId: cid(), turnId })).json().result;
  await vi.waitFor(() => expect(tutor.sinks.has(retry.turnId)).toBe(true));
  expect(tutor.sinks.get(retry.turnId)!.tool!({ ...call, actionId: "retry-offer" })).toEqual(made);
  tutor.release(retry.turnId);
  const thread = await host.waitSettled(parent);
  const command = { kind: "exploration.start", messageId: thread.messages.at(-1)!.id, commandId: cid() };
  expect((await host.post(path + "/explorations", command)).json().result).toEqual({ lessonId: child, parentId: parent });
  expect((await host.post(path + "/explorations", { ...command, commandId: cid() })).json().result.lessonId).toBe(child);
  const events = host.host.store.eventsAfter(parent, 0).filter(({ type }) => type === "exploration.changed");
  expect(events).toHaveLength(1);
  expectValid(lessonEvent, events[0]);

  await host.stop();
  const restarted = await startHost(directory);
  expect((await restarted.get(path + "/explorations")).json().branches).toEqual([
    expect.objectContaining({ lessonId: child, offeredByTutor: true, saved: false }),
  ]);
});

it("keeps a study detour optional and moves only the pending session after explicit, revision-checked acceptance", async () => {
  const host = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
  const study = "/api/v1/study";
  const commands = study + "/commands";
  const today = studyDate("UTC");
  const deadline = nextStudyDay(nextStudyDay(nextStudyDay(today)));
  const goal = (await host.post(commands, { kind: "study.create", commandId: cid(), target: {
    title: "Stripe interview", description: "Backend API interview", timezone: "UTC", deadline, availability: Array(7).fill(60),
  } })).json().result.goalId;
  await host.waitSettled(goal);
  const parent = (await host.post(commands, { kind: "study.start", commandId: cid(), goalId: goal, activityId: "retries" })).json().result.sessionLessonId;
  await host.waitSettled(parent);
  await host.send(parent, "Tangent: How do hash tables fit into this?");
  const thread = await host.waitSettled(parent);
  const path = lesson(parent) + "/explorations";
  const beforeOpening = (await host.get(path)).json();
  expect(beforeOpening.pending).toBeNull();
  expect(beforeOpening.branches).toEqual([expect.objectContaining({
    title: "How do hash tables fit into this?", offeredByTutor: true, saved: false,
  })]);
  const made = await host.post(path, { kind: "exploration.start", commandId: cid(), messageId: thread.messages.at(-1)!.id });
  expect(made.status, made.text).toBe(200);
  expect(made.json().result.lessonId).toBe(beforeOpening.branches[0].lessonId);
  const child = lesson(made.json().result.lessonId);
  const pending = (await host.get(child + "/explorations")).json().pending;
  expect(pending).toMatchObject({ goalId: goal, date: today, suggestedDate: deadline, activityId: "retries" });
  const before = (await host.get(`${study}/${goal}`)).json();
  expect(before.items[0]).toMatchObject({ date: today, completed: false });
  await host.post(child + "/explorations", { kind: "exploration.save", commandId: cid() });
  expect((await host.get(`${study}/${goal}`)).json()).toEqual(before);
  const accept = { kind: "study.reschedule", commandId: cid(), goalId: goal, activityId: "retries",
    expectedRevision: pending.revision, date: pending.suggestedDate };
  expect((await host.post(commands, { ...accept, commandId: cid(), date: nextStudyDay(today) })).status).toBe(409);
  expect((await host.post(commands, { ...accept, commandId: cid(), expectedRevision: pending.revision + 1 })).status).toBe(409);
  expect((await host.get(`${study}/${goal}`)).json()).toEqual(before);
  const accepted = await host.post(commands, accept);
  expect(accepted.status, accepted.text).toBe(200);
  expect((await host.post(commands, accept)).json()).toEqual(accepted.json());
  expect((await host.post(commands, { ...accept, commandId: cid() })).status).toBe(409);
  const after = (await host.get(`${study}/${goal}`)).json();
  expect(after.items[0]).toEqual({ ...before.items[0], date: pending.suggestedDate });
  expect(after.items.slice(1)).toEqual(before.items.slice(1));
  expect((await host.get(path)).json().pending).toBeNull();
});
