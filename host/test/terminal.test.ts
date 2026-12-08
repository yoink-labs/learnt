import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { Readable, Writable } from "node:stream";
import { DemoAdapter, FRACTIONS_FIXTURE, GPS_FIXTURE, type TutorAdapter, type TutorPrompt, type TurnSink } from "@learnt/bridge";
import { activeQuestion, commonIntersections, DEFAULT_VIEWPORT, HttpError, isQuestionOpen, studyDate, type LessonCommand, type LessonQuestions, type PracticeUpload } from "@learnt/protocol";
import { describe, expect, it } from "vitest";
import { proseBlock } from "../src/terminalView.ts";
import { runTerminal } from "../src/terminal.ts";
import { connectTerminal, listenForTerminal, terminalSocketPath } from "../src/terminalLaunch.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, startHost, tempDir } from "./harness.ts";

async function classroom(tutor: TutorAdapter = new DemoAdapter(0), dir = tempDir()) {
  const browser = await startHost(dir, { adapter: "demo", tutor });
  const close = await listenForTerminal(dir, browser.port, browser.host.auth);
  async function terminal(script: string | AsyncIterable<string>, connection?: Awaited<ReturnType<typeof connectTerminal>>) {
    let transcript = "";
    const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
    await runTerminal(connection ?? await connectTerminal(dir, browser.port), Readable.from(typeof script === "string" ? [script] : script), output);
    return transcript;
  }
  return { browser, close, terminal };
}

it("reopens the lesson glossary and inspects the exact exchange without leaving the question", async () => {
  const tutor = new FakeAdapter({ auto: false });
  const { browser, close, terminal } = await classroom(tutor);
  async function explain(lesson: string, prompt: string, term: string, definition: string, example: string) {
    const { turnId } = (await browser.send(lesson, prompt)).json().result;
    await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);
    const glossary = { term, definition, example };
    const sink = tutor.sinks.get(turnId)!;
    expect(sink.tool!({ name: "save_glossary_term", actionId: cid(), args: glossary }).ok).toBe(true);
    tutor.opts.reply = `${definition} ${example}`;
    tutor.release(turnId);
    const saved = await browser.waitSettled(lesson);
    expect(saved.messages.at(-1)?.glossary).toEqual([glossary]);
    return turnId;
  }
  try {
    const other = await browser.createLesson("Triangles");
    await explain(other, "What is a hypotenuse?", "Hypotenuse",
      "The hypotenuse is the longest side of a right triangle.", "In a 3–4–5 triangle, it is 5 units long.");
    const lesson = await browser.createLesson("Fractions");
    const turnId = await explain(lesson, "What is a denominator?", "Denominator",
      "The denominator counts the equal parts in one whole.", "In 3/4, the denominator is 4.");
    const question = "What is the denominator of 2/5?";
    const draft = "I want to draw the five equal parts.";
    // Add a later reply to ensure the source resolves to the defining exchange.
    tutor.auto = true;
    tutor.opts.reply = "The top number is the numerator.";
    await browser.send(lesson, "What is the top number called?");
    await browser.waitSettled(lesson);
    browser.host.questions.apply(lesson, {
      kind: "question.open", commandId: cid(), questionId: "denominator", prompt: question,
      criteria: { kind: "single_choice", options: ["2", "5"], key: [1] },
    }, { author: "tutor", turnId });
    await terminal(`:choose 2\n:draft ${draft}\n:quit\n`);
    const reopened = await terminal(":glossary\n:source 1\n:show\n:quit\n");
    const [, glossaryAndSource] = reopened.split("Lesson glossary\n");
    const [lookup, afterLookup] = glossaryAndSource!.split("\nFractions\n\nTranscript\n");
    expect(lookup).toContain(
      "Term\n  Denominator\nDefinition\n  The denominator counts the equal parts in one whole.\n" +
      "Example\n  In 3/4, the denominator is 4.\n  Source · :source 1\n" +
      "Cited exchange\n  Fractions\nYou\n  What is a denominator?\nTutor\n" +
      "  The denominator counts the equal parts in one whole. In 3/4, the denominator is 4.",
    );
    expect(lookup).not.toContain("The top number");
    expect(reopened).not.toContain("Hypotenuse");
    expect(afterLookup).toContain(question);
    expect(afterLookup).toContain("Saved choices: 2.");
    expect(afterLookup).toContain(`Message draft\n  ${draft}`);
  } finally {
    await close();
  }
});

it.each([false, true])("returns to a paused choice question (revised: %s)", async (revised) => {
  const tutor = new FakeAdapter({ auto: false, reply: "A quarter is one of four equal parts." });
  const { browser, close, terminal } = await classroom(tutor);
  try {
    const lesson = await browser.createLesson("Fraction practice");
    const { turnId } = (await browser.send(lesson, "Give me fraction practice.")).json().result;
    await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);
    const open = (questionId: string, prompt: string) => browser.host.questions.apply(lesson, {
      kind: "question.open", commandId: cid(), questionId, prompt,
      criteria: { kind: "single_choice", options: ["A quarter", "A half"], key: [0] },
    }, { author: "tutor", turnId });
    const original = "What is one part out of four equal parts?";
    const newer = "Which fraction is equal to 2/8?";
    open("fractions", original);
    open("other", "What fraction describes one of two equal parts?");
    tutor.release(turnId);
    await browser.waitSettled(lesson);
    const connection = await connectTerminal(browser.host.settings.dataDir, browser.port);
    const { api } = connection;
    const send = api.command;
    const followup = "How should I picture a quarter?";
    const reference = { questionId: "fractions", questionVersion: 1 };
    const checkDraft = async () => {
      const { questions } = await api.questions(lesson);
      expect(questions.find(({ question }) => question.id === "fractions")).toMatchObject({
        question: { version: 1 }, answerDraft: { choices: [0] }, attempts: [], evidence: [],
      });
    };
    const sends: LessonCommand[] = [];
    api.command = async <R>(lessonId: string, command: LessonCommand) => {
      const receipt = await send<R>(lessonId, command);
      if (command.kind === "message.send") {
        sends.push(command);
        if (sends.length === 1) throw new HttpError(0, "network", "Lost message receipt.");
      }
      return receipt;
    };

    const transcript = await terminal((async function* () {
      yield `:choose 1\n:freeform\n:show\n:check\n${followup}\n:send\n:retry\n`;
      await expect.poll(() => tutor.held.size).toBe(1);
      const [tutorPrompt] = tutor.held.values();
      expect(tutorPrompt).toMatchObject({ text: followup, freeformQuestion: reference });
      expect(tutorPrompt?.context?.exercise).toBeUndefined();
      await checkDraft();
      tutor.release(tutorPrompt!.turnId);
      await browser.waitSettled(lesson);
      if (revised) open("fractions", newer);
      yield ":return\n:show\n:quit\n";
    })(), connection);

    const [beforeReturn, afterReturn] = transcript.split(revised
      ? "The question changed while paused. Showing version 2." : "Returned to the paused question.");
    expect(beforeReturn).toContain("Choices saved: 1.");
    expect(beforeReturn).toContain("Freeform practice · Question version 1 paused.");
    expect(beforeReturn).toContain("No question is open.");
    expect(beforeReturn).not.toContain("Saved choices: 1.");
    expect(afterReturn).toContain(revised ? newer : original);
    expect(afterReturn).toContain(tutor.opts.reply);
    expect(afterReturn).not.toContain("What fraction describes one of two equal parts?");
    if (revised) {
      expect(afterReturn).not.toContain("Saved choices:");
      const { questions } = await api.questions(lesson);
      const state = questions.find(({ question }) => question.id === "fractions");
      expect(state?.question.version).toBe(2);
      expect(state?.answerDraft).toBeUndefined();
      expect(state?.attempts).toEqual([]);
    } else {
      expect(afterReturn).toContain("Saved choices: 1.");
      await checkDraft();
    }
    expect(sends).toEqual([
      expect.objectContaining({ kind: "message.send", text: followup, freeformQuestion: reference }),
      sends[0],
    ]);
    const { messages } = await api.snapshot(lesson);
    expect(messages.filter(({ text }) => text === followup)).toEqual([expect.objectContaining({ freeformQuestion: reference })]);
  } finally {
    await close();
  }
});

it("opens and refreshes the saved graphical question, then falls back when it closes", async () => {
  const tutor = new FakeAdapter({ auto: false });
  const { browser, close, terminal } = await classroom(tutor);
  try {
    const lesson = await browser.createLesson("Fraction practice");
    const path = `/api/v1/lessons/${lesson}`;
    const { turnId } = (await browser.send(lesson, "Give me two fraction questions.")).json().result;
    await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);
    const tool = tutor.sinks.get(turnId)!.tool!;
    const first = "What is one half plus one half?";
    const selected = "What is one quarter plus one quarter?";
    for (const [questionId, prompt, value] of [
      ["first", first, 1],
      ["selected", "What is two quarters as a fraction?", 0.5],
      ["selected", selected, 0.5],
    ] as const) {
      expect(tool({ name: "ask_question", actionId: cid(), args: {
        questionId, prompt, criteria: { kind: "numeric", value, tolerance: 0 },
        hints: ["Keep the denominator and add the numerators."],
      } }).ok).toBe(true);
    }
    tutor.release(turnId);
    await browser.waitSettled(lesson);
    const connection = await connectTerminal(browser.host.settings.dataDir, browser.port);
    const { questions } = await connection.api.questions(lesson);
    expect(questions.filter((row) => isQuestionOpen(row))).toHaveLength(2);
    expect(activeQuestion(questions)?.question.id).toBe("first");
    expect(questions[1]?.question).toMatchObject({ id: "selected", version: 2, prompt: selected });

    const webView = await browser.request("PUT", `${path}/views/web_${"a".repeat(32)}_tab`, {
      headers: { origin: browser.origin },
      body: { viewport: DEFAULT_VIEWPORT, selectedObjectId: null, split: null, selectedQuestionId: "selected" },
    });
    expect(webView.status, webView.text).toBe(200);

    const send = connection.api.command;
    const saves: LessonCommand[] = [];
    connection.api.command = async <R>(lessonId: string, command: LessonCommand) => {
      const receipt = await send<R>(lessonId, command);
      if (command.kind === "card.save") {
        saves.push(command);
        if (saves.length === 1) throw new HttpError(0, "network", "Lost save receipt.");
      }
      return receipt;
    };
    const resumed = await terminal(":lessons\n:open 1\n:show\n:save\n:hint\n:retry\n:hint\n:check 1/2\n:quit\n", connection);
    const selectedCard = proseBlock("Question (typed answer, version 2)", selected);
    expect(resumed.split(selectedCard)).toHaveLength(4); // Startup, :open, and :show.
    expect(resumed).not.toContain(first);
    expect(resumed).toContain("Lost save receipt. Use :retry to resend the same command.");
    expect(resumed).toContain("Use :retry to resolve the pending command first.");
    expect(resumed).toContain("Question saved. Use :bank to find it.");
    expect(saves).toEqual([expect.objectContaining({ kind: "card.save", questionId: "selected" }), saves[0]]);
    const { cards } = await connection.api.bank();
    expect(cards).toMatchObject([{ card: { questionId: "selected", questionVersion: 2 } }]);
    expect(resumed).toContain("Hint 1\n  Keep the denominator and add the numerators.");
    expect(resumed).toContain("Right — 1/2 is correct.");
    const [untouched, answered] = (await connection.api.questions(lesson)).questions;
    expect(untouched).toMatchObject({ attempts: [], evidence: [] });
    expect(answered).toMatchObject({
      attempts: [{ questionId: "selected", questionVersion: 2, result: { correct: true } }],
      evidence: [{ kind: "hint", questionId: "selected", questionVersion: 2 }],
    });

    const fallback = await terminal(":show\n:quit\n", connection);
    expect(fallback.split(proseBlock("Question (typed answer, version 1)", first))).toHaveLength(3);
    expect(fallback).not.toContain(selectedCard);
    expect((await connection.api.canvasView(lesson, "terminal", "terminal")).view?.selectedQuestionId).toBe("selected");
    expect((await connection.api.canvasView(lesson, "terminal")).view).toBeNull();
  } finally {
    await close();
  }
});

it("checks numbered choices and submits multiline code with whitespace intact", async () => {
  const tutor = new FakeAdapter({ auto: false });
  const { browser, close, terminal } = await classroom(tutor);
  try {
    const lesson = await browser.createLesson("Python");
    const { turnId } = (await browser.send(lesson, "Ask me about Python")).json().result;
    await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);
    const tool = tutor.sinks.get(turnId)!.tool!;
    expect(tool({ name: "ask_question", actionId: cid(), args: {
      questionId: "choice", prompt: "Which expressions create a list?",
      criteria: { kind: "multiple_choice", options: ["[]", "()", "list()"], key: [0, 2] },
    } }).ok).toBe(true);
    expect(tool({ name: "ask_question", actionId: cid(), args: {
      questionId: "code", prompt: "Write a function that returns its argument.",
      criteria: { kind: "code", rubric: "Returns the input." },
    } }).ok).toBe(true);
    tutor.release(turnId);
    await browser.waitSettled(lesson);
    const transcript = await terminal(":check 3 1\n:show\n:code\ndef identity(n):\n\n    return n\n:check\n:quit\n");
    expect(transcript).toContain("Your selection is correct.");
    expect(transcript).toContain("Answer submitted");
    const { questions } = (await browser.get(`/api/v1/lessons/${lesson}/questions`)).json() as LessonQuestions;
    expect(questions[1]?.attempts[0]).toMatchObject({ answer: "def identity(n):\n\n    return n", result: { status: "ungraded" } });
  } finally {
    await close();
  }
});

it("resumes unsubmitted code with exact whitespace and rejects a stale save", async () => {
  const tutor = new FakeAdapter({ auto: false });
  const { browser, close, terminal } = await classroom(tutor);
  try {
    const lesson = await browser.createLesson("Python code drafts");
    const { turnId } = (await browser.send(lesson, "Ask me to write a Python function.")).json().result;
    await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);
    const open = (prompt: string) => browser.host.questions.apply(lesson, {
      kind: "question.open", commandId: cid(), questionId: "code", prompt,
      criteria: { kind: "code", rubric: "Returns the input." },
    }, { author: "tutor", turnId });
    open("Write a function that returns its argument.");
    tutor.release(turnId);
    await browser.waitSettled(lesson);
    const connection = await connectTerminal(browser.host.settings.dataDir, browser.port);
    const questionState = async () => (await connection.api.questions(lesson)).questions[0]!;
    const answer = "\ndef identity(n):\n\n\treturn n  \n";

    const saved = await terminal(`:code\n${answer}\n:save\n:quit\n`);
    expect(saved).toContain("Code draft saved. Use :check to submit it.");
    expect(await questionState()).toMatchObject({ answerDraft: { answer }, attempts: [], evidence: [] });

    const reopened = await terminal(":code\nDiscard these edits.\n:cancel\n:show\n:quit\n");
    expect(reopened).toContain("Saved code draft\n  \n  def identity(n):\n  \n  \treturn n  \n  \nUse :check to submit it");
    expect(await questionState()).toMatchObject({ answerDraft: { answer }, attempts: [] });

    const checked = await terminal(":check\n:show\n:quit\n");
    expect(checked).toContain("Answer submitted");
    expect(checked.split("Answer submitted").at(-1)).not.toContain("Saved code draft");
    const submitted = await questionState();
    expect(submitted.attempts).toEqual([expect.objectContaining({ number: 1, questionVersion: 1, answer })]);
    expect(submitted.answerDraft).toBeUndefined();

    open("Write a new function that returns its argument.");
    const save = connection.api.saveAnswerDraft;
    connection.api.saveAnswerDraft = (...args) => {
      open("Write a function that returns a copy of its argument.");
      return save(...args);
    };
    const stale = await terminal(`:code\n${answer}\n:save\n:cancel\n:show\n:quit\n`, connection);
    expect(stale).toContain("The question changed (now version 3).");
    expect(stale).not.toContain("Code draft saved");
    const revised = await questionState();
    expect(revised.question.version).toBe(3);
    expect(revised.attempts).toEqual(submitted.attempts);
    expect(revised.answerDraft).toBeUndefined();
    expect(browser.host.db.get("SELECT 1 FROM question_answer_drafts WHERE question_id = ?", "code")).toBeUndefined();

    const cleared = await terminal(`:code\n${answer}\n:save\n:code\n:save\n:show\n:check\n:quit\n`);
    expect(cleared).toContain("Saved code cleared.");
    expect(cleared).not.toContain("Saved code draft");
    expect(cleared).toContain("Use :code to enter your code first.");
    expect(await questionState()).toMatchObject({ answerDraft: { answer: "" }, attempts: submitted.attempts });
  } finally {
    await close();
  }
});

it("resumes unsubmitted choices and rejects a draft for an outdated question", async () => {
  const tutor = new FakeAdapter({ auto: false });
  const { browser, close, terminal } = await classroom(tutor);
  try {
    const lesson = await browser.createLesson("Python lists");
    const { turnId } = (await browser.send(lesson, "Ask me about Python lists.")).json().result;
    await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);
    const open = (prompt: string) => browser.host.questions.apply(lesson, {
      kind: "question.open", commandId: cid(), questionId: "lists", prompt,
      criteria: { kind: "multiple_choice", options: ["[]", "()", "list()"], key: [0, 2] },
    }, { author: "tutor", turnId });
    open("Which expressions create a list?");
    tutor.release(turnId);
    await browser.waitSettled(lesson);
    const connection = await connectTerminal(browser.host.settings.dataDir, browser.port);
    const questionState = async () => (await connection.api.questions(lesson)).questions[0]!;

    const saved = await terminal(":lessons\n:open 1\n:choose 1 3\n:quit\n");
    expect(saved).toContain("Choices saved: 1, 3. Use :check to submit them.");
    expect(await questionState()).toMatchObject({ answerDraft: { choices: [0, 2] }, attempts: [], evidence: [] });

    const reopened = await terminal(":resume\n:show\n:quit\n");
    expect(reopened).toContain("Saved choices: 1, 3. Use :check to submit them.");
    expect((await questionState()).attempts).toEqual([]);

    const checked = await terminal(":resume\n:check\n:show\n:quit\n");
    expect(checked).toContain("Your selection is correct.");
    expect(checked.split("Your selection is correct.").at(-1)).not.toContain("Saved choices:");
    const submitted = await questionState();
    expect(submitted.attempts).toEqual([expect.objectContaining({
      number: 1, questionVersion: 1, result: expect.objectContaining({ correct: true, choices: [0, 2] }),
    })]);
    expect(submitted.answerDraft).toBeUndefined();

    open("Which expressions create a new list?");
    const save = connection.api.saveAnswerDraft;
    connection.api.saveAnswerDraft = (...args) => {
      open("Which expressions create a new empty list?");
      return save(...args);
    };
    const stale = await terminal(":resume\n:choose 1 3\n:show\n:quit\n", connection);
    expect(stale).toContain("The question changed (now version 3).");
    expect(stale).not.toContain("Choices saved:");
    const revised = await questionState();
    expect(revised.question.version).toBe(3);
    expect(revised.attempts).toEqual(submitted.attempts);
    expect(revised.answerDraft).toBeUndefined();
    expect(browser.host.db.get("SELECT 1 FROM question_answer_drafts WHERE question_id = ?", "lists")).toBeUndefined();

    const cleared = await terminal(":choose 1 3\n:choose\n:show\n:check\n:quit\n");
    expect(cleared).toContain("Saved choices cleared.");
    expect(cleared).not.toContain("Saved choices:");
    expect(cleared).toContain("Use :choose to save choices or :check followed by the choice numbers.");
    expect(await questionState()).toMatchObject({ answerDraft: { choices: [] }, attempts: submitted.attempts });

    const skipped = await terminal(":choose 1 3\n:skip\n:show\n:check\n:quit\n");
    expect(skipped).toContain("Question skipped.");
    expect(skipped).not.toContain("Saved choices:");
    expect(skipped).toContain("No question is open.");
    expect((await questionState()).attempts).toEqual(submitted.attempts);
  } finally {
    await close();
  }
});

it("syncs downloaded terminal responses on reconnect and recovers Markdown feedback after lost receipts", async () => {
  const reviews: Record<string, unknown>[] = [];
  class PracticeTutor extends DemoAdapter {
    override send(params: TutorPrompt, sink: TurnSink) {
      if (!params.turnId.startsWith("practice_feedback_")) return super.send(params, sink);
      reviews.push(JSON.parse(params.text.split("\n").at(-1)!));
      sink.completed("**Good reasoning.**\n\n- Explain why it works.", "demo-tutor");
    }
  }
  const { browser, close } = await classroom(new PracticeTutor(0));
  try {
    const lesson = await browser.createLesson("Retry practice");
    await browser.send(lesson, "Help me add fractions.");
    await browser.waitSettled(lesson);
    const questionId = "written_retry";
    const turnId = String(browser.host.db.get("SELECT id FROM turns WHERE lesson_id = ?", lesson)?.id);
    const open = (prompt: string) => browser.host.questions.apply(lesson, {
      kind: "question.open", commandId: cid(), questionId, prompt,
      criteria: { kind: "open_text", rubric: "Explain how a stable key supports retries." },
    }, { author: "tutor", turnId });
    open("Explain **stable keys**.");
    expect((await browser.post(`/api/v1/lessons/${lesson}/commands`, {
      kind: "card.save", commandId: cid(), questionId,
    })).status).toBe(200);

    const conn = await connectTerminal(browser.host.settings.dataDir, browser.port);
    const uploads: PracticeUpload[] = [];
    const requests: string[][] = [];
    const upload = conn.api.practiceUpload;
    const feedback = conn.api.practiceFeedback;
    conn.api.practiceUpload = async (value) => {
      uploads.push(value);
      const receipt = await upload(value);
      if (uploads.length === 1) throw new HttpError(0, "network", "Lost upload response");
      return receipt;
    };
    conn.api.practiceFeedback = async (downloadId, attemptId) => {
      requests.push([downloadId, attemptId]);
      const receipt = await feedback(downloadId, attemptId);
      if (requests.length === 1) throw new HttpError(0, "network", "Lost feedback response");
      return receipt;
    };
    let connected = true;
    async function terminal(script: string) {
      let transcript = "";
      const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
      const noConnection = () => { throw new HttpError(0, "network", "Mac unreachable"); };
      const start = connected ? conn : { ...conn, api: { ...conn.api, continuePreview: async () => noConnection() } };
      await runTerminal(start, Readable.from([script]), output, {
        dataDir: browser.host.settings.dataDir,
        reconnect: async () => connected ? conn : noConnection(),
      });
      return transcript;
    }
    expect(await terminal(":practice Retry practice\n:download 1\n:quit\n")).toContain("Explain stable keys.");
    open("Explain the revised question.");
    connected = false;
    const answer = "  Keep the same key.\n\n\tA retry reuses it. ";
    const offline = await terminal(`:practice-open 1\n:practice-answer\ndiscard me\n:cancel\n:practice-answer\n${answer}\n:save\n:practice-next\n:practice-feedback 1\n:quit\n`);
    expect(offline).toContain("Mac unreachable");
    expect(offline).toContain("Answers are waiting to sync.");
    expect(offline).toContain("Sync this answer before asking for feedback.");
    expect(uploads).toHaveLength(0);
    expect(requests).toHaveLength(0);

    connected = true;
    const online = await terminal(":practice-sync\n:practice-open 1\n:practice-feedback 1\n:practice-feedback 1\n:quit\n");
    expect(online).toContain("All answers synced.");
    expect(online).toContain("Lost feedback response");
    expect(online).toMatch(/Good reasoning\.\n\s*\n  • Explain why it works\./);
    expect(online).not.toContain("**Good reasoning.**");
    expect(uploads).toHaveLength(2);
    expect(uploads[0]).toEqual(uploads[1]);
    expect(uploads[0]).toMatchObject({ questionVersion: 1, answer: { text: answer } });
    expect(requests).toEqual(Array(2).fill([uploads[0]!.downloadId, uploads[0]!.attemptId]));
    expect(reviews).toEqual([expect.objectContaining({ attemptId: uploads[0]!.attemptId, questionVersion: 1, answer, prompt: "Explain **stable keys**." })]);
    connected = false;
    expect(await terminal(":practice-open 1\n:practice-feedback 1\n:quit\n")).toContain("Good reasoning.");
    expect(requests).toHaveLength(2);
    connected = true;
    const persisted = await terminal(":practice-open 1\n:practice-remove 1\n:practice\n:show\n:quit\n");
    expect(persisted).toContain("No practice downloads on this device.");
    expect(persisted.split("No practice downloads on this device.")[1]).toContain("Good reasoning.");
    const { questions } = (await browser.get(`/api/v1/lessons/${lesson}/questions`)).json() as LessonQuestions;
    expect(questions.find(({ question }) => question.id === questionId)?.attempts).toEqual([
      expect.objectContaining({ id: uploads[0]!.attemptId, questionVersion: 1, answer,
        offline: expect.objectContaining({ feedback: "**Good reasoning.**\n\n- Explain why it works." }) }),
    ]);
  } finally {
    await close();
  }
});

it("resumes a browser lesson, restores an SSH draft, and records the same tutor and diagram commands", async () => {
  const { browser, close, terminal } = await classroom();
  try {
    const lesson = await browser.createLesson("\x1b[31mHow GPS finds you\x1b[0m");
    await browser.send(lesson, "How does GPS find my position?");
    await browser.waitSettled(lesson);
    const first = await terminal(":draft Why does the third ring help?\n:quit\n");
    expect(first).toContain("How GPS finds you");
    expect(first).not.toContain("\x1b");
    expect(first).toContain("How does GPS find my position?");
    expect(first).toContain("Mark every point where rings A and B cross");
    expect(first).toContain('Distance ring "Satellite A", center (180, 170), radius 150');
    expect(first).toContain("Draft saved");

    const crossings = commonIntersections(GPS_FIXTURE.rings.slice(0, 2).map(({ center, r }) => ({ cx: center.x, cy: center.y, r })));
    const marks = crossings.map(({ x, y }) => `:mark ${Math.round(x)} ${Math.round(y)}`).join("\n");
    const second = await terminal(`${marks}\n:check\n:send\n:quit\n`);
    expect(second).toContain("Message draft\n  Why does the third ring help?");
    expect(second).toContain("Candidate mark added");
    expect(second).toContain("Correct — you found all 2 points");
    expect(second).toContain("Message sent");
    const state = await browser.waitSettled(lesson);
    expect(state.messages.filter((message) => message.author === "learner").map((message) => message.text))
      .toEqual(["How does GPS find my position?", "Why does the third ring help?"]);
    expect((await terminal(":quit\n"))).toContain("Message draft\n  Empty.");
  } finally {
    await close();
  }
});

it("checks a typed answer against the browser-created question and keeps LaTeX in the terminal", async () => {
  const { browser, close, terminal } = await classroom();
  try {
    const lesson = await browser.createLesson("Adding fractions");
    await browser.send(lesson, "Teach me how to add fractions");
    await browser.waitSettled(lesson);
    const before = (await browser.get(`/api/v1/lessons/${lesson}/questions`)).json() as LessonQuestions;
    const question = before.questions[0]!.question;
    expect(question.criteria.kind).toBe("numeric");

    const transcript = await terminal(":check \\frac{12}{1}\n:skip\n:quit\n");
    expect(transcript).toContain(FRACTIONS_FIXTURE.sum);
    expect(transcript).toContain("Answer checked");
    expect(transcript).toContain("No question is open. Use :show to refresh.");
    const after = (await browser.get(`/api/v1/lessons/${lesson}/questions`)).json() as LessonQuestions;
    expect(after.questions[0]?.evidence).toEqual([]);
    expect(after.questions[0]?.attempts[0]).toMatchObject({
      questionId: question.id, questionVersion: question.version, answer: "\\frac{12}{1}", result: { correct: true },
    });
  } finally {
    await close();
  }
});

it("shows the first answer and revision with their own help after the lesson advances and reopens", async () => {
  const { browser, close, terminal } = await classroom();
  try {
    const lesson = await browser.createLesson("Fraction revisions");
    await browser.send(lesson, "Teach me how to add fractions");
    await browser.waitSettled(lesson);
    const [firstStep, nextStep] = FRACTIONS_FIXTURE.steps;

    const shown = await terminal(":check 6\n:hint\n:check 12\n:show\n:quit\n");
    const { questions } = (await browser.get(`/api/v1/lessons/${lesson}/questions`)).json() as LessonQuestions;
    const [first, revision] = questions[0]!.attempts;
    const [hint] = questions[0]!.evidence;
    expect(first).toMatchObject({ answer: "6", revisionOf: null, result: { correct: false }, assistance: [] });
    expect(revision).toMatchObject({
      answer: "12", revisionOf: first!.id, result: { correct: true },
      assistance: [
        { kind: "feedback", attemptId: first!.id, status: "incorrect" },
        { kind: "hint", evidenceId: hint!.id, level: 1 },
      ],
    });
    const history = [
      "Answer history\n",
      "First answer (attempt 1, version 1)\n  6",
      `Check\n  ${first!.result.feedback}`,
      "Help before submission\n  None recorded.\n",
      "Revised answer (attempt 2, version 1)\n  12",
      `Check\n  ${revision!.result.feedback}`,
      `Help before submission\n  Feedback on attempt 1 (Not yet)\n  Hint 1\n    ${firstStep.hints[0]}`,
    ].join("\n");
    expect(shown).toContain(history);
    const reopened = await terminal(":quit\n");
    expect(reopened).toContain(proseBlock("Question (typed answer, version 1)", nextStep.prompt));
    expect(reopened).toContain(history);
  } finally {
    await close();
  }
});

it("records a terminal hint before the first attempt and preserves the attempt after a reveal and reopen", async () => {
  const { browser, close, terminal } = await classroom();
  try {
    const lesson = await browser.createLesson("Help with fractions");
    await browser.send(lesson, "Teach me how to add fractions");
    await browser.waitSettled(lesson);
    async function questionState() {
      const response = await browser.get(`/api/v1/lessons/${lesson}/questions`);
      expect(response.status).toBe(200);
      return (response.json() as LessonQuestions).questions[0]!;
    }
    const { question } = await questionState();
    const [step] = FRACTIONS_FIXTURE.steps;

    const checked = await terminal(":lessons\n:open 1\n:hint\n:check 6\n:quit\n");
    expect(checked).toContain(`Hint 1\n  ${step.hints[0]}`);
    expect(checked).toContain("Answer checked");
    const beforeReveal = await questionState();
    const [hint] = beforeReveal.evidence;
    const [attempt] = beforeReveal.attempts;
    expect(beforeReveal.evidence).toEqual([expect.objectContaining({
      kind: "hint", level: 1, questionId: question.id, questionVersion: question.version,
    })]);
    expect(beforeReveal.attempts).toEqual([expect.objectContaining({
      number: 1, questionId: question.id, questionVersion: question.version, answer: "6",
      assistance: [{ kind: "hint", evidenceId: hint!.id, level: 1 }],
    })]);
    expect(hint!.sequence).toBeLessThan(attempt!.sequence);

    const revealed = await terminal(":reveal\n:quit\n");
    expect(revealed).toContain(`Revealed answer\n  ${step.solution}`);
    const afterReveal = await questionState();
    expect(afterReveal.attempts).toEqual(beforeReveal.attempts);
    expect(afterReveal.evidence).toEqual([hint, expect.objectContaining({
      kind: "reveal", questionId: question.id, questionVersion: question.version,
    })]);
    expect(afterReveal.evidence[1]!.sequence).toBeGreaterThan(attempt!.sequence);

    const reopened = await terminal(":quit\n");
    expect(reopened).toContain(`Latest hint\n  ${step.hints[0]}`);
    expect(reopened).toContain(`Revealed answer\n  ${step.solution}`);
    expect(reopened).toContain(`Check\n  ${attempt!.result.feedback}\nHelp before submission\n  Hint 1\n    ${step.hints[0]}`);
    expect(await questionState()).toEqual(afterReveal);
  } finally {
    await close();
  }
});

it("records a clarification on the open question version once after a lost receipt and preserves the message draft", async () => {
  const tutor = new FakeAdapter({ reply: "Start by finding a common denominator." });
  const { browser, close, terminal } = await classroom(tutor);
  try {
    const lesson = await browser.createLesson("Clarify fractions");
    const { turnId } = (await browser.send(lesson, "Teach me how to add fractions")).json().result;
    await browser.waitSettled(lesson);
    const connection = await connectTerminal(browser.host.settings.dataDir, browser.port);
    const questionId = "common_denominator";
    const prompt = "Which common denominator would you use?";
    const openQuestion = (prompt: string) => browser.host.questions.apply(lesson, {
      kind: "question.open", commandId: cid(), questionId, prompt,
      criteria: { kind: "numeric", value: 12, tolerance: 0 },
    }, { author: "tutor", turnId });
    openQuestion("What is the common denominator?");
    openQuestion(prompt);
    const before = await connection.api.snapshot(lesson);
    const text = "Why use 12  instead of 6?";
    const draft = "Keep my message draft";
    const send = connection.api.command;
    const commands: LessonCommand[] = [];
    connection.api.command = async <R>(lessonId: string, command: LessonCommand) => {
      commands.push(command);
      const receipt = await send<R>(lessonId, command);
      if (commands.length === 1) throw new HttpError(0, "network", "Lost clarification receipt.");
      return receipt;
    };

    const output = await terminal([
      ":lessons", ":open 1", `:draft ${draft}`, ":ask   ", `:ask ${text}`, `:ask ${text}`, ":retry", ":show", ":quit",
    ].join("\n") + "\n", connection);
    expect(output).toContain("Use :ask followed by your clarification question.");
    expect(output).toContain("Lost clarification receipt. Use :retry to resend the same command.");
    expect(output).toContain("Use :retry to resolve the pending command first.");
    expect(output.match(/Clarification recorded\./g)).toHaveLength(1);
    expect(output.split("Clarification recorded.")[1]).toContain(prompt);
    expect(commands).toEqual([expect.objectContaining({
      kind: "question.record", questionId, questionVersion: 2, evidence: { kind: "clarification", text },
    }), commands[0]]);

    const [after] = (await connection.api.questions(lesson)).questions;
    expect(after).toMatchObject({
      attempts: [], evidence: [{ kind: "clarification", author: "learner", questionId, questionVersion: 2, text }],
    });
    expect(isQuestionOpen(after!)).toBe(true);
    expect((await connection.api.snapshot(lesson)).messages).toEqual(before.messages);
    expect(await terminal(":quit\n")).toContain(`Message draft\n  ${draft}`);
    expect(await terminal(`:skip\n:ask ${text}\n:quit\n`)).toContain("No question is open. Use :show to refresh.");
  } finally {
    await close();
  }
});

it("records terminal reasoning once on the displayed question version and keeps it out of attempt assistance", async () => {
  const { browser, close, terminal } = await classroom(new FakeAdapter({ reply: "Find a common denominator." }));
  try {
    const lesson = await browser.createLesson("Share fraction reasoning");
    const { turnId } = (await browser.send(lesson, "Teach me how to add fractions")).json().result;
    await browser.waitSettled(lesson);
    const questionId = "common_denominator";
    const prompt = "What is the least common denominator of 1/4 and 1/6?";
    for (const versionPrompt of ["What is a common denominator?", prompt]) {
      browser.host.questions.apply(lesson, {
        kind: "question.open", commandId: cid(), questionId, prompt: versionPrompt,
        criteria: { kind: "numeric", value: 12, tolerance: 0 },
        hints: ["List the first few multiples of each denominator."],
      }, { author: "tutor", turnId });
    }
    const connection = await connectTerminal(browser.host.settings.dataDir, browser.port);
    const before = await connection.api.snapshot(lesson);
    const send = connection.api.command;
    const commands: LessonCommand[] = [];
    connection.api.command = async <R>(lessonId: string, command: LessonCommand) => {
      commands.push(command);
      const receipt = await send<R>(lessonId, command);
      if (commands.length === 1) throw new HttpError(0, "network", "Lost thinking receipt.");
      return receipt;
    };

    const text = "I listed multiples of 4  and 6 until they matched.";
    const draft = "Keep my message draft";
    const output = await terminal([
      ":help", ":lessons", ":open 1", `:draft ${draft}`, ":think   ", `:think ${text}`, `:think ${text}`, ":retry", ":show", ":quit",
    ].join("\n") + "\n", connection);
    expect(output).toContain(":think <text>     Share your thinking on the open question");
    expect(output).toContain("Use :think followed by your reasoning.");
    expect(output).toContain("Lost thinking receipt. Use :retry to resend the same command.");
    expect(output).toContain("Use :retry to resolve the pending command first.");
    expect(output.match(/Thinking recorded\./g)).toHaveLength(1);
    expect(output.split("Thinking recorded.")[1]).toContain(prompt);
    expect(output.split("Thinking recorded.")[1]).toContain(`Message draft\n  ${draft}`);
    expect(commands).toEqual([expect.objectContaining({
      kind: "question.record", questionId, questionVersion: 2, evidence: { kind: "thought", text },
    }), commands[0]]);

    const [afterThought] = (await connection.api.questions(lesson)).questions;
    expect(afterThought).toMatchObject({
      attempts: [], evidence: [{ kind: "thought", author: "learner", questionId, questionVersion: 2, text }],
    });
    expect(isQuestionOpen(afterThought!)).toBe(true);
    expect((await connection.api.snapshot(lesson)).messages).toEqual(before.messages);

    const submitted = await terminal(":hint\n:check 12\n:quit\n", connection);
    expect(submitted).toContain("Answer checked");
    const [afterSubmit] = (await connection.api.questions(lesson)).questions;
    const [thought, hint] = afterSubmit!.evidence;
    expect(thought).toEqual(afterThought!.evidence[0]);
    expect(hint).toMatchObject({ kind: "hint", questionVersion: 2 });
    expect(afterSubmit!.attempts).toEqual([expect.objectContaining({
      answer: "12", questionId, questionVersion: 2, result: expect.objectContaining({ correct: true }),
      assistance: [{ kind: "hint", evidenceId: hint!.id, level: 1 }],
    })]);
  } finally {
    await close();
  }
});

it("retries a terminal skip with the same command after a lost receipt and resumes at the next question", async () => {
  const { browser, close, terminal } = await classroom();
  try {
    const lesson = await browser.createLesson("Skip fractions");
    await browser.send(lesson, "Teach me how to add fractions");
    await browser.waitSettled(lesson);
    const connection = await connectTerminal(browser.host.settings.dataDir, browser.port);
    const [first, second] = (await connection.api.questions(lesson)).questions;
    const prompt = second!.question.prompt;

    const send = connection.api.command;
    const commands: LessonCommand[] = [];
    connection.api.command = async <R>(lessonId: string, command: LessonCommand) => {
      commands.push(command);
      if (commands.length === 1) {
        await send(lessonId, command);
        throw new HttpError(0, "network", "Connection lost.");
      }
      return send<R>(lessonId, command);
    };
    const output = await terminal(":help\n:draft Keep my draft\n:skip\n:skip\n:retry\n:quit\n", connection);
    expect(output).toMatch(/:skip\s+Skip the open question/);
    expect(output).toContain("Use :retry to resend the same command.");
    expect(output).toContain("Use :retry to resolve the pending command first.");
    expect(output.match(/Question skipped\./g)).toHaveLength(1);
    expect(output).toContain(prompt);
    expect(commands).toEqual([expect.objectContaining({
      kind: "question.record", questionId: first!.question.id, questionVersion: first!.question.version, evidence: { kind: "skip" },
    }), commands[0]]);

    const [skipped, next] = (await connection.api.questions(lesson)).questions;
    expect(skipped).toMatchObject({
      status: { status: "unknown", attemptId: null }, attempts: [], evidence: [{
        kind: "skip", author: "learner", questionId: first!.question.id, questionVersion: first!.question.version,
      }],
    });
    expect(next).toMatchObject({ attempts: [], evidence: [] });
    const reopened = await terminal(":quit\n");
    expect(reopened).toContain(prompt);
    expect(reopened).toContain("Message draft\n  Keep my draft");
  } finally {
    await close();
  }
});

it("rejects a stale terminal skip and preserves the original attempt when the refreshed question is skipped and reopened", async () => {
  const tutor = new FakeAdapter({ auto: false });
  const { browser, close, terminal } = await classroom(tutor);
  try {
    const lesson = await browser.createLesson("Updated fractions");
    const { turnId } = (await browser.send(lesson, "Teach me how to add fractions")).json().result;
    await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);
    expect(tutor.sinks.get(turnId)!.tool!({ name: "ask_question", actionId: cid(), args: {
      questionId: "fractions", prompt: "What is the common denominator?",
      criteria: { kind: "numeric", value: 12, tolerance: 0 }, hints: ["Find a multiple of both denominators."],
    } }).ok).toBe(true);
    tutor.release(turnId);
    await browser.waitSettled(lesson);
    await terminal(":hint\n:check 6\n:quit\n");
    const connection = await connectTerminal(browser.host.settings.dataDir, browser.port);
    const [before] = (await connection.api.questions(lesson)).questions;
    const { question, attempts, evidence } = before!;
    expect(attempts).toEqual([expect.objectContaining({ answer: "6", assistance: [expect.objectContaining({ kind: "hint" })] })]);

    const send = connection.api.command;
    const prompt = "Use a common denominator before adding.";
    let updated = false;
    connection.api.command = async (lessonId, command) => {
      if (!updated) {
        updated = true;
        browser.host.questions.apply(lesson, {
          commandId: cid(), kind: "question.open", questionId: question.id, prompt,
          criteria: { kind: "numeric", value: 12, tolerance: 0 },
        }, { author: "tutor", turnId });
      }
      return send(lessonId, command);
    };
    const output = await terminal(":skip\n:retry\n:show\n:skip\n:skip\n:quit\n", connection);
    expect(output).toContain("The tutor changed this question. Read it again before continuing.");
    expect(output).toContain("There is no interrupted tutor reply to retry.");
    expect(output).toContain(prompt);
    expect(output.match(/Question skipped\./g)).toHaveLength(1);
    expect(output).toContain("No question is open. Use :show to refresh.");

    const [after] = (await connection.api.questions(lesson)).questions;
    expect(after).toMatchObject({ question: { version: question.version + 1 }, status: { status: "unknown", attemptId: null } });
    expect(after!.attempts).toEqual(attempts);
    expect(after!.evidence).toEqual([...evidence, expect.objectContaining({
      kind: "skip", author: "learner", questionId: question.id, questionVersion: question.version + 1,
    })]);
    const reopened = await terminal(":quit\n");
    expect(reopened).toContain(prompt);
    expect(reopened).toContain("Question skipped.");
  } finally {
    await close();
  }
});

it("refuses terminal sign-in unless --terminal-access is enabled", async () => {
  const dir = tempDir();
  const browser = await startHost(dir, { adapter: "demo", tutor: new DemoAdapter(0) });
  await expect(connectTerminal(dir, browser.port)).rejects.toThrow("Start the host with --terminal-access");
});

it("exports and previews a focus bundle from the terminal before importing it", async () => {
  const { browser, close, terminal } = await classroom();
  try {
    const today = studyDate("UTC");
    const response = await browser.post("/api/v1/study/commands", {
      kind: "study.create", commandId: cid(),
      target: { title: "Interview practice", description: "Backend API round", deadline: today, timezone: "UTC", availability: Array(7).fill(150) },
    });
    await browser.waitSettled(response.json().result.goalId);
    const file = join(tempDir(), "focus bundle.json");
    const output = await terminal(`:study\n:study-export 1\n:study-select fixed 1,3 3 1\n:study-save ${file}\n:study-preview ${file}\n:study-import\n:quit\n`);
    expect(output).toContain("Lessons in plan order · Interview practice");
    expect(output).toContain("Fixed calendar");
    expect(output).toContain("Milestone");
    expect(output).toContain("Active prompt · Classroom tutor");
    expect(output).toContain("Bundle saved.");
    expect(output).toContain("Imported Interview practice.");
    const bundle = JSON.parse(readFileSync(file, "utf8"));
    expect(bundle).toMatchObject({ version: 2, milestoneIds: ["limits"] });
    const { active, goals } = (await browser.get("/api/v1/study")).json();
    expect(goals).toHaveLength(2);
    expect(active.milestoneIds).toEqual(bundle.milestoneIds);
    expect(active.items.map(({ id }: { id: string }) => id)).toEqual(["retries", "limits"]);
  } finally {
    await close();
  }
});

it("retries an interrupted graphical lesson after restart and preserves the follow-up draft", async () => {
  const dir = tempDir();
  const first = await classroom(new DemoAdapter(60_000), dir);
  const question = "How does GPS find my position?";
  const draft = "Why does the third ring help?";
  let lesson: string;
  let turnId: string;
  try {
    lesson = await first.browser.createLesson("How GPS finds you");
    const sent = await first.browser.send(lesson, question);
    expect(sent.status, sent.text).toBe(200);
    ({ turnId } = sent.json().result);
    const before = await first.terminal(`:draft ${draft}\n:quit\n`);
    expect(before).toContain("The tutor is replying");
    expect(before).toContain("Draft saved");
  } finally {
    await first.close();
    await first.browser.stop();
  }

  const { browser, close, terminal } = await classroom(new DemoAdapter(0), dir);
  try {
    const interrupted = await browser.snapshot(lesson);
    expect(interrupted.turns).toEqual([expect.objectContaining({ id: turnId, status: "interrupted", reason: "host_restart" })]);
    const transcript = await terminal(":lessons\n:open 1\n:retry\n:retry\n:show\n:quit\n");
    expect(transcript).toContain("The tutor reply was interrupted. Use :retry to try again.");
    expect(transcript).toContain('Distance ring "Satellite A"');
    expect(transcript).toContain("Retrying the tutor reply.");
    expect(transcript).toContain("There is no interrupted tutor reply to retry.");
    expect(transcript.split("There is no interrupted tutor reply to retry.")[1]).toContain(`Message draft\n  ${draft}`);

    const receipts = browser.host.db.all("SELECT receipt_json FROM command_receipts WHERE lesson_id = ? AND kind = 'turn.retry'", lesson);
    expect(receipts).toHaveLength(1);
    const { result } = JSON.parse(String(receipts[0]!.receipt_json));
    expect(result.retryOf).toBe(turnId);
    const settled = await browser.waitSettled(lesson);
    expect(settled.turns.at(-1)).toMatchObject({ id: result.turnId, status: "completed", learnerMessageId: result.messageId });
    expect(settled.messages.filter(({ author }) => author === "learner")).toEqual([
      expect.objectContaining({ id: result.messageId, turnId, text: question }),
    ]);
    expect((await terminal(":quit\n"))).toContain(`Message draft\n  ${draft}`);
  } finally {
    await close();
  }
});

it("stops a running terminal reply, rejects late output, and retries the same learner message", async () => {
  const tutor = new FakeAdapter({ auto: false });
  const { browser, close, terminal } = await classroom(tutor);
  const message = "How does GPS find my position?";
  const draft = "Why does the third ring help?";
  try {
    const lesson = await browser.createLesson("How GPS finds you");
    await terminal(`:draft ${message}\n:send\n:draft ${draft}\n:quit\n`);
    const { turns: [turn], messages: [original] } = await browser.snapshot(lesson);
    expect(turn?.status).toBe("streaming");
    await expect.poll(() => tutor.sinks.has(turn!.id)).toBe(true);

    const transcript = await terminal(":stop extra\n:stop\n:show\n:stop\n:quit\n");
    expect(transcript).toContain("The tutor is replying… Use :stop to stop it.");
    expect(transcript).toContain("Use :stop on its own.");
    expect(transcript).toContain("The tutor reply was stopped. Use :retry to try again.");
    expect(transcript).toContain(`Message draft\n  ${draft}`);
    expect(transcript).toContain("There is no running tutor reply to stop.");
    expect(tutor.calls.filter(([method]) => method === "thread.cancel")).toEqual([
      ["thread.cancel", expect.objectContaining({ turnId: turn!.id })],
    ]);

    const stopped = await browser.snapshot(lesson);
    expect(stopped.turns).toEqual([expect.objectContaining({ id: turn!.id, status: "interrupted", reason: "cancelled" })]);
    expect(tutor.sinks.get(turn!.id)!.tool!({
      name: "ask_question", actionId: "late-question", args: {
        questionId: "late_question", prompt: "Where do the rings meet?",
        criteria: { kind: "open_text", rubric: "Explain the intersection." },
      },
    })).toMatchObject({ ok: false, code: "turn_ended" });
    tutor.release(turn!.id);
    const afterLateOutput = await browser.snapshot(lesson);
    expect(afterLateOutput.latestSequence).toBe(stopped.latestSequence);
    expect(afterLateOutput.messages).toEqual([original]);

    tutor.auto = true;
    expect(await terminal(":retry\n:quit\n")).toContain("Retrying the tutor reply.");
    const settled = await browser.waitSettled(lesson);
    expect(settled.turns).toHaveLength(2);
    expect(settled.turns.at(-1)).toMatchObject({ status: "completed", learnerMessageId: original!.id });
    expect(settled.messages).toEqual([original, expect.objectContaining({ author: "tutor", turnId: settled.turns.at(-1)!.id })]);
    expect(await terminal(":quit\n")).toContain(`Message draft\n  ${draft}`);
  } finally {
    await close();
  }
});

it("retries a command with the same commandId after a lost receipt", async () => {
  const { browser, close } = await classroom();
  try {
    const lesson = await browser.createLesson("Retry test");
    const conn = await connectTerminal(browser.host.settings.dataDir, browser.port);
    const originalCommand = conn.api.command;
    const seenIds: string[] = [];
    let droppedOnce = false;
    conn.api.command = async (lessonId, cmd) => {
      seenIds.push(cmd.commandId);
      if (!droppedOnce) {
        droppedOnce = true;
        // Deliver to the host, then simulate a lost receipt (network error, status 0).
        await originalCommand(lessonId, cmd);
        throw new HttpError(0, "network", "Connection lost.");
      }
      return originalCommand(lessonId, cmd);
    };
    let transcript = "";
    const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
    await runTerminal(conn, Readable.from([":draft Hello retry\n:send\n:retry\n:quit\n"]), output);
    expect(transcript).toContain("Use :retry to resend the same command.");
    expect(transcript).toContain("Message sent.");
    expect(seenIds).toHaveLength(2);
    expect(seenIds[0]).toBe(seenIds[1]);
    const state = await browser.waitSettled(lesson);
    expect(state.messages.filter((m) => m.author === "learner").map((m) => m.text)).toEqual(["Hello retry"]);
  } finally {
    await close();
  }
});

it("keeps one listener during concurrent stale recovery and releases it on close", async () => {
  const dir = tempDir();
  const browser = await startHost(dir);
  const port = browser.port;
  const socketPath = terminalSocketPath(dir, port);
  // A process that exits without closing leaves a real stale Unix socket.
  execFileSync(process.execPath, ["-e",
    "require('node:net').createServer().listen(process.argv[1], () => process.exit(0))", socketPath]);
  const start = () => listenForTerminal(dir, port, browser.host.auth);
  const results = await Promise.allSettled([start(), start()]);
  const winners = results.filter(result => result.status === "fulfilled");
  try {
    expect(winners).toHaveLength(1);
    expect(lstatSync(socketPath).mode & 0o777).toBe(0o600);
    await connectTerminal(dir, port);
  } finally {
    await Promise.all(winners.map(result => result.value()));
  }
  const close = await start();
  try {
    await winners[0]!.value();
    await connectTerminal(dir, port);
  } finally {
    await close();
  }
});

it("signs in through an owner-only short socket for a long library path", async () => {
  const dir = join(tempDir(), "library".repeat(24));
  mkdirSync(dir, { mode: 0o700 });
  const browser = await startHost(dir);
  const path = terminalSocketPath(dir, browser.port);
  expect(dirname(path)).toBe(`/tmp/learnt-${process.getuid!()}`);
  const parent = lstatSync(dirname(path));
  expect(parent.uid).toBe(process.getuid!());
  expect(parent.mode & 0o777).toBe(0o700);
  const close = await listenForTerminal(dir, browser.port, browser.host.auth);
  try {
    await connectTerminal(dir, browser.port);
  } finally {
    await close();
  }
});

it("rejects a symlink in place of the private terminal directory", () => {
  const dir = tempDir();
  symlinkSync(tempDir(), join(dir, "terminal"));
  expect(() => terminalSocketPath(dir, 8765)).toThrow("is not a directory");
});

it("preserves an existing listener that predates the startup lock", async () => {
  const dir = tempDir();
  const browser = await startHost(dir);
  const path = terminalSocketPath(dir, browser.port);
  const server = createServer(socket => {
    socket.on("error", () => socket.destroy());
    socket.end(browser.host.auth.issueBootstrap("native"));
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(path, resolve));
  try {
    await expect(listenForTerminal(dir, browser.port, browser.host.auth)).rejects.toThrow("already running");
    await connectTerminal(dir, browser.port);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

describe("terminal tutor Markdown", () => {
  it("renders structure while preserving LaTeX and literal code", () => {
    const text = proseBlock("Tutor", "# Review\n\n1. **First** $x$\n   - Inner\n\n> Try `$raw$`\n\n~~~sh\n$HOME\n~~~");
    expect(text).toContain("  Review\n");
    expect(text).toContain("  1. First $x$\n     • Inner");
    expect(text).toContain("  │ Try $raw$");
    expect(text).toContain("      $HOME");
  });

  it("removes controls from source and output and omits unsafe link destinations", () => {
    const text = proseBlock("Tutor", "\x1b[31mplain\x1b[0m [safe](https://example.test) [unsafe](javascript:alert%281%29) &#27;[31m");
    expect(text).not.toMatch(/[\x1b\x7f-\x9f]|javascript:/);
    expect(text).toContain("plain safe <https://example.test> unsafe");
  });
});
