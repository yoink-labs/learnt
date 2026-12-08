import { PassThrough, Readable, Writable } from "node:stream";
import { DemoAdapter } from "@learnt/bridge";
import { createHostApi, DEFAULT_VIEWPORT, HttpError, type StudyPlan } from "@learnt/protocol";
import { expect, it, vi } from "vitest";
import { runTerminal } from "../src/terminal.ts";
import { connectTerminal, listenForTerminal } from "../src/terminalLaunch.ts";
import { cid, startHost, tempDir } from "./harness.ts";

it("lists due reviews and opens, resumes, and refreshes the review lesson", async () => {
  const dir = tempDir();
  const study = "/api/v1/study";
  vi.setSystemTime(new Date("2026-06-10T12:00:00Z"));
  const host = await startHost(dir, { adapter: "demo", tutor: new DemoAdapter(0) });
  const close = await listenForTerminal(dir, host.port, host.host.auth);
  try {
    async function studyCommand(command: object) {
      const response = await host.post(`${study}/commands`, { ...command, commandId: cid() });
      expect(response.status, response.text).toBe(200);
      return response.json().result;
    }

    async function practice(goalId: string, activityId: string, answer: string) {
      const { sessionLessonId } = await studyCommand({ kind: "study.start", goalId, activityId });
      await host.waitSettled(sessionLessonId);
      const { questions } = (await host.get(`/api/v1/lessons/${sessionLessonId}/questions`)).json();
      const { id, version } = questions[0].question;
      const response = await host.post(`/api/v1/lessons/${sessionLessonId}/commands`, {
        kind: "question.submit", commandId: cid(), questionId: id, questionVersion: version, answer,
      });
      expect(response.status, response.text).toBe(200);
      expect(response.json().result.attempt.result.correct).toBe(true);
    }

    const { goalId } = await studyCommand({ kind: "study.create", target: {
      title: "Backend interview", description: "Backend API practice", deadline: "2026-06-20",
      timezone: "UTC", availability: Array(7).fill(150),
    } });
    await host.waitSettled(goalId);
    await practice(goalId, "retries", "2");
    vi.setSystemTime(new Date("2026-06-11T12:00:00Z"));
    await host.signIn();
    await practice(goalId, "paging", "5");
    vi.setSystemTime(new Date("2026-06-12T12:00:00Z"));
    await host.signIn();
    await practice(goalId, "limits", "18");

    const connection = await connectTerminal(dir, host.port);
    const { api } = connection;
    const submitReview = api.studyCommand;
    const studyReview = vi.spyOn(api, "studyCommand");
    const saveReading = vi.spyOn(api, "saveReading");
    const turnCount = (lessonId: string) => host.host.db.get(
      "SELECT COUNT(*) AS count FROM study_review_turns WHERE lesson_id = ?", lessonId,
    )?.count;
    async function terminal(script: string) {
      let transcript = "";
      const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
      await runTerminal(connection, Readable.from([`${script}\n:quit\n`]), output);
      return transcript;
    }

    const listing = ":study\n:study-reviews 1";
    const list = await terminal(`${listing}\n:study-review 3`);
    expect(list).toContain("1. Safe retries and idempotency · Overdue · 2026-06-11 · Start review");
    expect(list).toContain("2. Cursor pagination · Due today · 2026-06-12 · Start review");
    expect(list).not.toContain("Rate-limit budgeting ·");
    expect(list).toContain("Use :study-reviews <plan>, then :study-review with a review number.");
    expect(studyReview).not.toHaveBeenCalled();

    const start = await terminal(`${listing}\n:study-review 1\n:draft Count distinct orders`);
    expect(start).toContain("\nReview · Safe retries and idempotency\n\nTranscript");
    const firstReceipt = await studyReview.mock.results[0]?.value;
    const lessonId = firstReceipt?.result.sessionLessonId;
    if (!lessonId) throw new Error("The fixture did not return a review lesson.");
    expect(saveReading).toHaveBeenCalledWith(lessonId, { clientId: "terminal", opened: true });
    await host.waitSettled(lessonId);
    expect(turnCount(lessonId)).toBe(1);
    const [reviewQuestion] = (await api.questions(lessonId)).questions;
    const extraTurn = await host.send(lessonId, "Give me a separate question.");
    expect(extraTurn.status, extraTurn.text).toBe(200);
    await host.waitSettled(lessonId);
    const selectedId = "web_selected_review_question";
    host.host.questions.apply(lessonId, {
      kind: "question.open", commandId: cid(), questionId: selectedId, prompt: "What is one plus one?",
      criteria: { kind: "numeric", value: 2, tolerance: 0 },
    }, { author: "tutor", turnId: extraTurn.json().result.turnId });
    await api.saveCanvasView(lessonId, "web_fixture", {
      viewport: DEFAULT_VIEWPORT, selectedObjectId: null, split: null, selectedQuestionId: selectedId,
    });

    const resume = await terminal(`${listing}\n:study-review 1\n:show\n:check 6`);
    expect(resume).toContain("1. Safe retries and idempotency · Overdue · 2026-06-11 · Resume review");
    expect(resume).toContain("\nReview · Safe retries and idempotency\n\nTranscript");
    expect(resume).toContain("Count distinct orders");
    expect(resume).toContain("A batch contains 8 distinct orders.");
    expect(resume).toContain("Answer checked");
    expect(resume.split("Due reviews · Backend interview")[1]).not.toContain("What is one plus one?");
    const [reviewed, selected] = (await api.questions(lessonId)).questions;
    expect(reviewed?.attempts).toMatchObject([{
      questionId: reviewQuestion!.question.id, questionVersion: reviewQuestion!.question.version, answer: "6",
    }]);
    expect(selected?.attempts).toEqual([]);
    await api.command(lessonId, {
      kind: "question.record", commandId: cid(), questionId: selectedId, questionVersion: 1, evidence: { kind: "skip" },
    });
    expect((await studyReview.mock.results[1]?.value)?.result.sessionLessonId).toBe(lessonId);
    expect(turnCount(lessonId)).toBe(1);
    const plan: StudyPlan = (await host.get(`${study}/${goalId}`)).json();
    expect(plan.reviews[0]).toMatchObject({ lessonId, needsFresh: true });

    // Lose the fresh command's response after the host receives it.
    studyReview.mockImplementationOnce(async (command) => {
      await submitReview(command);
      throw new HttpError(0, "network", "Review receipt interrupted.");
    });
    const fresh = await terminal(`${listing}\n:study-review 1\n:study-review 1`);
    expect(fresh).toContain("1. Safe retries and idempotency · Overdue · 2026-06-11 · Fresh problem");
    expect(fresh).toContain("Review receipt interrupted.");
    expect(studyReview.mock.lastCall).toEqual(studyReview.mock.calls.at(-2));
    await host.waitSettled(lessonId);
    expect(turnCount(lessonId)).toBe(2);
    expect(saveReading).toHaveBeenLastCalledWith(lessonId, { clientId: "terminal", opened: true });
    const question = await terminal(`${listing}\n:study-review 1`);
    expect(question).toContain("A batch contains 10 distinct orders.");
    expect(turnCount(lessonId)).toBe(2);

    let reconnectedTranscript = "";
    const input = new PassThrough();
    const output = new Writable({ write(chunk, _encoding, done) { reconnectedTranscript += chunk.toString(); done(); } });
    const offline = { ...connection, headers: { authorization: "" }, api: createHostApi({ baseUrl: host.origin }) };
    const running = runTerminal(offline, input, output, { dataDir: dir, reconnect: async () => connection });
    try {
      await expect.poll(() => reconnectedTranscript).toContain("Mac unreachable.");
      input.write(`${listing}\n:study-review 2\n:draft Count the remaining pages\n`);
      await expect.poll(() => reconnectedTranscript).toContain("Draft saved.");
      expect(reconnectedTranscript).toContain("\nReview · Cursor pagination\n\nTranscript");
      const reopened = (await studyReview.mock.results.at(-1)?.value)?.result.sessionLessonId;
      if (!reopened) throw new Error("The reconnected fixture did not return a review lesson.");
      await host.waitSettled(reopened);
      const [before] = (await api.questions(reopened)).questions;
      const clarification = "Does the current page count?";
      input.write(`:show\n:ask ${clarification}\n`);
      await expect.poll(() => reconnectedTranscript).toContain("Clarification recorded.");
      expect(reconnectedTranscript).toContain("Message draft\n  Count the remaining pages");
      const [after] = (await api.questions(reopened)).questions;
      expect(after).toMatchObject({ attempts: [], evidence: [{
        kind: "clarification", text: clarification, questionId: before!.question.id, questionVersion: before!.question.version,
      }] });
      const response = await host.send(reopened, "I am checking the pagination example.");
      expect(response.status, response.text).toBe(200);
      await expect.poll(() => reconnectedTranscript).toContain("I am checking the pagination example.");
    } finally {
      input.end(":quit\n");
      await running;
    }
  } finally {
    await close();
    vi.useRealTimers();
  }
});
