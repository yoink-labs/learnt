import { describe, expect, it, vi } from "vitest";
import { DemoAdapter, type TurnSink } from "@learnt/bridge";
import {
  applyFrame, fromSnapshot, type CoachingResult, type CommandReceipt, type LessonObservations, type LessonQuestions,
} from "@learnt/protocol";
import { lessonEvent, lessonSnapshot } from "../src/protocol.ts";
import { WORK_PAUSE_MS, WorkPause, type WorkClock } from "../src/workPause.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

class ManualClock implements WorkClock {
  private time = 0;
  private timers = new Map<() => void, number>();
  now = () => this.time;

  schedule(callback: () => void, delay: number): () => void {
    this.timers.set(callback, this.time + delay);
    return () => this.timers.delete(callback);
  }

  async advance(ms = WORK_PAUSE_MS) {
    const end = this.time + ms;
    for (;;) {
      const next = [...this.timers].sort(([, a], [, b]) => a - b)[0];
      if (!next || next[1] > end) break;
      const [callback, due] = next;
      this.time = due;
      this.timers.delete(callback);
      callback();
      await Promise.resolve();
    }
    this.time = end;
  }
}

describe("Watch along pause clock", () => {
  it("starts a full quiet interval after each revision, independently per lesson", async () => {
    const clock = new ManualClock();
    const pauses = new WorkPause(clock);
    const reviews: string[] = [];
    pauses.observe("a", () => reviews.push("a1"));
    await clock.advance(WORK_PAUSE_MS - 1);
    expect(reviews).toEqual([]);
    pauses.observe("a", () => reviews.push("a2"));
    pauses.observe("b", () => reviews.push("b1"));
    await clock.advance(WORK_PAUSE_MS - 1);
    expect(reviews).toEqual([]);
    await clock.advance(1);
    expect(reviews).toEqual(["a2", "b1"]);
    await clock.advance();
    expect(reviews).toEqual(["a2", "b1"]);
  });

  it("cancels timers on release or shutdown", async () => {
    const clock = new ManualClock();
    const pauses = new WorkPause(clock);
    const fail = () => { throw new Error("Cancelled review ran"); };
    pauses.observe("a", fail);
    pauses.observe("b", fail);
    pauses.cancel("a");
    expect(pauses.has("b")).toBe(true);
    pauses.close();
    expect(pauses.has("b")).toBe(false);
    await clock.advance();
  });
});

const code = "for (let i = 0; i <= items.length; i++) {\n  log(items[i]);\n}";
const revisedCode = code.replace(/\bi\b/g, "index");
const claim = "Everyone benefits from a later school start.";
const command = (host: Running, id: string, body: Record<string, unknown>) =>
  host.post(`/api/v1/lessons/${id}/commands`, { commandId: cid(), ...body });

async function ok(host: Running, id: string, body: Record<string, unknown>): Promise<CommandReceipt<CoachingResult>> {
  const response = await command(host, id, body);
  expect(response.status, response.text).toBe(200);
  return response.json();
}

async function work(opts: { mode?: "code" | "writing"; objective?: string; allowPause?: boolean; tutor?: FakeAdapter | DemoAdapter } = {}) {
  const clock = new ManualClock();
  const folder = tempDir();
  const host = await startHost(folder, { tutor: opts.tutor ?? new DemoAdapter(0), workClock: clock });
  const id = await host.createLesson("Independent practice");
  const initial = await ok(host, id, {
    kind: "coaching.start", mode: opts.mode ?? "code", objective: opts.objective ?? "Reason about loop boundaries", allowPause: opts.allowPause ?? true,
  });
  const snapshot = () => host.snapshot(id);
  const edit = async (text: string, expectedRevision?: number) => {
    const current = (await snapshot()).objects.find((object) => object.id === initial.result.draft.id)!;
    return ok(host, id, { kind: "coaching.edit", expectedRevision: expectedRevision ?? current.revision, text });
  };
  return { clock, folder, host, id, snapshot, edit, draftId: initial.result.draft.id, revision: initial.result.draft.revision };
}

function coach(sink: TurnSink, kind: string, quote: string, extra: Record<string, unknown> = {}, actionId = cid()) {
  return sink.tool!({ name: "coach_work", actionId, args: { kind, quote, issue: "loop-boundary", message: "What happens at the boundary?", ...extra } });
}

async function preference(host: Running, key: "watchAlong" | "hardPauses" | "tutorEdits", value: boolean | "ask-first") {
  const snapshot = (await host.get("/api/v1/settings")).json();
  const result = await host.post("/api/v1/settings/commands", {
    commandId: cid(), expectedSequence: snapshot.sequence, kind: "learning.preference", key, value,
  });
  expect(result.status, result.text).toBe(200);
}

describe("Library coaching preferences", () => {
  it("stops Watch along and releases a hard pause with the learner's draft intact", async () => {
    const { host, id, clock, snapshot, edit } = await work();
    await preference(host, "watchAlong", false);
    await edit(code);
    await clock.advance();
    expect((await snapshot()).coaching?.note).toBeNull();

    await preference(host, "watchAlong", true);
    await edit(code.replace("log", "logger.log"));
    await clock.advance();
    const nudge = (await snapshot()).coaching!.note!;
    expect(nudge.kind).toBe("nudge");
    await ok(host, id, { kind: "coaching.keep_going", noteId: nudge.id });
    const pausedDraft = (await edit(revisedCode)).result.draft;
    await clock.advance();
    expect((await snapshot()).coaching?.note?.kind).toBe("pause");

    await preference(host, "hardPauses", false);
    expect((await snapshot()).coaching?.note).toBeNull();
    expect((await snapshot()).objects).toContainEqual(pausedDraft);
    await edit(code);
    await clock.advance();
    const next = (await snapshot()).coaching?.note;
    expect(next?.kind).toBe("nudge");
    await ok(host, id, { kind: "coaching.keep_going", noteId: next!.id });
    await edit(revisedCode);
    await clock.advance();
    expect((await snapshot()).coaching?.note?.kind).not.toBe("pause");
  });

  it("keeps incidental learner text unchanged with Ask first and supplies the preference to the classroom tutor", async () => {
    const { host, id, clock, snapshot, edit } = await work({ mode: "writing", objective: "Organize a paragraph" });
    await preference(host, "tutorEdits", "ask-first");
    const unedited = (await edit("Teh garden has three raised beds.")).result.draft;
    await clock.advance();
    expect((await snapshot()).coaching?.edit).toBeNull();
    expect((await snapshot()).objects).toContainEqual(unedited);
    const instructions = await host.get(`/api/v1/settings/instructions?lesson=${id}`);
    expect(instructions.json().parts).toContainEqual(expect.objectContaining({
      source: "learning preferences", setBy: "learner", text: "Ask for permission before changing the learner’s canvas.",
    }));
  });
});

describe("Independent work", () => {
  it("uses the demo tutor after the latest quiet interval, anchors the actual line, and replays it to either client", async () => {
    const { host, id, clock, snapshot, edit, draftId } = await work();
    const before = await snapshot();
    await edit("const items = [];");
    await clock.advance(WORK_PAUSE_MS - 1);
    const saved = await edit(code);
    await clock.advance(WORK_PAUSE_MS - 1);
    expect((await snapshot()).coaching?.note).toBeNull();
    await clock.advance(1);
    const after = await snapshot();
    expectValid(lessonSnapshot, after);
    expect(after.turns).toEqual([]);
    expect(after.messages).toEqual([]);
    expect(after.coaching?.note).toMatchObject({
      kind: "nudge", anchor: { objectId: draftId, revision: saved.result.draft.revision, line: 1, quote: code.split("\n")[0] },
    });
    const ws = await host.connect();
    const frames = await ws.subscribe(id, before.latestSequence);
    for (const frame of frames) if (frame.kind === "event") expectValid(lessonEvent, frame.event);
    const replayed = frames.reduce(applyFrame, fromSnapshot(before));
    expect(replayed.coaching).toEqual(after.coaching);
    expect(replayed.coachingDraft?.text).toBe(code);
    await ws.close();
  });

  it("keeps editing after a nudge and needs a fresh change in the same line after Keep going", async () => {
    const { host, id, clock, snapshot, edit, draftId } = await work();
    await edit(code);
    await clock.advance();
    const first = (await snapshot()).coaching!.note!;
    await edit(code.replace("log", "console.log"));
    await clock.advance();
    expect((await snapshot()).coaching?.note).toEqual(first);
    const keep = { kind: "coaching.keep_going", noteId: first.id, commandId: cid() };
    const kept = await ok(host, id, keep);
    expect((await ok(host, id, keep))).toEqual(kept);
    await clock.advance();
    expect((await snapshot()).coaching?.note).toBeNull();

    await edit(code.replace("log", "logger.log"));
    await clock.advance();
    expect((await snapshot()).coaching?.note).toBeNull();
    await edit(code.replace("i++", " i++"));
    await clock.advance();
    expect((await snapshot()).coaching?.note).toBeNull();

    const saved = await edit(revisedCode);
    await clock.advance();
    const hard = await snapshot();
    expect(hard.coaching?.note).toMatchObject({
      kind: "pause", anchor: { objectId: draftId, quote: revisedCode.split("\n")[0], revision: saved.result.draft.revision },
    });
    expect((await command(host, id, { kind: "coaching.edit", expectedRevision: saved.result.draft.revision, text: "replace" })).json().error.code).toBe("work_paused");
    expect((await command(host, id, { kind: "object.label", objectId: draftId, expectedRevision: saved.result.draft.revision, text: "replace" })).json().error.code).toBe("forbidden");
    for (const kind of ["coaching.keep_going", "coaching.dismiss"]) {
      expect((await command(host, id, { kind, noteId: hard.coaching!.note!.id })).json().error.code).toBe("work_paused");
    }
    const reply = {
      kind: "message.send", coachingNoteId: hard.coaching!.note!.id, commandId: cid(),
      text: "The guard clause breaks when index equals the array length, before accessing the element.",
    };
    const response = await ok(host, id, reply);
    expect(await ok(host, id, reply)).toEqual(response);
    const released = await host.waitSettled(id);
    expect(released.coaching?.note).toBeNull();
    expect(released.objects.find((o) => o.id === draftId)).toEqual(saved.result.draft);
    expect(released.messages.filter((m) => m.author === "learner")).toHaveLength(1);
    expect(released.messages[0]?.selection).toMatchObject({
      objectId: draftId, revision: hard.coaching!.note!.anchor.revision,
    });
    const observations = (await host.get(`/api/v1/lessons/${id}/observations`)).json() as LessonObservations;
    expect(observations.observations[0]?.current).toMatchObject({
      status: "unknown", evidence: [{ kind: "message", id: released.messages[0]!.id }],
    });
    await edit(revisedCode.replace("  log", "  if (index === items.length) break;\n  log"));
    await clock.advance();
    expect((await snapshot()).coaching?.note).toBeNull();
  });

  it("preserves an anchored writing comment when the learner revises their argument", async () => {
    const { host, id, clock, snapshot, edit, draftId } = await work({ mode: "writing", objective: "Strengthen my argument" });
    const before = await edit(claim);
    await clock.advance();
    const note = (await snapshot()).coaching!.note!;
    expect(note).toMatchObject({ kind: "nudge", message: expect.stringContaining("evidence"), anchor: { objectId: draftId, quote: claim } });
    await edit("Attendance increased by 8 percent after the new start time.");
    expect((await snapshot()).coaching?.note).toEqual(note);
    const history = (await host.get(`/api/v1/lessons/${id}/objects/${draftId}/revisions`)).json();
    expect(history.revisions.find((r: { revision: number }) => r.revision === before.result.draft.revision).state.text).toBe(claim);
    await ok(host, id, { kind: "coaching.dismiss", noteId: note.id });
    await edit("Everyone learned more in the new schedule.");
    await clock.advance();
    expect((await snapshot()).coaching?.note).toBeNull();
  });

  it("treats a spelling mistake as learner practice when spelling is the objective", async () => {
    const { clock, snapshot, edit } = await work({ mode: "writing", objective: "Practice spelling" });
    const original = await edit("Teh quick brown fox.");
    await clock.advance();
    const coached = await snapshot();
    expect(coached.coaching).toMatchObject({ edit: null, note: { kind: "nudge", anchor: { quote: "Teh" } } });
    expect(coached.objects[0]).toEqual(original.result.draft);
  });

  it("attributes an incidental spelling edit, undoes it around later typing, and does not reapply it", async () => {
    const { host, id, clock, snapshot, edit, draftId } = await work({ mode: "writing", objective: "Organize a paragraph" });
    await edit("Teh garden has three raised beds.");
    await clock.advance();
    const coached = await snapshot();
    expect(coached.coaching?.edit).toMatchObject({ anchor: { quote: "Teh" }, replacement: "The" });
    expect(coached.objects[0]).toMatchObject({ text: "The garden has three raised beds.", author: "tutor" });
    expect(coached.turns).toEqual([]);
    await edit("Today: The garden has three raised beds.");
    const newer = await edit("Today: The garden has three raised beds. Each holds vegetables.");
    const undo = { kind: "coaching.undo", editId: coached.coaching!.edit!.id, expectedRevision: newer.result.draft.revision, commandId: cid() };
    const reversed = await ok(host, id, undo);
    expect(await ok(host, id, undo)).toEqual(reversed);
    expect(reversed.result.draft).toMatchObject({ text: "Today: Teh garden has three raised beds. Each holds vegetables.", author: "learner" });
    const stale = await command(host, id, { kind: "coaching.edit", expectedRevision: newer.result.draft.revision, text: "stale" });
    expect(stale.json().error).toMatchObject({ code: "stale_revision", current: { id: draftId, text: reversed.result.draft.text } });
    await edit("Teh garden has four raised beds.");
    await clock.advance();
    expect((await snapshot()).coaching?.edit).toBeNull();
  });

  it("rejects a meaning-changing one-letter edit even when the tutor calls it a typo", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const { clock, edit, snapshot } = await work({ mode: "writing", objective: "Support my claim", tutor });
    const original = await edit("This is now possible.");
    await clock.advance();
    const sink = [...tutor.sinks.values()].at(-1)!;
    expect(coach(sink, "edit", "now", { replacement: "not" })).toMatchObject({ ok: false, code: "bad_request" });
    expect((await snapshot()).objects[0]).toEqual(original.result.draft);
  });

  it("preserves Undo when a later review renames the same correction", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const { host, id, clock, edit, snapshot } = await work({ mode: "writing", objective: "Support my claim", tutor });
    await edit("Teh claim.");
    await clock.advance();
    expect(coach([...tutor.sinks.values()].at(-1)!, "edit", "Teh", { replacement: "The" }).ok).toBe(true);
    const { coaching, objects } = await snapshot();
    await ok(host, id, { kind: "coaching.undo", editId: coaching!.edit!.id, expectedRevision: objects[0]!.revision });
    await edit("Teh claim is clear.");
    await clock.advance();
    expect(coach([...tutor.sinks.values()].at(-1)!, "edit", "Teh", { replacement: "The", issue: "another-name" }).ok).toBe(false);
    expect((await snapshot()).objects[0]?.text).toBe("Teh claim is clear.");
  });

  it("keeps overlapping learner edits when the tutor correction can no longer be undone cleanly", async () => {
    const { host, id, clock, snapshot, edit } = await work({ mode: "writing", objective: "Organize a paragraph" });
    await edit("Teh garden has three raised beds.");
    await clock.advance();
    const { coaching } = await snapshot();
    const later = await edit("This garden has three raised beds.");
    const response = await command(host, id, { kind: "coaching.undo", editId: coaching!.edit!.id, expectedRevision: later.result.draft.revision });
    expect(response.json().error.code).toBe("history_conflict");
    expect((await snapshot()).objects[0]).toEqual(later.result.draft);
  });

  it("refuses premature pauses, preserves tool receipts, and drops decisions from superseded reviews", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const { id, host, clock, snapshot, edit } = await work({ tutor });
    await edit(code);
    await clock.advance();
    const [first] = tutor.sinks.values();
    expect(first).toBeDefined();
    const line = code.split("\n")[0]!;
    expect(coach(first!, "pause", line)).toMatchObject({ ok: false, code: "fresh_work_required" });
    expect(coach(first!, "nudge", "unrelated quote")).toMatchObject({ ok: false, code: "bad_request" });
    await edit(revisedCode);
    expect(coach(first!, "nudge", line)).toMatchObject({ ok: false, code: "review_ended" });
    await clock.advance();
    const last = [...tutor.sinks.values()].at(-1)!;
    const nextLine = revisedCode.split("\n")[0]!;
    const result = coach(last, "nudge", nextLine, {}, "repeat");
    expect(result.ok).toBe(true);
    const sequence = (await snapshot()).latestSequence;
    expect(coach(last, "nudge", nextLine, {}, "repeat")).toEqual(result);
    expect(coach(last, "nudge", "changed", {}, "repeat")).toMatchObject({ ok: false, code: "command_id_reused" });
    expect((await snapshot()).latestSequence).toBe(sequence);
    const note = (await snapshot()).coaching!.note!;
    await ok(host, id, { kind: "coaching.keep_going", noteId: note.id });
    await edit(code);
    await clock.advance();
    expect(coach([...tutor.sinks.values()].at(-1)!, "nudge", line)).toMatchObject({ ok: false, code: "note_deferred" });
    expect(coach([...tutor.sinks.values()].at(-1)!, "pause", line, { issue: "different-issue" })).toMatchObject({ ok: false, code: "fresh_work_required" });
  });

  it("keeps the independent draft out of ordinary tutor canvas reads", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const { host, id, edit } = await work({ tutor });
    await ok(host, id, { kind: "coaching.watch", watching: false, allowPause: false });
    await edit("Private draft");
    await host.send(id, "What is on the canvas?");
    await vi.waitFor(() => expect(tutor.sinks.size).toBe(1));
    const [sink] = tutor.sinks.values();
    expect(sink!.tool!({ name: "read_current_objects", actionId: cid(), args: {} })).toMatchObject({ ok: true, value: [] });
  });

  it("honors Watch along and the separate hard-pause preference", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const { id, host, clock, snapshot, edit } = await work({ tutor, allowPause: false });
    await edit(code);
    await ok(host, id, { kind: "coaching.watch", watching: false, allowPause: false });
    await clock.advance();
    expect(tutor.sinks.size).toBe(0);
    await ok(host, id, { kind: "coaching.watch", watching: true, allowPause: false });
    await edit(revisedCode);
    await clock.advance();
    expect(coach([...tutor.sinks.values()].at(-1)!, "nudge", revisedCode.split("\n")[0]!).ok).toBe(true);
    const note = (await snapshot()).coaching!.note!;
    expect(note.anchor.quote).toContain("index");
    await ok(host, id, { kind: "coaching.keep_going", noteId: note.id });
    await edit(code);
    await clock.advance();
    expect(coach([...tutor.sinks.values()].at(-1)!, "pause", code.split("\n")[0]!)).toMatchObject({ ok: false, code: "fresh_work_required" });
    expect((await snapshot()).coaching?.note).toBeNull();
  });

  it("restores a hard pause and the draft across restart, and lets the learner turn off Watch along", async () => {
    const { host, id, clock, snapshot, edit, folder } = await work();
    await edit(code);
    await clock.advance();
    const note = (await snapshot()).coaching!.note!;
    await ok(host, id, { kind: "coaching.keep_going", noteId: note.id });
    await edit(revisedCode);
    await clock.advance();
    const before = await snapshot();
    expect(before.coaching?.note?.kind).toBe("pause");
    await host.stop();
    const reopened = await startHost(folder, { workClock: clock, tutor: new DemoAdapter(0) });
    expect(await reopened.snapshot(id)).toEqual(before);
    const released = await ok(reopened, id, { kind: "coaching.watch", watching: false, allowPause: true });
    expect(released.result.coaching.note).toBeNull();
    expect(released.result.draft.text).toBe(revisedCode);
  });

  it("counts a nudge as assistance only on explicit submission of its linked question version", async () => {
    const clock = new ManualClock();
    const host = await startHost(tempDir(), { tutor: new DemoAdapter(0), workClock: clock });
    const id = await host.createLesson("Fractions");
    await host.send(id, "Help me add fractions");
    await host.waitSettled(id);
    const questions = async () => (await host.get(`/api/v1/lessons/${id}/questions`)).json() as LessonQuestions;
    const first = (await questions()).questions[0]!.question;
    const start = await ok(host, id, {
      kind: "coaching.start", mode: "writing", objective: "Explain my fraction reasoning", allowPause: false,
      question: { id: first.id, version: first.version },
    });
    await ok(host, id, { kind: "coaching.edit", text: "Multiplying denominators always proves the answer.", expectedRevision: start.result.draft.revision });
    await clock.advance();
    const note = (await host.snapshot(id)).coaching!.note!;
    expect(note.kind).toBe("nudge");
    expect((await questions()).questions[0]!.attempts).toEqual([]);
    await ok(host, id, { kind: "question.submit", questionId: first.id, questionVersion: first.version, answer: "12" });
    const answered = (await questions()).questions[0]!;
    expect(answered.attempts[0]?.assistance).toEqual([{ kind: "coaching", noteId: note.id }]);
    expect(answered.status.status).toBe("with_help");
  });
});
