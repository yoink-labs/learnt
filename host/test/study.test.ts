import { join } from "node:path";
import { DemoAdapter } from "@learnt/bridge";
import { assessmentReadiness, createHostApi, dueStudyItems, studyDate, type EvidenceInput, type SharedStudyPlan, type StudyPlan, type StudyShare, type StudyTarget } from "@learnt/protocol";
import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { AssetStore } from "../src/assets.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { openPersonalBackup, savePersonalBackup } from "../src/personalBackup.ts";
import { nextReviewDate } from "../src/scheduleStudy.ts";
import { lessonSnapshot, serverFrame } from "../src/protocol.ts";
import { nextStudyDay } from "../src/scheduleStudy.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

const study = "/api/v1/study";
const commands = study + "/commands";
const target = (overrides: Partial<StudyTarget> = {}): StudyTarget => ({
  title: "Stripe backend interview", description: "Backend API integration and debugging round",
  deadline: studyDate("UTC"), timezone: "UTC", availability: Array(7).fill(60),
  ...overrides,
});

async function plan(h: Running, goalId: string): Promise<StudyPlan> {
  const r = await h.get(`${study}/${goalId}`);
  expect(r.status, r.text).toBe(200);
  return r.json();
}

async function create(h: Running, details = target()): Promise<string> {
  const response = await h.post(commands, { commandId: cid(), kind: "study.create", target: details });
  expect(response.status, response.text).toBe(200);
  return response.json().result.goalId;
}

async function ready(h: Running, details = target()): Promise<StudyPlan> {
  const id = await create(h, details);
  expect((await h.waitSettled(id)).turns[0]?.status).toBe("completed");
  const result = await plan(h, id);
  expect(result.research).toBe("ready");
  return result;
}

async function start(h: Running, goalId: string, activityId?: string, commandId = cid()): Promise<string> {
  const response = await h.post(commands, { commandId, kind: "study.start", goalId, activityId });
  expect(response.status, response.text).toBe(200);
  return response.json().result.sessionLessonId;
}

describe("study plans", () => {
  it("marks a session missed at goal-local midnight and rejects a slot taken by another goal", async () => {
    vi.setSystemTime(new Date("2026-03-09T06:59:59Z")); // Still Sunday in Los Angeles after the DST change.
    try {
      const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
      const goal = await ready(h, target({ timezone: "America/Los_Angeles", deadline: "2026-03-14" }));
      const first = goal.items[0]!;
      expect(first.date).toBe("2026-03-08");
      expect(first.suggestedDate).toBeUndefined();
      vi.setSystemTime(new Date("2026-03-09T07:00:00Z"));
      const missed = await plan(h, goal.id);
      const date = missed.items[0]!.suggestedDate;
      expect(date).toBeTruthy();
      const share = (await h.get(`${study}/${goal.id}/export`)).json();
      const imported = await h.post(commands, {
        commandId: cid(), kind: "study.import", share: {
          ...share, timeline: { kind: "fixed", dates: { hold: date } },
          proposal: { ...share.proposal, activities: [{ ...share.proposal.activities[0], id: "hold", minutes: 60,
            skillId: "backend.hold" }] },
        },
      });
      expect(imported.status, imported.text).toBe(200);
      const blocked = await plan(h, goal.id);
      expect(blocked.revision).toBe(missed.revision);
      expect(blocked.items[0]?.suggestedDate).not.toBe(date);
      const stale = await h.post(commands, { kind: "study.reschedule", commandId: cid(),
        goalId: goal.id, activityId: first.id, expectedRevision: missed.revision, date });
      expect(stale.status, stale.text).toBe(409);
      expect(await plan(h, goal.id)).toEqual(blocked);

      vi.setSystemTime(new Date(`${nextStudyDay(date!)}T12:00:00Z`));
      await h.signIn();
      const fixed = await plan(h, imported.json().result.goalId);
      expect(fixed.items[0]).toMatchObject({ date, suggestedDate: null, completed: false });
      const fixedMove = await h.post(commands, { kind: "study.reschedule", commandId: cid(),
        goalId: fixed.id, activityId: "hold", expectedRevision: fixed.revision, date: fixed.deadline });
      expect(fixedMove.status, fixedMove.text).toBe(409);
      expect(await plan(h, fixed.id)).toEqual(fixed);
    } finally {
      vi.useRealTimers();
    }
  });

  it("exports and imports exactly the selected lessons with their retained prerequisite edges", async () => {
    const author = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const today = studyDate("UTC");
    const tomorrow = nextStudyDay(today);
    const { title, description, ...timing } = target({ deadline: tomorrow });
    const proposal: SharedStudyPlan["proposal"] = {
      summary: "Build on safe retries.",
      sources: [{ kind: "official", title: "Stripe API", url: "https://docs.stripe.com/api/idempotent_requests" }],
      activities: [
        { id: "retries", title: "Safe retries", description: "Handle a lost response.", minutes: 30,
          skillId: "backend.idempotency", sourceIndexes: [0] },
        { id: "integration", title: "Integration drill", description: "Apply safe retries.", minutes: 20,
          skillId: "backend.integration", sourceIndexes: [0], prerequisiteIds: ["retries"] },
      ],
    };
    const imported = await author.post(commands, {
      commandId: cid(), kind: "study.import", timing,
      share: { format: "learnt.study-plan", version: 1, target: {
        title, description, deadline: tomorrow, timezone: "UTC",
      }, timeline: { kind: "flexible" }, proposal },
    });
    expect(imported.status, imported.text).toBe(200);
    const goalId = imported.json().result.goalId;
    const lesson = await start(author, goalId, "retries");
    await author.waitSettled(lesson);
    const legacy = (await author.get(`${study}/${goalId}/export`)).json();
    expect(legacy.version).toBe(1);
    expect(legacy.proposal.activities[1]).toEqual({
      id: "integration", title: "Integration drill", description: "Apply safe retries.", minutes: 20,
      skillId: "backend.integration", sourceIndexes: [0],
    });
    for (const schedule of ["flexible", "fixed"] as const) {
      for (const retained of [true, false]) {
        const ids = retained ? ["retries", "integration"] : ["integration"];
        const response = await author.post(`${study}/${goalId}/export`, {
          schedule, activityIds: ids, milestoneIds: ["integration"], promptIds: [], guidance: false,
        });
        expect(response.status, response.text).toBe(200);
        const bundle = response.json();
        expect(bundle.version).toBe(2);
        expect(bundle.proposal.activities.map(({ id }: { id: string }) => id)).toEqual(ids);
        expect(bundle.proposal.activities.at(-1).prerequisiteIds).toEqual(retained ? ["retries"] : undefined);
        const fresh = await startHost(tempDir());
        const preview = await fresh.post(`${study}/preview`, bundle);
        expect(preview.status, preview.text).toBe(200);
        expect(preview.json()).toEqual(bundle);
        const recipientTiming = { deadline: retained ? tomorrow : today, timezone: "UTC", availability: Array(7).fill(60) };
        const installed = await fresh.post(commands, {
          commandId: cid(), kind: "study.import", share: bundle,
          ...(schedule === "flexible" ? { timing: recipientTiming } : {}),
        });
        expect(installed.status, installed.text).toBe(200);
        const installedPlan = await plan(fresh, installed.json().result.goalId);
        expect(installedPlan.milestoneIds).toEqual(["integration"]);
        expect(installedPlan.items.map(({ id, date, completed, lessonId }) => [id, date, completed, lessonId])).toEqual(
          retained ? [["retries", today, false, null], ["integration", tomorrow, false, null]]
            : [["integration", schedule === "fixed" ? tomorrow : today, false, null]],
        );
        await fresh.stop();
      }
    }
  });

  it("rejects invalid prerequisite graphs and round-trips a fitted plan with all activities", async () => {
    const dir = tempDir();
    const h = await startHost(dir, { tutor: new DemoAdapter(0) });
    const today = studyDate("UTC");
    const tomorrow = nextStudyDay(today);
    const share: SharedStudyPlan = {
      format: "learnt.study-plan", version: 1,
      target: { title: "Backend API study", description: "Practice safe requests", deadline: tomorrow, timezone: "UTC" },
      timeline: { kind: "flexible" },
      proposal: {
        summary: "Build on safe retries.",
        sources: [{ kind: "official", title: "Stripe API", url: "https://docs.stripe.com/api/idempotent_requests" }],
        activities: [
          { id: "integration", title: "Integration drill", description: "Apply safe retries.", minutes: 10,
            skillId: "backend.integration", sourceIndexes: [0], prerequisiteIds: ["retries"] },
          { id: "retries", title: "Safe retries", description: "Handle a lost response.", minutes: 30,
            skillId: "backend.idempotency", sourceIndexes: [0] },
        ],
      },
    };
    const [dependent, prerequisite] = share.proposal.activities;
    const timing = { deadline: tomorrow, timezone: "UTC", availability: Array(7).fill(20) };
    const importPlan = (value: StudyShare) => h.post(commands, {
      commandId: cid(), kind: "study.import", share: value, ...(value.timeline.kind === "flexible" ? { timing } : {}),
    });
    for (const activities of [
      [{ ...dependent!, prerequisiteIds: ["unknown"] }, prerequisite!],
      [{ ...dependent!, prerequisiteIds: ["retries", "retries"] }, prerequisite!],
      [{ ...dependent!, prerequisiteIds: ["integration"] }, prerequisite!],
      [dependent!, { ...prerequisite!, prerequisiteIds: ["integration"] }],
    ]) {
      const invalid = { ...share, proposal: { ...share.proposal, activities } };
      expect((await h.post(study + "/preview", invalid)).status).toBe(400);
      expect((await importPlan(invalid)).status).toBe(400);
    }
    for (const date of [null, tomorrow]) {
      const invalid: SharedStudyPlan = { ...share, timeline: { kind: "fixed", dates: { integration: tomorrow, retries: date } } };
      expect((await h.post(study + "/preview", invalid)).status).toBe(400);
      expect((await importPlan(invalid)).status).toBe(400);
    }
    const imported = await importPlan(share);
    expect(imported.status, imported.text).toBe(200);
    const goalId = imported.json().result.goalId;
    const original = await plan(h, goalId);
    expect(original.items.map(({ date }) => date)).toEqual([null, null]);
    const changed = await h.post(commands, {
      commandId: cid(), kind: "study.edit", goalId, expectedRevision: original.revision,
      timing: { ...timing, availability: Array(7).fill(30) },
    });
    expect(changed.status, changed.text).toBe(200);
    const refitted = await plan(h, goalId);
    expect(refitted.proposal).toEqual(share.proposal);
    expect(refitted.items.map(({ date }) => date)).toEqual([tomorrow, today]);
    const fixedSelection = {
      schedule: "fixed", activityIds: ["integration", "retries"], milestoneIds: [], promptIds: [], guidance: false,
    };
    const fixed = (await h.post(`${study}/${goalId}/export`, fixedSelection)).json();
    expect(fixed).toMatchObject({ proposal: share.proposal, timeline: { kind: "fixed", dates: { integration: tomorrow, retries: today } } });
    const copied = await importPlan(fixed);
    expect(copied.status, copied.text).toBe(200);
    const copy = await plan(h, copied.json().result.goalId);
    expect((await h.post(commands, {
      commandId: cid(), kind: "study.archive", goalId: copy.id, expectedRevision: copy.revision,
    })).status).toBe(200);

    await h.stop();
    const restarted = await startHost(dir, { tutor: new DemoAdapter(0) });
    expect((await plan(restarted, goalId)).items).toEqual(refitted.items);
    const lesson = await start(restarted, goalId, "retries");
    await restarted.waitSettled(lesson);
    const { question } = (await restarted.get(`/api/v1/lessons/${lesson}/questions`)).json().questions[0];
    const answer = await restarted.post(`/api/v1/lessons/${lesson}/commands`, {
      kind: "question.submit", commandId: cid(), questionId: question.id, questionVersion: question.version, answer: "2",
    });
    expect(answer.json().result.attempt.result.correct).toBe(true);
    const completed = await plan(restarted, goalId);
    const shortened = await restarted.post(commands, {
      commandId: cid(), kind: "study.edit", goalId, expectedRevision: completed.revision,
      timing: { ...timing, deadline: today, availability: Array(7).fill(40) },
    });
    expect(shortened.status, shortened.text).toBe(200);
    expect((await plan(restarted, goalId)).items).toMatchObject([
      { id: "integration", date: today, completed: false },
      { id: "retries", date: today, completed: true, lessonId: lesson },
    ]);
    expect((await restarted.post(`${study}/${goalId}/export`, fixedSelection)).json().timeline)
      .toEqual({ kind: "fixed", dates: { integration: null, retries: today } });
    expect((await restarted.post(`${study}/${goalId}/export`, { ...fixedSelection, activityIds: ["integration"] })).json().timeline)
      .toEqual({ kind: "fixed", dates: { integration: today } });
  });

  it("researches and stores a deterministic sourced plan through a receipt and sequenced event", async () => {
    const dir = tempDir();
    const h = await startHost(dir, { tutor: new DemoAdapter(0) });
    const command = { commandId: cid(), kind: "study.create", target: target() };
    const created = await h.post(commands, command);
    expect(created.status).toBe(200);
    const id = created.json().result.goalId;
    expect((await h.post(commands, command)).json()).toEqual(created.json());
    expect((await h.post(commands, { ...command, target: target({ title: "Another goal" }) })).status).toBe(409);
    const snap = await h.waitSettled(id);
    expect(snap.turns).toHaveLength(1);
    const studied = await plan(h, id);
    expect(studied.proposal?.sources).toEqual([
      expect.objectContaining({ title: "Stripe API · Idempotent requests", url: "https://docs.stripe.com/api/idempotent_requests" }),
      expect.objectContaining({ title: "Stripe API · Pagination" }),
      expect.objectContaining({ title: "GitHub REST API · Rate limits" }),
    ]);
    expect(studied.proposal?.activities[0]?.sourceIndexes).toEqual([0]);
    expect(studied.items.map((item) => [item.id, item.date])).toEqual([
      ["retries", studied.today], ["paging", studied.today], ["limits", null], ["integration", null],
    ]);
    const receipt = h.host.db.get("SELECT receipt_json FROM command_receipts WHERE kind = 'tool.propose_study_plan'");
    expect(JSON.parse(String(receipt?.receipt_json)).result.value).toEqual(studied.proposal);
    const ws = await h.connect();
    const frames = await ws.subscribe(id, 0);
    frames.forEach((frame) => expectValid(serverFrame, frame));
    const events = frames.flatMap((frame) => frame.kind === "event" ? [frame.event] : []);
    expect(events.map(({ sequence }) => sequence)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(events.filter((event) => event.type === "study.changed").map(({ result }) => result)).toEqual([
      { revision: 1, change: "created" }, { revision: 2, change: "proposed" },
    ]);
    await ws.close();

    await h.stop();
    const restarted = await startHost(dir, { tutor: new DemoAdapter(0) });
    expect(await plan(restarted, id)).toEqual(studied);
  });

  it("reports the sessions that exceed capacity and refits only on a revision-checked edit", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const original = await ready(h, target({ availability: Array(7).fill(15) }));
    expect(original.items.map(({ date }) => date)).toEqual([null, null, null, null]);
    expect(original.availableMinutes).toBe(15);
    const edit = {
      commandId: cid(), kind: "study.edit", goalId: original.id, expectedRevision: original.revision,
      timing: { deadline: original.deadline, timezone: "UTC", availability: Array(7).fill(150) },
    };
    const changed = await h.post(commands, edit);
    expect(changed.status).toBe(200);
    expect((await h.post(commands, edit)).json()).toEqual(changed.json());
    expect((await h.post(commands, { ...edit, commandId: cid() })).status).toBe(409);
    const revised = await plan(h, original.id);
    expect(revised.items.map(({ date }) => date)).toEqual(Array(4).fill(revised.today));
    expect(revised.proposal).toEqual(original.proposal);
    expect(revised.availableMinutes).toBe(150);
  });

  it("shares a booked objective across goals and fits distinct work into the remaining study time", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const first = await ready(h);
    const shared = first.proposal!.activities[0]!;
    const distinct = first.proposal!.activities[2]!;
    const overflow = first.proposal!.activities[3]!;
    const timing = { deadline: first.today, timezone: "UTC", availability: Array(7).fill(90) };
    const response = await h.post(commands, {
      kind: "study.import", commandId: cid(), timing,
      share: {
        format: "learnt.study-plan", version: 1, timeline: { kind: "flexible" },
        target: { title: "Platform engineering interview", description: "A second backend interview", deadline: first.today, timezone: "UTC" },
        proposal: { ...first.proposal, activities: [
          { ...shared, id: "retry-design", title: "Practice safe retries" },
          { ...distinct, id: shared.id, skillId: "platform.quota-policy" },
          { ...overflow, skillId: "platform.health-checks" },
        ] },
      },
    });
    expect(response.status, response.text).toBe(200);
    const second = await plan(h, response.json().result.goalId);
    expect(second.availableMinutes).toBe(35);
    expect(second.items.map(({ id, date }) => [id, date])).toEqual([
      ["retry-design", null], [shared.id, first.today], [overflow.id, null],
    ]);
    expect(second.items[2]?.sharedWith).toBeUndefined();
    expect(second.items[0]?.sharedWith).toMatchObject({ goalId: first.id, activityId: shared.id, date: first.today });
    const exported = await h.post(`${study}/${second.id}/export`, {
      schedule: "fixed", activityIds: ["retry-design"], milestoneIds: ["retry-design"], promptIds: [], guidance: false,
    });
    expect(exported.status, exported.text).toBe(200);
    expect(exported.json().timeline).toEqual({ kind: "fixed", dates: { "retry-design": first.today } });
    expect(exported.text).not.toContain(first.id);
    expect(dueStudyItems(second).map(({ id }) => id)).toEqual([shared.id]);
    const firstAfterImport = await plan(h, first.id);
    expect(firstAfterImport.revision).toBe(first.revision);
    expect(firstAfterImport.items).toEqual(first.items);

    const edit = await h.post(commands, {
      kind: "study.edit", commandId: cid(), goalId: second.id, expectedRevision: second.revision, timing,
    });
    expect(edit.status, edit.text).toBe(200);
    expect((await plan(h, second.id)).items).toEqual(second.items);

    const [practice, ownerPractice] = await Promise.all([
      start(h, second.id, "retry-design"), start(h, first.id, shared.id),
    ]);
    expect(ownerPractice).toBe(practice);
    const owner = await plan(h, first.id);
    expect((await h.post(commands, {
      kind: "study.edit", commandId: cid(), goalId: owner.id, expectedRevision: owner.revision,
      timing: { ...timing, availability: Array(7).fill(0) },
    })).status).toBe(200);
    expect(await start(h, second.id, "retry-design")).toBe(practice);
    expect((await h.post(commands, {
      kind: "study.archive", commandId: cid(), goalId: owner.id, expectedRevision: owner.revision + 1,
    })).status).toBe(200);
    expect(await start(h, second.id, "retry-design")).toBe(practice);
    expect((await plan(h, second.id)).items[0]?.lessonId).toBe(practice);
  });

  it("keeps an existing unscheduled plan independent when another goal books its objective", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const existing = await ready(h, target({ availability: Array(7).fill(0) }));
    const booked = await ready(h);
    expect(booked.items[0]?.date).toBe(booked.today);
    expect((await plan(h, existing.id)).items).toEqual(existing.items);
    const activity = existing.items[0]!.id;
    expect(await start(h, existing.id, activity)).not.toBe(await start(h, booked.id, activity));
  });

  it("reserves review time across goals and moves the shared owner's practice until the review is completed", async () => {
    const now = new Date("2026-01-05T12:00:00Z");
    const tomorrow = nextStudyDay(studyDate("UTC", now));
    const deadline = nextStudyDay(tomorrow);
    const availability = Array(7).fill(30);
    vi.setSystemTime(now);
    try {
      const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
      const owner = await ready(h, target({ deadline, availability }));
      const paging = owner.proposal!.activities[1]!;
      const response = await h.post(commands, {
        kind: "study.import", commandId: cid(), timing: { deadline, timezone: "UTC", availability },
        share: {
          format: "learnt.study-plan", version: 1, timeline: { kind: "flexible" },
          target: { title: "Second interview", description: "Practice cursor pagination", deadline, timezone: "UTC" },
          proposal: { ...owner.proposal!, activities: [{ ...paging, id: "shared-paging" }] },
        },
      });
      expect(response.status, response.text).toBe(200);
      const borrowerId = response.json().result.goalId;
      expect((await plan(h, borrowerId)).items[0]?.sharedWith?.date).toBe(tomorrow);

      const lesson = await start(h, owner.id);
      await h.waitSettled(lesson);
      const answer = async (lessonId: string, value: string) => {
        const { questions } = (await h.get(`/api/v1/lessons/${lessonId}/questions`)).json();
        const { id, version } = questions[0].question;
        const submitted = await h.post(`/api/v1/lessons/${lessonId}/commands`, {
          kind: "question.submit", commandId: cid(), questionId: id, questionVersion: version, answer: value,
        });
        expect(submitted.status, submitted.text).toBe(200);
        expect(submitted.json().result.attempt.result.correct).toBe(true);
      };
      await answer(lesson, "1");
      const projected = await plan(h, owner.id);
      expect(projected.reviews[0]).toMatchObject({ due: tomorrow, status: "upcoming", reservation: { date: tomorrow, minutes: 10 } });
      expect(projected.availableMinutes).toBe(80);
      expect(projected.items[1]?.date).toBe(deadline);
      const borrower = await plan(h, borrowerId);
      expect(borrower.items[0]?.sharedWith).toEqual({
        goalId: owner.id, goalTitle: owner.title, activityId: paging.id, date: deadline,
      });
      expect(borrower).toMatchObject({ availableMinutes: 25, reviewReservedMinutes: 10 });
      const exportMilestone = async (date: string | null) => {
        const legacy = await h.get(`${study}/${borrowerId}/export?schedule=fixed`);
        expect(legacy.status, legacy.text).toBe(200);
        expect(legacy.json()).toMatchObject({ version: 1, timeline: { kind: "fixed", dates: { "shared-paging": date } } });
        const exported = await h.post(`${study}/${borrowerId}/export`, {
          schedule: "fixed", activityIds: ["shared-paging"], milestoneIds: ["shared-paging"], promptIds: [], guidance: false,
        });
        expect(exported.status, exported.text).toBe(200);
        expect(exported.json()).toMatchObject({
          milestoneIds: ["shared-paging"], timeline: { kind: "fixed", dates: { "shared-paging": date } },
        });
        expect(exported.text).not.toMatch(/reviewReservedMinutes|reservation|attemptId|lessonId/);
      };
      await exportMilestone(deadline);
      const refit = await h.post(commands, {
        kind: "study.edit", commandId: cid(), goalId: owner.id, expectedRevision: projected.revision,
        timing: { deadline, timezone: "UTC", availability },
      });
      expect(refit.status, refit.text).toBe(200);
      expect((await plan(h, owner.id)).items[1]?.date).toBe(deadline);
      const narrowed = await h.post(commands, {
        kind: "study.edit", commandId: cid(), goalId: borrowerId, expectedRevision: borrower.revision,
        timing: { deadline: tomorrow, timezone: "UTC", availability },
      });
      expect(narrowed.status, narrowed.text).toBe(200);
      const shortPlan = await plan(h, borrowerId);
      expect(shortPlan.items[0]?.sharedWith).toMatchObject({ goalId: owner.id, activityId: paging.id, date: null });
      expect(assessmentReadiness(shortPlan)).toMatchObject({ judgment: "Beyond capacity", remainingMinutes: 0 });
      await exportMilestone(null);
      expect(await start(h, borrowerId, "shared-paging")).toBe(await start(h, owner.id, paging.id));

      vi.setSystemTime(new Date(`${tomorrow}T12:00:00Z`));
      await h.signIn();
      const review = await h.post(commands, {
        kind: "study.review", commandId: cid(), goalId: owner.id, activityId: "retries", step: 0,
      });
      expect(review.status, review.text).toBe(200);
      const reviewId = review.json().result.sessionLessonId;
      await h.waitSettled(reviewId);
      await answer(reviewId, "7");
      const released = await plan(h, owner.id);
      expect(released.reviews.find(({ step }) => step === 0)).toMatchObject({ status: "completed" });
      expect(released.reviewReservedMinutes).toBeUndefined();
      expect(released.items[1]?.date).toBe(tomorrow);
      expect((await plan(h, borrowerId)).items[0]?.sharedWith?.date).toBe(tomorrow);
      await exportMilestone(tomorrow);
    } finally {
      vi.useRealTimers();
    }
  });

  it("starts a single diagnostic and uses versioned attempts, hints, and corrections as skill evidence", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const goal = await ready(h);
    const id = cid();
    const first = await start(h, goal.id, undefined, id);
    expect(await start(h, goal.id, undefined, id)).toBe(first);
    expect(await start(h, goal.id)).toBe(first);
    const started = await h.waitSettled(first);
    expect(started.turns).toHaveLength(1);
    expect(started.messages.at(-1)?.text).toContain("saved.\n\nYou submit");
    const questions = (await h.get(`/api/v1/lessons/${first}/questions`)).json().questions;
    expect(questions.map(({ question }: { question: { skill: { id: string } } }) => question.skill.id))
      .toEqual(goal.items.slice(0, 2).map(({ skillId }) => skillId));
    const q = questions[0].question;
    expect(q.criteria.kind).toBe("numeric");
    const endpoint = `/api/v1/lessons/${first}/commands`;
    expect((await h.post(endpoint, { commandId: cid(), kind: "question.record", questionId: q.id,
      questionVersion: q.version, evidence: { kind: "hint" } })).status).toBe(200);
    const submitted = await h.post(endpoint, {
      commandId: cid(), kind: "question.submit", questionId: q.id, questionVersion: q.version, answer: "1",
    });
    expect(submitted.status, submitted.text).toBe(200);
    const attempt = submitted.json().result.attempt;
    expect(attempt.assistance).toEqual([expect.objectContaining({ kind: "hint" })]);
    expect((await plan(h, goal.id)).items[0]?.evidence).toEqual({ status: "with_help", lessonId: first, attemptId: attempt.id });
    expect((await h.get(`/api/v1/lessons/${first}/attempts/${attempt.id}`)).json().attempt).toEqual(attempt);
    expect((await h.post(endpoint, {
      commandId: cid(), kind: "question.record", questionId: q.id, questionVersion: q.version,
      evidence: { kind: "correction", attemptId: attempt.id, text: "I guessed.", interpretation: "unknown" },
    })).status).toBe(200);
    expect((await plan(h, goal.id)).items[0]?.evidence.status).toBe("unknown");
    await h.send(first, "Can you explain my attempt?");
    await h.waitSettled(first);
    const observations = (await h.get(`/api/v1/lessons/${first}/observations`)).json().observations;
    expect(observations.some((o: { evidence: { ref: { id: string } }[] }) => o.evidence.some((e) => e.ref.id === attempt.id))).toBe(true);
    const another = await ready(h, target({ title: "Another backend interview" }));
    const later = await start(h, another.id);
    expect((await h.waitSettled(later)).turns[0]?.status).toBe("completed");
    const otherQuestions = (await h.get(`/api/v1/lessons/${later}/questions`)).json().questions;
    expect(otherQuestions[0].question.id).not.toBe(q.id);
    expect(otherQuestions[0].question.skill.id).toBe(q.skill.id);
  });

  it("reports classroom help only on submissions after the cited independent attempt", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const goal = await ready(h);
    const practice = await start(h, goal.id, "retries");
    const diagnostic = await start(h, goal.id);
    await h.waitSettled(practice);
    await h.waitSettled(diagnostic);
    const questionCommand = async (lessonId: string) => {
      const path = `/api/v1/lessons/${lessonId}`;
      const { question } = (await h.get(`${path}/questions`)).json().questions[0];
      return async (command: Record<string, unknown>) => {
        const response = await h.post(`${path}/commands`, {
          commandId: cid(), questionId: question.id, questionVersion: question.version, ...command,
        });
        expect(response.status, response.text).toBe(200);
        return response.json().result;
      };
    };
    const practiceCommand = await questionCommand(practice);
    const diagnosticCommand = await questionCommand(diagnostic);
    await practiceCommand({ kind: "question.record", evidence: { kind: "hint" } });
    await practiceCommand({ kind: "question.submit", answer: "3" });
    const { attempt: independent } = await diagnosticCommand({ kind: "question.submit", answer: "1" });
    await practiceCommand({ kind: "question.record", evidence: { kind: "reveal" } });
    expect((await plan(h, goal.id)).items[0]?.subsequentHelp).toBeUndefined();

    const { attempt: later } = await practiceCommand({ kind: "question.submit", answer: "2" });
    const [tested, untested] = (await plan(h, goal.id)).items;
    expect(tested?.evidence).toEqual({ status: "independent", lessonId: diagnostic, attemptId: independent.id });
    expect(tested?.subsequentHelp).toEqual([{ lessonId: practice, attemptId: later.id, assistance: ["hint", "feedback", "reveal"] }]);
    const submission = await h.get(`/api/v1/lessons/${practice}/attempts/${later.id}`);
    expect(submission.json().attempt).toEqual(later);
    expect(untested?.evidence.status).toBe("unknown");
    expect(untested?.subsequentHelp).toBeUndefined();
  });

  it("refits a changed duration without moving overdue work", async () => {
    const now = new Date();
    vi.setSystemTime(new Date(now.getTime() - 86_400_000));
    try {
      const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
      const today = studyDate("UTC", now);
      const original = await ready(h, target({ deadline: today, availability: Array(7).fill(30) }));
      expect(original.items.map(({ date }) => date)).toEqual([original.today, today, null, null]);
      vi.setSystemTime(now);
      const response = await h.post(commands, {
        kind: "study.edit", commandId: cid(), goalId: original.id, expectedRevision: original.revision,
        activity: { id: "limits", minutes: 5 },
      });
      expect(response.status, response.text).toBe(200);
      const changed = await plan(h, original.id);
      expect(changed.items.map(({ date, minutes }) => [date, minutes])).toEqual([
        [original.today, 30], [today, 25], [today, 5], [null, 45],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finishes only the linked diagnostic and retains the existing attempt", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const goal = await ready(h);
    const lessonId = await start(h, goal.id);
    const practiceId = await start(h, goal.id, "retries");
    await h.waitSettled(lessonId);
    const path = `/api/v1/lessons/${lessonId}`;
    const [{ question: first }, { question: second }] = (await h.get(`${path}/questions`)).json().questions;
    const submit = (question: typeof first, answer: string) => h.post(`${path}/commands`, {
      kind: "question.submit", commandId: cid(), questionId: question.id, questionVersion: question.version, answer,
    });
    const submitted = await submit(first, "1");
    expect(submitted.status, submitted.text).toBe(200);
    const attemptId = submitted.json().result.attempt.id;
    const finish = { commandId: cid(), kind: "study.finish_diagnostic", goalId: goal.id, lessonId };
    expect((await h.post(commands, { ...finish, lessonId: practiceId })).status).toBe(404);

    const before = await plan(h, goal.id);
    const completed = await h.post(commands, finish);
    expect(completed.status, completed.text).toBe(200);
    const result = completed.json().result;
    expect(result).toMatchObject({ revision: before.revision + 1, diagnosticFinishedAt: expect.any(String) });
    expect((await h.post(commands, finish)).json()).toEqual(completed.json());
    expect((await h.post(commands, { ...finish, commandId: cid() })).json().result).toEqual(result);
    expect(await start(h, goal.id)).toBe(lessonId);
    const late = await submit(second, "3");
    expect(late.status, late.text).toBe(409);
    const after = await plan(h, goal.id);
    expect(after.diagnosticFinishedAt).toBe(result.diagnosticFinishedAt);
    expect(after.items[0]?.evidence).toEqual({ status: "independent", lessonId, attemptId });
    expect(after.items[1]?.evidence).toEqual({ status: "unknown", lessonId: null, attemptId: null });
    const snapshot = (await h.get(`${path}/snapshot`)).json();
    expectValid(lessonSnapshot, snapshot);
    expect(snapshot.diagnostic).toEqual({ goalId: goal.id, finishedAt: result.diagnosticFinishedAt });
    const ws = await h.connect();
    try {
      const frames = await ws.subscribe(lessonId, 0);
      frames.forEach((frame) => expectValid(serverFrame, frame));
      expect(frames.flatMap((frame) => frame.kind === "event" && frame.event.type === "study.diagnostic_finished"
        ? [frame.event.result] : [])).toEqual([snapshot.diagnostic]);
    } finally {
      await ws.close();
    }
  });

  it("lets the tutor review a written answer submitted before the diagnostic finished", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const goal = await ready(h);
    const lessonId = await start(h, goal.id);
    await h.waitSettled(lessonId);
    const path = `/api/v1/lessons/${lessonId}`;
    const [, { question: second }] = (await h.get(`${path}/questions`)).json().questions;
    const tutor = { author: "tutor" as const, turnId: String(h.host.db.get("SELECT id FROM turns WHERE lesson_id = ?", lessonId)?.id) };
    h.host.questions.apply(lessonId, {
      kind: "question.open", commandId: cid(), questionId: "written", prompt: "Explain cursor pagination.",
      criteria: { kind: "open_text", rubric: "Mentions an opaque cursor." }, skill: second.skill,
    }, tutor);
    const submitted = await h.post(`${path}/commands`, {
      kind: "question.submit", commandId: cid(), questionId: "written", questionVersion: 1, answer: "Return an opaque cursor.",
    });
    expect(submitted.status, submitted.text).toBe(200);
    const attemptId = submitted.json().result.attempt.id;
    expect((await h.post(commands, { commandId: cid(), kind: "study.finish_diagnostic", goalId: goal.id, lessonId })).status).toBe(200);
    expect((await plan(h, goal.id)).items[1]?.evidence).toEqual({ status: "unknown", lessonId: null, attemptId: null });

    const record = (evidence: EvidenceInput) => h.host.questions.apply(lessonId,
      { kind: "question.record", commandId: cid(), questionId: "written", evidence }, tutor);
    expect(() => record({ kind: "thought", text: "A late note." })).toThrow("This diagnostic is finished.");
    record({ kind: "correction", attemptId, text: "Clear explanation.", interpretation: "independent" });
    expect((await plan(h, goal.id)).items[1]?.evidence).toEqual({ status: "independent", lessonId, attemptId });
  });

  it("starts practice immediately from due work, tracks completion, and leaves overflow visible", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const goal = await ready(h);
    const active = (await h.get(study)).json().active as StudyPlan;
    expect(active.id).toBe(goal.id);
    expect(dueStudyItems(active).map(({ id }) => id)).toEqual(["retries", "paging"]);
    expect(dueStudyItems({ ...active, today: "9999-12-31" }).map(({ id }) => id)).toEqual(["retries", "paging"]);
    const practice = await start(h, goal.id, "retries");
    await h.waitSettled(practice);
    expect((await plan(h, goal.id)).diagnosticLessonId).toBeNull();
    const { question } = (await h.get(`/api/v1/lessons/${practice}/questions`)).json().questions[0];
    expect(question.skill.id).toBe("backend.idempotency");
    const r = await h.post(`/api/v1/lessons/${practice}/commands`, {
      commandId: cid(), kind: "question.submit", questionId: question.id, questionVersion: question.version, answer: "2",
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json().result.attempt.result.correct).toBe(true);
    const updated = await plan(h, goal.id);
    expect(updated.items[0]).toMatchObject({ completed: true, lessonId: practice, evidence: { status: "independent" } });
    expect(dueStudyItems(updated).map(({ id }) => id)).toEqual(["paging"]);
    const refit = await h.post(commands, { kind: "study.edit", commandId: cid(), goalId: goal.id,
      expectedRevision: updated.revision, timing: { deadline: goal.deadline, timezone: goal.timezone,
        availability: Array(7).fill(updated.items[0]!.minutes) } });
    expect(refit.status).toBe(200);
    expect((await plan(h, goal.id)).items.map((item) => item.date)).toEqual([goal.today, null, null, null]);
    const early = await start(h, goal.id, "integration");
    await h.waitSettled(early);
    expect((await plan(h, goal.id)).items.at(-1)).toMatchObject({ date: null, lessonId: early, completed: false });
  });

  it("schedules overdue and upcoming reviews from graded work and advances only on fresh independent evidence", async () => {
    const today = new Date();
    vi.setSystemTime(new Date(today.getTime() - 2 * 86_400_000));
    const dir = tempDir();
    try {
      const h = await startHost(dir, { tutor: new DemoAdapter(0) });
      const goal = await ready(h);
      const practice = await start(h, goal.id, "retries");
      await h.waitSettled(practice);
      const questions = async (lessonId: string) => (await h.get(`/api/v1/lessons/${lessonId}/questions`)).json().questions;
      const first = (await questions(practice))[0].question;
      const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#ffffff" } }).png().toBuffer();
      const { hash } = await new AssetStore(h.host.db, dir).import(bytes);
      const sendPhoto = async (lessonId: string, question: { id: string; version: number }) => {
        const response = await h.post(`/api/v1/lessons/${lessonId}/commands`, {
          commandId: cid(), kind: "message.send", text: "",
          attachments: [{ hash, name: "Working.png", source: "web" }],
          photoAnswer: { questionId: question.id, questionVersion: question.version },
        });
        expect(response.status, response.text).toBe(200);
        expect(response.json().result.attempt.result.status).toBe("ungraded");
        await h.waitSettled(lessonId);
      };
      const sendAnswer = (lessonId: string, question: { id: string; version: number }, answer: string) =>
        h.post(`/api/v1/lessons/${lessonId}/commands`, {
          commandId: cid(), kind: "question.submit", questionId: question.id, questionVersion: question.version, answer,
        });
      const time = await h.request("PUT", `/api/v1/lessons/${practice}/study-time`, {
        headers: { origin: h.origin }, body: { kind: "correct", client: "test", minutes: 41, expectedRevision: 0 },
      });
      expect(time.status).toBe(200);
      await sendPhoto(practice, first);
      expect(await plan(h, goal.id)).toMatchObject({
        activeStudyMs: 41 * 60_000, reviews: [], items: [expect.objectContaining({ evidence: { status: "unknown", lessonId: null, attemptId: null } }),
          ...goal.items.slice(1)],
      });
      expect((await h.get(`/api/v1/lessons/${practice}/cards`)).json().cards).toEqual([]);
      expect((await sendAnswer(practice, first, "3")).status).toBe(200);
      expect((await sendAnswer(practice, first, "2")).status).toBe(200);
      const measured = await plan(h, goal.id);
      expect(measured.items[0]?.evidence.status).toBe("with_help");
      expect(measured.reviews).toEqual([expect.objectContaining({ activityId: "retries", status: "upcoming", step: 0 })]);
      const open = { kind: "study.review", goalId: goal.id, activityId: "retries", step: 0, commandId: cid() };
      expect((await h.post(commands, open)).status).toBe(409);
      vi.setSystemTime(today);
      await h.signIn();
      expect((await plan(h, goal.id)).reviews[0]?.status).toBe("overdue");
      const startReview = await h.post(commands, open);
      expect(startReview.status, startReview.text).toBe(200);
      expect((await h.post(commands, open)).json()).toEqual(startReview.json());
      const review = startReview.json().result.sessionLessonId;
      expect((await h.post(commands, { ...open, commandId: cid() })).json().result.sessionLessonId).toBe(review);
      await h.waitSettled(review);
      const prompt = (await questions(review))[0].question;
      expect(prompt.prompt).not.toBe(first.prompt);
      for (let i = 0; i < 12; i++) {
        h.host.db.run(
          `INSERT INTO questions (id, version, lesson_id, kind, prompt, criteria_json, author, sequence, created_at, skill_id)
           SELECT ?, version, lesson_id, kind, ?, criteria_json, author, sequence, ?, skill_id FROM questions WHERE id = ?`,
          cid(), `Newer practice problem ${i}`, today.toISOString(), first.id,
        );
      }
      const reviewMessage = h.host.db.get("SELECT message_id FROM study_review_turns WHERE lesson_id = ?", review)!;
      expect(() => h.host.turns.study!.validateReviewQuestion(review, String(reviewMessage.message_id), {
        kind: "question.open", commandId: cid(), questionId: prompt.id, prompt: first.prompt,
        skill: first.skill, criteria: { kind: "numeric", value: 2, tolerance: 0 },
      })).toThrow(/fresh problem/);
      expect((await h.post(`/api/v1/lessons/${review}/commands`, {
        commandId: cid(), kind: "question.record", questionId: prompt.id, questionVersion: prompt.version, evidence: { kind: "hint" },
      })).status).toBe(200);
      expect((await sendAnswer(review, prompt, "7")).json().result.attempt.result.correct).toBe(true);
      expect((await plan(h, goal.id)).reviews).toEqual([expect.objectContaining({
        status: "overdue", needsFresh: true, attemptId: null,
      })]);
      const fresh = { ...open, commandId: cid(), fresh: true };
      const retried = await h.post(commands, fresh);
      expect(retried.status, retried.text).toBe(200);
      expect((await h.post(commands, fresh)).json()).toEqual(retried.json());
      await h.waitSettled(review);
      const exercise = (await questions(review))[1].question;
      expect(exercise.id).not.toBe(prompt.id);
      await sendPhoto(review, exercise);
      expect((await plan(h, goal.id)).reviews).toEqual([expect.objectContaining({
        status: "overdue", needsFresh: false, attemptId: null,
      })]);
      const answer = await sendAnswer(review, exercise, "9");
      expect(answer.json().result.attempt).toMatchObject({ result: { correct: true }, assistance: [] });
      const updated = await plan(h, goal.id);
      expect(updated.reviews).toEqual([
        expect.objectContaining({ step: 1, due: nextReviewDate(updated.today, { amount: 1, unit: "weeks" }), status: "upcoming" }),
        expect.objectContaining({ step: 0, status: "completed", attemptId: answer.json().result.attempt.id }),
      ]);
      const intervals = { kind: "study.review_intervals", goalId: goal.id, expectedRevision: updated.revision, commandId: cid(),
        intervals: [{ amount: 1, unit: "days" }, { amount: 1, unit: "months" }] };
      const configured = await h.post(commands, intervals);
      expect(configured.status, configured.text).toBe(200);
      expect((await h.post(commands, { ...intervals, commandId: cid() })).status).toBe(409);
      await h.stop();
      const reopened = await startHost(dir);
      const saved = await plan(reopened, goal.id);
      expect(saved).toMatchObject({ activeStudyMs: 41 * 60_000, reviewIntervals: intervals.intervals });
      expect(saved.reviews).toEqual([
        expect.objectContaining({ step: 1, due: nextReviewDate(saved.today, { amount: 1, unit: "months" }), status: "upcoming" }),
        updated.reviews[1],
      ]);
      expect(saved.items[0]?.evidence).toEqual({ status: "independent", lessonId: review, attemptId: answer.json().result.attempt.id });
    } finally {
      vi.useRealTimers();
    }
  });

  it("adds intervals as local calendar dates and clamps calendar months", () => {
    expect(nextReviewDate("2024-01-31", { amount: 1, unit: "months" })).toBe("2024-02-29");
    expect(nextReviewDate("2025-01-31", { amount: 1, unit: "months" })).toBe("2025-02-28");
    expect(nextReviewDate("2026-10-31", { amount: 2, unit: "days" })).toBe("2026-11-02");
    expect(nextReviewDate("2026-10-31", { amount: 2, unit: "weeks" })).toBe("2026-11-14");
  });

  it("archives the active goal and preserves its sources, classroom, questions and attempts", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const previous = await ready(h, target({ title: "Engineering manager interview", description: "Behavioral interview" }));
    const goal = await ready(h);
    const lesson = await start(h, goal.id, "paging");
    await h.waitSettled(lesson);
    const entry = (await h.get(`/api/v1/lessons/${lesson}/questions`)).json().questions[0];
    const submitted = await h.post(`/api/v1/lessons/${lesson}/commands`, {
      commandId: cid(), kind: "question.submit", questionId: entry.question.id, questionVersion: entry.question.version, answer: "5",
    });
    expect(submitted.json().result.attempt.result.correct).toBe(true);
    const current = await plan(h, goal.id);
    expect((await h.get(study)).json().active.id).toBe(goal.id);
    const archive = { commandId: cid(), kind: "study.archive", goalId: goal.id, expectedRevision: current.revision };
    const archived = await h.post(commands, archive);
    expect(archived.status).toBe(200);
    expect((await h.post(commands, archive)).json()).toEqual(archived.json());
    const library = (await h.get(study)).json();
    expect(library.active.id).toBe(previous.id);
    expect(library.goals.find((g: { id: string }) => g.id === goal.id).archivedAt).toBeTruthy();
    const saved = await plan(h, goal.id);
    expect(saved.proposal).toEqual(goal.proposal);
    expect(saved.items.find(({ id }) => id === "paging")?.lessonId).toBe(lesson);
    expect(dueStudyItems(saved)).toEqual([]);
    const title = (await h.snapshot(lesson)).lesson.title;
    const hits = (await h.get(`/api/v1/search?q=${encodeURIComponent(title)}&filter=lessons`)).json().results;
    expect(hits).toEqual(expect.arrayContaining([expect.objectContaining({ location: { kind: "lesson", lessonId: lesson } })]));
    expect((await h.snapshot(lesson)).turns[0]?.status).toBe("completed");
    expect((await h.get(`/api/v1/lessons/${lesson}/questions`)).json().questions[0].attempts[0].id)
      .toBe(submitted.json().result.attempt.id);
    expect((await h.post(commands, { commandId: cid(), kind: "study.start", goalId: goal.id })).status).toBe(409);
  });

  it("keeps practice, explorations, retries and saved cards accessible after deleting their goal", async () => {
    const tutor = new DemoAdapter(0);
    const h = await startHost(tempDir(), { tutor });
    const goal = await ready(h);
    const lesson = await start(h, goal.id, "retries");
    const started = await h.waitSettled(lesson);
    const path = `/api/v1/lessons/${lesson}`;
    const question = (await h.get(path + "/questions")).json().questions[0].question;
    const submitted = await h.post(path + "/commands", {
      commandId: cid(), kind: "question.submit", questionId: question.id, questionVersion: question.version, answer: "999",
    });
    expect(submitted.status, submitted.text).toBe(200);
    const attempt = submitted.json().result.attempt;
    expect(attempt.result.correct).toBe(false);
    const saved = await h.post(path + "/commands", { commandId: cid(), kind: "card.save", questionId: question.id });
    expect(saved.status, saved.text).toBe(200);
    const cardId = saved.json().result.card.id;
    const branch = await h.post(path + "/explorations", {
      commandId: cid(), kind: "exploration.start", messageId: started.messages.at(-1)!.id,
    });
    expect(branch.status, branch.text).toBe(200);
    const branchId = branch.json().result.lessonId;
    expect((await h.get(path + "/explorations")).json().pending).toMatchObject({ goalId: goal.id, activityId: "retries" });

    const send = vi.spyOn(tutor, "send");
    send.mockImplementationOnce((_prompt, sink) => sink.cancelled());
    const interrupted = await start(h, goal.id, "paging");
    const stopped = (await h.waitSettled(interrupted)).turns[0]!;
    expect(stopped.status).toBe("interrupted");

    const settings = (await h.get("/api/v1/settings")).json();
    const deleted = await h.post("/api/v1/settings/commands", {
      commandId: cid(), expectedSequence: settings.sequence, kind: "learning.goal_delete", id: goal.id,
      revision: (await plan(h, goal.id)).revision,
    });
    expect(deleted.status, deleted.text).toBe(200);
    expect((await h.get(study)).json()).toEqual({ active: null, goals: [] });
    expect((await h.get(`${study}/${goal.id}`)).status).toBe(404);
    expect((await h.post(commands, { commandId: cid(), kind: "study.start", goalId: goal.id })).status).toBe(404);
    const learning = (await h.get("/api/v1/settings")).json().learning;
    expect(learning.goals).toEqual([]);
    expect(learning.time).toContainEqual(expect.objectContaining({ lessonId: lesson, goalId: null }));

    expect((await h.get(path + "/explorations")).json()).toMatchObject({ pending: null, branches: [{ lessonId: branchId }] });
    const explored = await h.get(`/api/v1/lessons/${branchId}/explorations`);
    expect(explored.status, explored.text).toBe(200);
    expect(explored.json()).toMatchObject({ pending: null, origin: { parentId: lesson } });
    const browsed = await h.get(path + "/questions");
    expect(browsed.status, browsed.text).toBe(200);
    expect(browsed.json().questions[0].attempts).toEqual([attempt]);

    const retry = await h.post(`/api/v1/lessons/${interrupted}/commands`, {
      commandId: cid(), kind: "turn.retry", turnId: stopped.id,
    });
    expect(retry.status, retry.text).toBe(200);
    expect((await h.waitSettled(interrupted)).turns.at(-1)?.status).toBe("completed");
    expect(send.mock.calls.at(-1)?.[0].study).toMatchObject({ kind: "practice", activity: { id: "paging" } });

    const picked = await h.get(`/api/v1/practice?goalId=${goal.id}`);
    expect(picked.status, picked.text).toBe(409);
    expect(picked.json().error.code).toBe("goal_archived");
    const offline = await h.get("/api/v1/practice?goal=retries");
    expect(offline.status, offline.text).toBe(200);
    expect(offline.json().cards).toContainEqual(expect.objectContaining({ cardId }));
  });

  it("authorizes reads and writes and allows a native bearer to view the plan and start the diagnostic", async () => {
    const h = await startHost(tempDir(), { tutor: new DemoAdapter(0), signedIn: false });
    expect((await h.get(study)).status).toBe(401);
    expect((await h.post(commands, { commandId: cid(), kind: "study.create", target: target() })).status).toBe(401);
    await h.signIn();
    const goal = await ready(h);
    const launch = h.host.auth.issueBootstrap("native");
    const native = await h.request("POST", "/api/v1/auth/native", { headers: { authorization: `Bearer ${launch}` } });
    expect(native.status).toBe(200);
    const api = createHostApi({ baseUrl: h.origin, credentials: "omit", headers: () => ({
      authorization: `Bearer ${native.json().token}`,
    }) });
    expect((await api.studyLibrary()).active?.id).toBe(goal.id);
    const receipt = await api.studyCommand({ commandId: cid(), kind: "study.start", goalId: goal.id });
    const lessonId = receipt.result.sessionLessonId!;
    await h.waitSettled(lessonId);
    expect((await api.questions(lessonId)).questions[0]?.question.prompt).toContain("idempotency key");
  });

  it("validates dates, timezone and availability and rejects proposals outside designated research turns", async () => {
    const fake = new FakeAdapter({ auto: false });
    const h = await startHost(tempDir(), { tutor: fake });
    for (const input of [
      target({ deadline: "2026-02-30" }), target({ deadline: "2020-02-29" }), target({ timezone: "Unknown/Timezone" }),
      target({ availability: [30, 30] }), target({ availability: Array(7).fill(-1) }),
    ]) {
      expect((await h.post(commands, { commandId: cid(), kind: "study.create", target: input })).status).toBe(400);
    }
    const unrelated = await h.createLesson();
    const posted = await h.send(unrelated, "Call propose_study_plan");
    const sink = await vi.waitFor(() => {
      const result = fake.sinks.get(posted.json().result.turnId);
      expect(result).toBeDefined();
      return result!;
    });
    expect(sink.tool!({ actionId: "outside", name: "propose_study_plan", args: {} })).toMatchObject({ ok: false });
    expect((await h.get(study)).json().goals).toEqual([]);
  });

  it("supports retry after a tutor omits a proposal and rejects unsafe links and invalid dates atomically", async () => {
    const fake = new FakeAdapter({ auto: false });
    const h = await startHost(tempDir(), { tutor: fake });
    const goalId = await create(h);
    const first = (await h.snapshot(goalId)).turns[0]!.id;
    expect((await plan(h, goalId)).research).toBe("working");
    await vi.waitFor(() => expect(fake.sinks.has(first)).toBe(true));
    fake.release(first);
    expect((await plan(h, goalId)).research).toBe("retry");
    const retry = await h.post(commands, { commandId: cid(), kind: "study.research", goalId });
    expect(retry.status).toBe(200);
    const turn = (await h.snapshot(goalId)).turns.find((t) => t.status === "streaming")!;
    await vi.waitFor(() => expect(fake.sinks.has(turn.id)).toBe(true));
    const sink = fake.sinks.get(turn.id)!;
    const activity = { id: "api", title: "API drill", description: "Trace a retry.", minutes: 20, skillId: "api.retry", sourceIndexes: [0] };
    const args = { summary: "A role-specific drill.", activities: [activity], sources: [
      { title: "API reference", kind: "official", url: "javascript:alert(1)" },
    ] };
    expect(sink.tool!({ actionId: "unsafe", name: "propose_study_plan", args })).toMatchObject({ ok: false, code: "bad_request" });
    expect((await plan(h, goalId)).proposal).toBeNull();

    args.sources[0]!.url = "https://example.com/guide";
    const unknownConcept = { ...args, activities: [{ ...activity, conceptId: "999999" }] };
    expect(sink.tool!({ actionId: "unknown-concept", name: "propose_study_plan", args: unknownConcept }))
      .toMatchObject({ ok: false, code: "bad_request", message: expect.stringContaining("existing library concept") });
    for (const [field, value] of [
      ["publishedOn", "2025-02-29"], ["updatedOn", "2025-03"], ["accessedOn", "2025-03-12T00:00:00Z"],
    ] as const) {
      const invalid = { ...args, sources: [{ ...args.sources[0], [field]: value }] };
      expect(sink.tool!({ actionId: `invalid-${field}`, name: "propose_study_plan", args: invalid }))
        .toMatchObject({ ok: false, code: "bad_request", message: expect.stringContaining(field) });
    }
    const dependent = { ...activity, id: "practice", prerequisiteIds: [activity.id] };
    const circular = { ...args, activities: [dependent, { ...activity, prerequisiteIds: [dependent.id] }] };
    expect(sink.tool!({ actionId: "cycle", name: "propose_study_plan", args: circular }))
      .toMatchObject({ ok: false, code: "bad_request", message: expect.stringContaining("cycle") });
    expect((await plan(h, goalId)).proposal).toBeNull();
    args.activities = [dependent, activity];
    const call = { actionId: "good", name: "propose_study_plan", args };
    expect(sink.tool!(call)).toEqual({ ok: true, value: args });
    const proposed = await plan(h, goalId);
    expect(proposed.items.map(({ id, date }) => [id, date])).toEqual([["practice", null], ["api", proposed.today]]);
    expect(sink.tool!(call)).toEqual({ ok: true, value: args });
    expect((await plan(h, goalId)).revision).toBe(proposed.revision);
    expect(sink.tool!({ ...call, actionId: "second" })).toMatchObject({ ok: false, code: "study_not_ready" });
  });

  it("returns a goal receipt while the provider is slow and stops only its current research turn", async () => {
    const fake = new FakeAdapter({ auto: false });
    const h = await startHost(tempDir(), { tutor: fake });
    const command = { commandId: cid(), kind: "study.create", target: target() };
    const receipt = (await h.post(commands, command)).json();
    const { goalId } = receipt.result;
    expect((await h.post(commands, command)).json()).toEqual(receipt);
    const working = await plan(h, goalId);
    const turnId = working.researchTurnId!;
    expect(working).toMatchObject({ research: "working", researchTurnId: expect.any(String), proposal: null });
    expect((await h.get(study)).json().active).toEqual(working);
    await vi.waitFor(() => expect(fake.held.has(turnId)).toBe(true));
    expect(fake.count("thread.send")).toBe(1);
    expect(fake.calls).toContainEqual(["thread.open", expect.objectContaining({ lessonId: goalId, role: "classroom" })]);

    const reply = await h.post(`/api/v1/lessons/${goalId}/commands`, { commandId: cid(), kind: "turn.cancel", turnId });
    expect(reply.status, reply.text).toBe(200);
    expect(fake.count("thread.cancel")).toBe(1);
    expect(fake.sinks.get(turnId)!.tool!({ name: "propose_study_plan", actionId: "late-plan", args: {} }))
      .toMatchObject({ ok: false, code: "turn_ended" });
    fake.release(turnId);
    const stopped = await plan(h, goalId);
    expect(stopped).toMatchObject({ research: "retry", researchError: "This research attempt was stopped.", proposal: null });
    expect(stopped.researchTurnId).toBeUndefined();
  });

  it("retains a goal after provider failure and starts one retry for that revision", async () => {
    const fake = new FakeAdapter({ auto: false });
    const h = await startHost(tempDir(), { tutor: fake });
    const goalId = await create(h);
    const { researchTurnId } = await plan(h, goalId);
    await vi.waitFor(() => expect(fake.sinks.has(researchTurnId!)).toBe(true));
    fake.sinks.get(researchTurnId!)!.error({
      code: "provider_auth", message: "Sign in to your provider on this Mac.", recoverable: true, recovery: "sign_in",
    });
    await h.waitSettled(goalId);
    const failed = await plan(h, goalId);
    expect(failed).toMatchObject({
      research: "retry", proposal: null, researchError: "Sign in to your provider on this Mac.", researchRecovery: "sign_in",
    });
    expect(failed.researchTurnId).toBeUndefined();

    const retry = { commandId: cid(), kind: "study.research", goalId, expectedRevision: failed.revision };
    const receipt = await h.post(commands, retry);
    expect(receipt.status, receipt.text).toBe(200);
    expect((await h.post(commands, retry)).json()).toEqual(receipt.json());
    expect((await h.post(commands, { ...retry, commandId: cid() })).status).toBe(409);
    expect(await plan(h, goalId)).toMatchObject({ research: "working", researchError: null });
    expect((await h.snapshot(goalId)).turns).toHaveLength(2);
  });

  it("offers research retry in a restored library while the original turn stays live", async () => {
    const original = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
    const goalId = await create(original);
    const path = join(tempDir(), "Study goals.learntbackup");
    const backup = await savePersonalBackup(original.host.settings, path);
    const copy = await openPersonalBackup(original.host.settings, path, backup.fingerprint);
    const restored = await startHost(copy.dataDir!, { tutor: new DemoAdapter(0) });
    expect(await plan(original, goalId)).toMatchObject({ research: "working" });
    const interrupted = await plan(restored, goalId);
    expect(interrupted).toMatchObject({ research: "retry", researchError: "Research was interrupted before the tutor saved a plan." });
    expect(interrupted.researchTurnId).toBeUndefined();
    const retry = await restored.post(commands, { commandId: cid(), kind: "study.research", goalId, expectedRevision: interrupted.revision });
    expect(retry.status, retry.text).toBe(200);
    await restored.waitSettled(goalId);
    expect(await plan(restored, goalId)).toMatchObject({ research: "ready", proposal: expect.any(Object) });
    expect(await plan(original, goalId)).toMatchObject({ research: "working", proposal: null });
  });

  it("adds study tables to a 0012 library without rewriting lessons or evidence", () => {
    const db = new Database(join(tempDir(), "upgrade.sqlite3"));
    try {
      db.migrate(MIGRATIONS.slice(0, 12));
      db.run("INSERT INTO lessons (id, title, created_at, updated_at) VALUES ('existing', 'Existing lesson', 'a', 'a')");
      expect(db.migrate(MIGRATIONS.slice(0, 13))).toEqual(["0013_study_plans.sql"]);
      expect(db.get("SELECT title FROM lessons WHERE id = 'existing'")?.title).toBe("Existing lesson");
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
      expect(db.all("SELECT * FROM study_goals")).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe("shared focuses", () => {
  const settings = "/api/v1/settings";

  it("exports selected teaching material and installs both schedules with fresh history", async () => {
    const author = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const original = await ready(author, target({ availability: Array(7).fill(150) }));
    const practice = await start(author, original.id, "retries");
    await author.waitSettled(practice);
    const questions = `/api/v1/lessons/${practice}/questions`;
    const { question } = (await author.get(questions)).json().questions[0];
    const attempt = await author.post(`/api/v1/lessons/${practice}/commands`, {
      kind: "question.submit", commandId: cid(), questionId: question.id, questionVersion: question.version, answer: "2",
    });
    expect(attempt.json().result.attempt.result.correct).toBe(true);
    await author.send(practice, "Explain my attempt marked private-history.");
    await author.waitSettled(practice);
    expect((await author.get(`/api/v1/lessons/${practice}/observations`)).json().observations).not.toHaveLength(0);
    const prompt = { id: "coach", title: "Interview coach", text: "Let me reason first." };
    expect((await author.post(settings + "/commands", {
      kind: "prompt.save", commandId: cid(), expectedSequence: 0, ...prompt, text: "Old prompt version.",
    })).status).toBe(200);
    expect((await author.post(settings + "/commands", {
      kind: "prompt.save", commandId: cid(), expectedSequence: 1, ...prompt,
    })).status).toBe(200);
    expect((await author.post(settings + "/commands", {
      kind: "focus.set", commandId: cid(), expectedSequence: 2, id: `study:${original.id}`,
      promptId: prompt.id, override: "Ask for a worked example.",
    })).status).toBe(200);

    const path = `${study}/${original.id}/export`;
    const flexible = (await author.get(path)).json();
    expect(flexible).toEqual({
      format: "learnt.study-plan", version: 1,
      target: { title: original.title, description: original.description, timezone: original.timezone, deadline: original.deadline },
      proposal: original.proposal, timeline: { kind: "flexible" },
    });
    const fixed = (await author.get(path + "?schedule=fixed&prompt=true&guidance=true")).json();
    expect(fixed).toEqual({
      ...flexible,
      timeline: { kind: "fixed", dates: Object.fromEntries(original.items.map(({ id, date }) => [id, date])) },
      prompt: { title: prompt.title, text: prompt.text }, guidance: "Ask for a worked example.",
    });
    expect(JSON.stringify(fixed)).not.toMatch(/private-history|Old prompt version/);

    const dir = tempDir();
    const recipient = await startHost(dir, { tutor: new DemoAdapter(0) });
    const unsafe = { ...fixed, history: [attempt.json().result] };
    expect((await recipient.post(study + "/preview", unsafe)).status).toBe(400);
    expect((await recipient.post(commands, { kind: "study.import", commandId: cid(), share: unsafe })).status).toBe(400);
    expect((await recipient.post(study + "/preview", { ...fixed, timeline: { kind: "fixed", dates: {} } })).status).toBe(400);
    expect((await recipient.post(study + "/preview", fixed)).json()).toEqual(fixed);
    expect((await recipient.get(study)).json().goals).toEqual([]);

    const install = { kind: "study.import", commandId: cid(), share: fixed };
    const receipt = await recipient.post(commands, install);
    expect(receipt.status, receipt.text).toBe(200);
    const fixedId = receipt.json().result.goalId;
    expect((await recipient.post(commands, install)).json()).toEqual(receipt.json());
    expect((await recipient.get(study)).json().goals).toHaveLength(1);
    expect((await recipient.snapshot(fixedId)).messages).toEqual([]);
    expect((await recipient.snapshot(fixedId)).turns).toEqual([]);
    const fixedPlan = await plan(recipient, fixedId);
    expect(fixedPlan).toMatchObject({ sharedSchedule: "fixed", diagnosticLessonId: null, research: "ready" });
    expect(fixedPlan.items.map(({ date }) => date)).toEqual(original.items.map(({ date }) => date));
    for (const item of fixedPlan.items) {
      expect(item).toMatchObject({ completed: false, lessonId: null, evidence: { status: "unknown", attemptId: null } });
    }
    expect(recipient.host.db.all("SELECT * FROM observations")).toEqual([]);
    const importedPrompt = (await recipient.get(settings)).json().prompts.find(({ current }: { current: { title: string } }) =>
      current.title === prompt.title);
    expect(importedPrompt.id).not.toBe(prompt.id);
    expect(importedPrompt.history).toEqual([expect.objectContaining({ version: 1, text: prompt.text })]);

    const deadlineInstant = new Date(studyDate("UTC") + "T00:00:00Z");
    deadlineInstant.setUTCDate(deadlineInstant.getUTCDate() + 28);
    const deadline = deadlineInstant.toISOString().slice(0, 10);
    const availability = Array(7).fill(0);
    availability[deadlineInstant.getUTCDay()] = 45;
    const timing = { deadline, timezone: "UTC", availability };
    expect((await recipient.post(commands, {
      kind: "study.edit", commandId: cid(), goalId: fixedId, expectedRevision: fixedPlan.revision, timing,
    })).json().error.code).toBe("fixed_schedule");
    const flexibleDir = tempDir();
    const flexibleRecipient = await startHost(flexibleDir, { tutor: new DemoAdapter(0) });
    const newPlan = await flexibleRecipient.post(commands, { kind: "study.import", commandId: cid(), share: flexible, timing });
    expect(newPlan.status, newPlan.text).toBe(200);
    const flexId = newPlan.json().result.goalId;
    const fitted = await plan(flexibleRecipient, flexId);
    expect(fitted).toMatchObject({ sharedSchedule: "flexible", deadline, availability, diagnosticLessonId: null });
    const dates = fitted.items.flatMap(({ date }) => date ? [date] : []);
    expect(dates).toHaveLength(4);
    expect(dates).toEqual([...dates].sort());
    expect(dates.at(-1)).toBe(deadline);
    expect(dates.every((date) => new Date(date + "T00:00:00Z").getUTCDay() === deadlineInstant.getUTCDay())).toBe(true);
    for (const date of new Set(dates)) {
      expect(fitted.items.filter((item) => item.date === date).reduce((sum, item) => sum + item.minutes, 0)).toBeLessThanOrEqual(45);
    }
    await recipient.stop();
    const restarted = await startHost(dir, { tutor: new DemoAdapter(0) });
    expect(await plan(restarted, fixedId)).toEqual(fixedPlan);
    await flexibleRecipient.stop();
    const restartedFlexible = await startHost(flexibleDir, { tutor: new DemoAdapter(0) });
    expect(await plan(restartedFlexible, flexId)).toEqual(fitted);
    const firstPractice = await start(restarted, fixedId, "retries");
    await restarted.waitSettled(firstPractice);
    expect((await restarted.get(`/api/v1/lessons/${firstPractice}/questions`)).json().questions[0].attempts).toEqual([]);
  });

  it("round trips selected focus bundle lessons, milestones and current prompts without sharing local evidence", async () => {
    const dir = tempDir();
    const author = await startHost(dir, { tutor: new DemoAdapter(0) });
    const original = await ready(author, target({ availability: Array(7).fill(150) }));
    const practice = await start(author, original.id, "retries");
    await author.waitSettled(practice);
    const { question } = (await author.get(`/api/v1/lessons/${practice}/questions`)).json().questions[0];
    const attempt = await author.post(`/api/v1/lessons/${practice}/commands`, {
      kind: "question.submit", commandId: cid(), questionId: question.id, questionVersion: question.version, answer: "2",
    });
    expect(attempt.json().result.attempt.result.correct).toBe(true);
    await author.send(practice, "/exercise Private exercise instruction");
    await author.waitSettled(practice);
    for (const [expectedSequence, id, title, text] of [
      [0, "coach", "Coach", "Previous instructions"],
      [1, "coach", "Coach", "Wait for my answer."],
      [2, "review", "Reviewer", "Ask me to compare designs."],
      [3, "private", "Private", "Unselected library prompt."],
    ] as const) {
      expect((await author.post(settings + "/commands", {
        kind: "prompt.save", commandId: cid(), expectedSequence, id, title, text,
      })).status).toBe(200);
    }
    expect((await author.post(settings + "/commands", {
      kind: "focus.set", commandId: cid(), expectedSequence: 4, id: `study:${original.id}`,
      promptId: "coach", override: "Keep the examples short.",
    })).status).toBe(200);
    const path = `${study}/${original.id}/export`;
    const options = await author.get(path + "/options");
    expect(options.json()).toMatchObject({ activePromptId: "coach", hasGuidance: true,
      prompts: expect.arrayContaining([{ id: "coach", title: "Coach" }, { id: "review", title: "Reviewer" }]) });
    expect(options.text).not.toMatch(/Wait for my answer|Previous instructions/);

    const selected = { schedule: "fixed", activityIds: ["limits", "retries"], milestoneIds: ["limits"],
      promptIds: ["review", "coach"], guidance: true };
    expect((await author.post(path, { ...selected, milestoneIds: ["paging"] })).status).toBe(400);
    expect((await author.post(path, { ...selected, promptIds: ["missing"] })).status).toBe(400);
    const exported = await author.post(path, selected);
    expect(exported.status, exported.text).toBe(200);
    const bundle = exported.json();
    expect(bundle).toMatchObject({
      version: 2, milestoneIds: ["limits"], activePrompt: 0, guidance: "Keep the examples short.",
      prompts: [{ title: "Coach", text: "Wait for my answer." }, { title: "Reviewer", text: "Ask me to compare designs." }],
      timeline: { kind: "fixed", dates: {
        retries: original.items.find(({ id }) => id === "retries")!.date,
        limits: original.items.find(({ id }) => id === "limits")!.date,
      } },
      proposal: { activities: [{ id: "retries", sourceIndexes: [0] }, { id: "limits", sourceIndexes: [1] }],
        sources: [original.proposal!.sources[0], original.proposal!.sources[2]] },
    });
    expect(exported.text).not.toMatch(/Previous instructions|Private exercise instruction|Unselected library prompt|lessonId|attemptId|evidence|availability/);
    for (const invalid of [
      { ...bundle, activePrompt: 2 },
      { ...bundle, milestoneIds: ["limits", "limits"] },
      { ...bundle, prompts: [{ ...bundle.prompts[0], history: [] }] },
      { ...bundle, prompts: Array.from({ length: 60 }, () => ({ title: "Large", text: "a".repeat(10_000) })) },
    ]) {
      expect((await author.post(study + "/preview", invalid)).status).toBe(400);
      expect((await author.post(commands, { kind: "study.import", commandId: cid(), share: invalid })).status).toBe(400);
    }
    expect((await author.post(study + "/preview", bundle)).json()).toEqual(bundle);
    expect((await author.get(study)).json().goals).toHaveLength(1);

    const fixed = await author.post(commands, { kind: "study.import", commandId: cid(), share: bundle });
    expect(fixed.status, fixed.text).toBe(200);
    const fixedPlan = await plan(author, fixed.json().result.goalId);
    expect(fixedPlan.items.map(({ id, date }) => [id, date])).toEqual(Object.entries(bundle.timeline.dates));
    const snapshot = (await author.get(settings)).json();
    const focusPromptId = snapshot.focusInstructions[`study:${fixedPlan.id}`].promptId;
    expect(focusPromptId).not.toBe("coach");
    expect(snapshot.prompts.find(({ id }: { id: string }) => id === focusPromptId).current.text).toBe("Wait for my answer.");
    expect(snapshot.prompts.filter(({ current }: { current: { title: string } }) => current.title === "Reviewer")).toHaveLength(2);

    const flexible = (await author.post(path, { ...selected, schedule: "flexible" })).json();
    const aWeekAfter = (date: string) => Array.from({ length: 7 }).reduce<string>((day) => nextStudyDay(day), date);
    const nextWeek = aWeekAfter(original.today);
    const deadline = aWeekAfter(nextWeek);
    const weekday = new Date(deadline + "T00:00:00Z").getUTCDay();
    const timing = { deadline, timezone: "UTC", availability: Array.from({ length: 7 }, (_, index) => index === weekday ? 50 : 0) };
    const command = { kind: "study.import", commandId: cid(), share: flexible, timing };
    const imported = await author.post(commands, command);
    expect(imported.status, imported.text).toBe(200);
    expect((await author.post(commands, command)).json()).toEqual(imported.json());
    const goalId = imported.json().result.goalId;
    const result = await plan(author, goalId);
    expect(result).toMatchObject({ milestoneIds: ["limits"], ...timing, sharedSchedule: "flexible" });
    expect(result.items.map(({ date }) => date)).toEqual([nextWeek, deadline]);
    for (const item of result.items) {
      expect(item.sharedWith).toBeUndefined();
      expect(item).toMatchObject({ completed: false, lessonId: null, evidence: { attemptId: null, status: "unknown" } });
    }
    await author.stop();
    const restarted = await startHost(dir, { tutor: new DemoAdapter(0) });
    expect(await plan(restarted, goalId)).toEqual(result);
  });

  it("delivers focus chat guidance across study lessons and expires an exercise override when it closes", async () => {
    const tutor = new DemoAdapter(0);
    const turns = vi.spyOn(tutor, "send");
    const h = await startHost(tempDir(), { tutor });
    const goal = await ready(h);
    const practice = await start(h, goal.id, "retries");
    await h.waitSettled(practice);
    const guidance = "Give me time to think before you explain.";
    const replyOnly = "Start with a diagram.";
    const commandId = cid();
    const saved = await h.send(practice, `For this focus, ${guidance}`, commandId);
    expect(saved.status).toBe(200);
    await h.waitSettled(practice);
    expect((await h.send(practice, `For this focus, ${guidance}`, commandId)).json()).toEqual(saved.json());
    expect((await h.get(settings)).json().sequence).toBe(1);
    expect(turns.mock.lastCall?.[0].instructions).toContainEqual(expect.objectContaining({ source: "focus override", text: guidance }));

    await h.send(practice, `Just for this exercise, ${replyOnly}`);
    await h.waitSettled(practice);
    await h.send(practice, "Let me try the next step.");
    await h.waitSettled(practice);
    expect(turns.mock.lastCall?.[0].instructions?.at(-1)).toMatchObject({ source: "exercise override", text: replyOnly });
    const second = await start(h, goal.id, "paging");
    await h.waitSettled(second);
    expect(turns.mock.lastCall?.[0].instructions?.at(-1)).toMatchObject({ source: "focus override", text: guidance });

    const { question } = (await h.get(`/api/v1/lessons/${practice}/questions`)).json().questions[0];
    expect((await h.post(`/api/v1/lessons/${practice}/commands`, {
      kind: "question.submit", commandId: cid(), questionId: question.id, questionVersion: question.version, answer: "2",
    })).json().result.attempt.result.correct).toBe(true);
    await h.send(practice, "What's next?");
    await h.waitSettled(practice);
    expect(turns.mock.lastCall?.[0].instructions?.at(-1)).toMatchObject({ source: "focus override", text: guidance });

    const separate = await ready(h, target({ title: "Another backend focus" }));
    const sameTopic = await start(h, separate.id, "retries");
    await h.waitSettled(sameTopic);
    expect(turns.mock.lastCall?.[0].instructions?.map(({ source }) => source)).toEqual(["library prompt"]);
    expect((await h.get(settings + "/instructions?focus=" + encodeURIComponent(`study:${goal.id}`))).json().parts)
      .toContainEqual(expect.objectContaining({ source: "focus override", text: guidance }));
  });

  it("records plain-language preference through the tutor using only the current learner's words", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const h = await startHost(tempDir(), { tutor });
    const lesson = await h.createLesson();
    const response = await h.send(lesson, "Please always leave time for me to think.");
    const turnId = response.json().result.turnId as string;
    await vi.waitFor(() => expect(tutor.sinks.has(turnId)).toBe(true));
    const sink = tutor.sinks.get(turnId)!;
    expect(sink.tool!({
      name: "set_teaching_guidance", actionId: "invented", args: { scope: "focus", instruction: "Invented preference" },
    })).toMatchObject({ ok: false, code: "bad_request" });
    const call = {
      name: "set_teaching_guidance", actionId: "quoted", args: { scope: "focus", instruction: "always leave time for me to think" },
    };
    expect(sink.tool!(call)).toEqual({ ok: true, value: { scope: "focus", text: call.args.instruction } });
    expect(sink.tool!({ ...call, actionId: "duplicate" })).toMatchObject({ ok: true });
    expect((await h.get(settings)).json().sequence).toBe(1);
    expect((await h.get(`${settings}/instructions?lesson=${lesson}`)).json().parts)
      .toContainEqual(expect.objectContaining({ source: "focus override", text: call.args.instruction }));
    tutor.release(turnId);
  });

  it("rejects generated question-bank Practice text as guidance on the initial turn and retry", async () => {
    const tutor = new FakeAdapter({ auto: false });
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson();
    const path = `/api/v1/lessons/${lesson}/commands`;
    const original = (await host.send(lesson, "Give me a question.")).json().result.turnId;
    await vi.waitFor(() => expect(tutor.sinks.has(original)).toBe(true));
    expect(tutor.sinks.get(original)!.question!({
      questionId: "sum", prompt: "One plus one?", criteria: { kind: "numeric", value: 2, tolerance: 0 },
    }).ok).toBe(true);
    tutor.release(original);
    await host.waitSettled(lesson);

    const saved = await host.post(path, { kind: "card.save", commandId: cid(), questionId: "sum" });
    expect(saved.status, saved.text).toBe(200);
    const practice = await host.post(path, { kind: "card.practice", commandId: cid(), cardId: saved.json().result.card.id });
    expect(practice.status, practice.text).toBe(200);
    const { turnId, messageId } = practice.json().result;
    const instruction = (await host.snapshot(lesson)).messages.find(({ id }) => id === messageId)!.text;
    await vi.waitFor(() => expect(tutor.sinks.has(turnId)).toBe(true));
    const sink = tutor.sinks.get(turnId)!;
    const call = { name: "set_teaching_guidance", actionId: "generated", args: { scope: "focus", instruction } };
    expect(sink.tool!(call)).toMatchObject({ ok: false, code: "bad_request" });

    expect((await host.post(path, { kind: "turn.cancel", commandId: cid(), turnId })).status).toBe(200);
    const retried = await host.post(path, { kind: "turn.retry", commandId: cid(), turnId });
    expect(retried.status, retried.text).toBe(200);
    const retryId = retried.json().result.turnId;
    await vi.waitFor(() => expect(tutor.sinks.has(retryId)).toBe(true));
    expect(tutor.sinks.get(retryId)!.tool!(call)).toMatchObject({ ok: false, code: "bad_request" });
    expect(host.host.db.get("SELECT count(*) AS n FROM learner_guidance")?.n).toBe(0);
    tutor.release(retryId);
  });

  it("keeps flexible shared-plan rescheduling in order and within an edited deadline", async () => {
    const host = await startHost(tempDir(), { tutor: new DemoAdapter(0) });
    const original = await ready(host);
    const shared = (await host.get(`${study}/${original.id}/export`)).json();
    expect((await host.post(commands, {
      kind: "study.archive", commandId: cid(), goalId: original.id, expectedRevision: original.revision,
    })).status).toBe(200);
    const today = studyDate("UTC");
    const tomorrow = nextStudyDay(today);
    const deadline = nextStudyDay(tomorrow);
    const availability = Array(7).fill(0);
    for (const [day, capacity] of [[today, 5], [tomorrow, 30], [deadline, 5]] as const) {
      availability[new Date(`${day}T00:00:00Z`).getUTCDay()] = capacity;
    }
    const activities = shared.proposal.activities.slice(0, 2).map((activity: { id: string }, index: number) =>
      ({ ...activity, minutes: index === 0 ? 5 : 30 }));
    const response = await host.post(commands, {
      kind: "study.import", commandId: cid(),
      share: { ...shared, proposal: { ...shared.proposal, activities } },
      timing: { deadline, timezone: "UTC", availability },
    });
    expect(response.status, response.text).toBe(200);
    const goalId = response.json().result.goalId;
    const activityId = activities[0].id;
    const lesson = await start(host, goalId, activityId);
    const snapshot = await host.waitSettled(lesson);
    const explorations = `/api/v1/lessons/${lesson}/explorations`;
    const detour = await host.post(explorations, {
      kind: "exploration.start", commandId: cid(), messageId: snapshot.messages.at(-1)!.id,
    });
    expect(detour.status, detour.text).toBe(200);
    const before = await plan(host, goalId);
    expect(before.items.map(({ date }) => date)).toEqual([today, tomorrow]);
    const pending = (await host.get(explorations)).json().pending;
    expect(pending).toMatchObject({ activityId, suggestedDate: null });
    const moved = await host.post(commands, {
      kind: "study.reschedule", commandId: cid(), goalId, activityId, expectedRevision: before.revision, date: deadline,
    });
    expect(moved.status, moved.text).toBe(409);
    expect(await plan(host, goalId)).toEqual(before);

    const successor = await start(host, goalId, activities[1].id);
    await host.waitSettled(successor);
    const { question } = (await host.get(`/api/v1/lessons/${successor}/questions`)).json().questions[0];
    const answer = await host.post(`/api/v1/lessons/${successor}/commands`, {
      kind: "question.submit", commandId: cid(), questionId: question.id, questionVersion: question.version, answer: "5",
    });
    expect(answer.json().result.attempt.result.correct).toBe(true);
    const completed = await plan(host, goalId);
    expect(completed.items[1]).toMatchObject({ completed: true, date: tomorrow });
    const editedAvailability = [...availability];
    editedAvailability[new Date(`${tomorrow}T00:00:00Z`).getUTCDay()] = 40;
    const edit = await host.post(commands, {
      kind: "study.edit", commandId: cid(), goalId, expectedRevision: completed.revision,
      timing: { deadline: today, timezone: "UTC", availability: editedAvailability },
    });
    expect(edit.status, edit.text).toBe(200);
    const shortened = await plan(host, goalId);
    expect(shortened.deadline).toBe(today);
    expect(shortened.items.map(({ date }) => date)).toEqual([today, tomorrow]);
    expect((await host.get(explorations)).json().pending).toMatchObject({ activityId, suggestedDate: null });
    const late = await host.post(commands, {
      kind: "study.reschedule", commandId: cid(), goalId, activityId, expectedRevision: shortened.revision, date: tomorrow,
    });
    expect(late.status, late.text).toBe(409);
    expect(await plan(host, goalId)).toEqual(shortened);
  });

  it("migrates a Settings library with an existing goal and practice lesson", () => {
    const db = new Database(join(tempDir(), "existing-plan.sqlite3"));
    try {
      db.migrate(MIGRATIONS.filter(([name]) => name !== "0023_shared_focus.sql"));
      for (const id of ["old-goal", "old-practice"]) {
        db.run("INSERT INTO lessons (id, title, created_at, updated_at) VALUES (?, ?, 'a', 'a')", id, id);
        db.run("INSERT INTO turns (id, lesson_id, status, learner_message_id, adapter, created_at) VALUES (?, ?, 'completed', ?, 'demo', 'a')",
          id + "-turn", id, id + "-message");
        db.run("INSERT INTO messages (id, lesson_id, turn_id, author, text, created_at, position) VALUES (?, ?, ?, 'learner', 'Earlier chat', 'a', 1)",
          id + "-message", id, id + "-turn");
      }
      db.run("INSERT INTO study_goals (lesson_id, target_json, research_message_id, revision) VALUES ('old-goal', '{}', 'old-goal-message', 3)");
      db.run("INSERT INTO study_sessions VALUES ('old-goal', 'activity', 'old-practice', 'old-practice-message')");
      expect(db.migrate()).toEqual(["0023_shared_focus.sql"]);
      expect(db.get("SELECT * FROM study_goals")).toMatchObject({ revision: 3, research_message_id: "old-goal-message", shared_schedule: null });
      expect(db.get("SELECT * FROM study_sessions")).toMatchObject({ goal_id: "old-goal", lesson_id: "old-practice" });
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    } finally {
      db.close();
    }
  });
});
