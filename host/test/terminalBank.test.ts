import { PassThrough, Readable, Writable } from "node:stream";
import { BANK_NOTES, DemoAdapter, fractionIds, GPS_FIXTURE, gpsIds } from "@learnt/bridge";
import { DEFAULT_VIEWPORT, HttpError, markBox, type LessonCommand, type LessonQuestions } from "@learnt/protocol";
import { expect, it } from "vitest";
import { runTerminal } from "../src/terminal.ts";
import { connectTerminal, listenForTerminal } from "../src/terminalLaunch.ts";
import { cid, startHost, tempDir } from "./harness.ts";

it("saves the displayed question once across a lost receipt and a second save, then revisits it", async () => {
  const dir = tempDir();
  const browser = await startHost(dir, { adapter: "demo", tutor: new DemoAdapter(0) });
  const close = await listenForTerminal(dir, browser.port, browser.host.auth);
  try {
    const lesson = await browser.createLesson("How GPS finds you");
    const ids = gpsIds(lesson);
    const questionId = ids.step("ab");
    const path = `/api/v1/lessons/${lesson}`;
    await browser.send(lesson, "How does GPS find my position?");
    const original = await browser.waitSettled(lesson);
    const point = GPS_FIXTURE.receiver;
    const mark = await browser.post(`${path}/commands`, {
      commandId: cid(), kind: "object.create", object: { kind: "mark", ...markBox(point) },
    });
    expect(mark.status, mark.text).toBe(200);
    const first = await browser.post(`${path}/commands`, {
      commandId: cid(), kind: "question.submit", questionId, questionVersion: 1, markIds: [mark.json().result.object.id],
    });
    expect(first.status, first.text).toBe(200);
    const connection = await connectTerminal(dir, browser.port);
    const send = connection.api.command;
    const saves: { lessonId: string; command: LessonCommand }[] = [];
    connection.api.command = async <R>(lessonId: string, command: LessonCommand) => {
      const receipt = await send<R>(lessonId, command);
      if (command.kind === "card.save") {
        saves.push({ lessonId, command });
        if (saves.length === 1) throw new HttpError(0, "network", "Lost save receipt.");
      }
      return receipt;
    };
    async function terminal(script: string): Promise<string> {
      let transcript = "";
      const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
      await runTerminal(connection, Readable.from([script]), output);
      return transcript;
    }

    const saved = await terminal(":help\n:lessons\n:open 1\n:save 2\n:save\n:save\n:retry\n:save\n:bank\n:quit\n");
    expect(saved).toContain(":save             Save the current question to the bank");
    expect(saved).toContain("Use :save on its own.");
    expect(saved).toContain("Lost save receipt. Use :retry to resend the same command.");
    expect(saved).toContain("Use :retry to resolve the pending command first.");
    expect(saved).toContain("Question saved. Use :bank to find it.");
    expect(saved).toContain("Question already saved. Use :bank to find it.");
    expect(saved).toContain("Saved cards\n1. How GPS finds you");
    expect(saves).toHaveLength(3);
    expect(saves[0]).toMatchObject({ lessonId: lesson, command: { kind: "card.save", questionId } });
    expect(saves[1]).toEqual(saves[0]);
    expect(saves[2]).toMatchObject({ lessonId: lesson, command: { kind: "card.save", questionId } });
    expect(saves[2]!.command.commandId).not.toBe(saves[0]!.command.commandId);
    const { cards } = await connection.api.bank();
    expect(cards).toHaveLength(1);
    expect(cards[0]!.card).toMatchObject({ questionId, savedBy: "learner" });

    const ring = original.objects.find(({ id }) => id === ids.ring("a"))!;
    const moved = await browser.post(`${path}/commands`, {
      commandId: cid(), kind: "object.update", objectId: ring.id, expectedRevision: ring.revision,
      patch: { text: "Moved satellite", x: ring.x + 40 },
    });
    expect(moved.status, moved.text).toBe(200);
    const output = await terminal(":bank\n:revisit 1\n:quit\n");
    expect(output.split("Revisit · How GPS finds you")[0]).toContain("Moved satellite");
    const revisit = output.split("Revisit · How GPS finds you")[1]!;
    expect(revisit).toContain("Mark every point where rings A and B cross");
    expect(revisit).toContain("Original diagram (frozen at sequence ");
    expect(revisit).toContain('Distance ring "Satellite A", center (180, 170), radius 150');
    expect(revisit).toContain(`First answer (preserved)\n  1 mark placed: (${point.x}, ${point.y})`);
    expect(revisit).not.toContain("Moved satellite");
  } finally {
    await close();
  }
});

it("revisits the original saved exchange after canvas edits without writing an attempt", async () => {
  const dir = tempDir();
  const browser = await startHost(dir, { adapter: "demo", tutor: new DemoAdapter(0) });
  const close = await listenForTerminal(dir, browser.port, browser.host.auth);
  async function terminal(script: string): Promise<string> {
    let transcript = "";
    const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
    await runTerminal(await connectTerminal(dir, browser.port), Readable.from([script]), output);
    return transcript;
  }
  try {
    const lesson = await browser.createLesson("How GPS finds you");
    const path = `/api/v1/lessons/${lesson}`;
    const command = async (body: Record<string, unknown>) => {
      const receipt = await browser.post(`${path}/commands`, { commandId: cid(), ...body });
      expect(receipt.status, receipt.text).toBe(200);
      return receipt.json().result;
    };
    const asked = "How does GPS find my position?";
    await browser.send(lesson, asked);
    const original = await browser.waitSettled(lesson);
    expect(await terminal(":bank\n:revisit 1\n:quit\n")).toContain("No saved cards yet.");

    const ids = gpsIds(lesson);
    const point = GPS_FIXTURE.receiver;
    const { object: firstMark } = await command({ kind: "object.create", object: { kind: "mark", ...markBox(point) } });
    const { attempt } = await command({
      kind: "question.submit", questionId: ids.step("ab"), questionVersion: 1, markIds: [firstMark.id],
    });
    expect(attempt.result.correct).toBe(false);
    const followUp = "Explain my first check.";
    await browser.send(lesson, followUp);
    await browser.waitSettled(lesson);
    const ring = original.objects.find(({ id }) => id === ids.ring("a"))!;
    await command({ kind: "object.update", objectId: ring.id, expectedRevision: ring.revision, patch: { text: "Moved satellite", x: ring.x + 40 } });
    await command({ kind: "object.delete", objectId: firstMark.id, expectedRevision: firstMark.revision });
    const before = (await browser.get(`${path}/questions`)).json() as LessonQuestions;
    const snapshot = await browser.snapshot(lesson);
    expect(snapshot.objects).toContainEqual(expect.objectContaining({ id: ring.id, text: "Moved satellite", x: ring.x + 40 }));
    expect(snapshot.objects.filter(({ id, deleted }) => !deleted && id === firstMark.id)).toEqual([]);
    const other = await browser.createLesson("Current lesson");

    const output = await terminal(":lessons\n:open 1\n:draft Keep this draft\n:bank\n:revisit 2\n:revisit 1\n:show\n:quit\n");
    expect(output).toContain("Saved cards\n1. How GPS finds you");
    expect(output).toContain("Use :bank, then :revisit with a listed card number.");
    const [revisit, current] = output.split("Revisit · How GPS finds you\n")[1]!.split("\nCurrent lesson\n");
    expect(revisit).toContain(`Original exchange\n\nYou\n  ${asked}`);
    expect(revisit).toContain("Tutor\n");
    expect(revisit).toContain("Mark every point where rings A and B cross");
    expect(revisit).toContain("Original diagram (frozen at sequence ");
    expect(revisit).toContain('Distance ring "Satellite A", center (180, 170), radius 150');
    expect(revisit).toContain(`Candidate mark at (${point.x}, ${point.y})`);
    expect(revisit).toContain(`First answer (preserved)\n  1 mark placed: (${point.x}, ${point.y})`);
    expect(revisit).toContain(`Tutor correction\n  ${BANK_NOTES["gps.two-rings"]}`);
    expect(revisit).not.toContain("Moved satellite");
    expect(revisit).not.toContain(followUp);
    expect(current).toContain("Message draft\n  Keep this draft");

    expect(before.questions.find(({ question }) => question.id === ids.step("ab"))?.attempts).toEqual([attempt]);
    expect((await browser.get(`${path}/questions`)).json()).toEqual(before);
    expect(await browser.snapshot(lesson)).toEqual(snapshot);
    expect((await browser.snapshot(other)).turns).toEqual([]);
  } finally {
    await close();
  }
});

it.each([false, true])("answers fresh practice from a listed card (lost receipt: %s)", async (dropReceipt) => {
  const dir = tempDir();
  const tutor = new DemoAdapter(0);
  const sendTutor = tutor.send.bind(tutor);
  let releasePractice: (() => void) | undefined;
  tutor.send = (params, sink) => {
    if (params.learner?.practice) releasePractice = () => sendTutor(params, sink);
    else sendTutor(params, sink);
  };
  const browser = await startHost(dir, { adapter: "demo", tutor });
  const close = await listenForTerminal(dir, browser.port, browser.host.auth);
  try {
    const lesson = await browser.createLesson("Adding fractions");
    const path = `/api/v1/lessons/${lesson}`;
    const questionId = fractionIds(lesson).step("add");
    await browser.send(lesson, "How do I add fractions?");
    await browser.waitSettled(lesson);
    const original = await browser.post(`${path}/commands`, {
      commandId: cid(), kind: "question.submit", questionId, questionVersion: 1, answer: "3/7",
    });
    expect(original.status, original.text).toBe(200);
    const saved = await browser.post(`${path}/commands`, { commandId: cid(), kind: "card.save", questionId });
    expect(saved.status, saved.text).toBe(200);
    const { id: cardId } = saved.json().result.card;
    const cardPath = `${path}/cards/${cardId}`;
    await browser.send(lesson, "Explain my first check.");
    const seeded = await browser.waitSettled(lesson);
    const before = (await browser.get(cardPath)).json();
    expect(before.correction?.text).toBe(BANK_NOTES["fractions.convert-and-add"]);
    const other = await browser.createLesson("Another lesson");

    const connection = await connectTerminal(dir, browser.port);
    const saveSelection = (selectedQuestionId: string | null) => connection.api.saveCanvasView(lesson, "web_fixture", {
      viewport: DEFAULT_VIEWPORT, selectedObjectId: null, split: null, selectedQuestionId,
    });
    await saveSelection(questionId);
    const send = connection.api.command;
    const starts: { lessonId: string; command: LessonCommand }[] = [];
    connection.api.command = async <R>(lessonId: string, command: LessonCommand) => {
      const receipt = await send<R>(lessonId, command);
      if (command.kind === "card.practice") {
        starts.push({ lessonId, command });
        if (dropReceipt && starts.length === 1) throw new HttpError(0, "network", "Connection lost.");
      }
      return receipt;
    };

    let transcript = "";
    const input = new PassThrough();
    const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
    const terminal = runTerminal(connection, input, output, { dataDir: dir, reconnect: async () => connection });
    try {
      input.write(":lessons\n:open 1\n:draft Draft in another lesson\n:bank-practice 1\n:bank\n:practice\n:bank-practice 1\n");
      await expect.poll(() => starts.length).toBe(1);
      if (dropReceipt) {
        input.write(":bank-practice 1\n:retry\n");
        await expect.poll(() => starts.length).toBe(2);
        expect(starts[1]).toEqual(starts[0]);
      }
      expect(starts[0]).toMatchObject({ lessonId: lesson, command: { kind: "card.practice", cardId } });
      input.write(":show\n:check 1\n");
      await expect.poll(() => transcript).toContain("The tutor is preparing your practice question.");
      await expect.poll(() => transcript).toContain("No question is open. Use :show to refresh.");
      await expect.poll(() => releasePractice).toBeDefined();
      releasePractice!();
      const snapshot = await browser.waitSettled(lesson);
      expect(snapshot.turns).toHaveLength(seeded.turns.length + 1);

      const opened = (await connection.api.questions(lesson)).questions.filter(({ question }) => question.practiceOf === cardId);
      expect(opened).toHaveLength(1);
      const fresh = opened[0]!.question;
      expect(fresh.skill).toEqual(before.question.skill);
      expect(fresh.prompt).not.toBe(before.question.prompt);

      input.write(":show\n:check 11/12\n:revisit 1\n:open 1\n");
      await expect.poll(() => transcript).toContain("Message draft\n  Draft in another lesson");
      expect(transcript).toContain("Use :bank, then :bank-practice with a listed card number.");
      expect(transcript).toContain("No practice downloads on this device.");
      expect(transcript).toContain(`Question (typed answer, version 1)\n  ${fresh.prompt}`);
      expect(transcript).toContain("Answer checked");
      const revisit = transcript.split("Revisit · Adding fractions")[1]!;
      expect(revisit).toContain("First answer (preserved)\n  3/7");
      expect(revisit).toContain(`Linked practice\n\nPractice 1\n  ${fresh.prompt}`);
      expect(revisit).toContain("Attempt 1 (question version 1)\n  11/12");
      if (dropReceipt) {
        expect(transcript).toContain("Use :retry to resend the same command.");
        expect(transcript).toContain("Use :retry to resolve the pending command first.");
      }

      const { practice, ...preserved } = (await browser.get(cardPath)).json();
      const { practice: earlierPractice, ...originalCard } = before;
      expect(earlierPractice).toEqual([]);
      expect(preserved).toEqual(originalCard);
      expect(practice).toMatchObject([{
        question: { id: fresh.id },
        attempts: [{ number: 1, answer: "11/12", result: { correct: true } }],
      }]);
      expect((await browser.snapshot(other)).turns).toEqual([]);

      const position = transcript.length;
      input.write(":bank-practice 1\n");
      await expect.poll(() => starts.length).toBe(dropReceipt ? 3 : 2);
      await expect.poll(() => transcript.slice(position)).toContain("The tutor is preparing your practice question.");
      await saveSelection(null);
      input.write(":stop\n:draft Let’s continue with the lesson.\n:send\n");
      await expect.poll(() => transcript.slice(position)).toContain("Message sent.");
      await browser.waitSettled(lesson);
      const afterSend = transcript.length;
      input.write(":show\n");
      const firstQuestion = (await connection.api.questions(lesson)).questions[0]!.question;
      await expect.poll(() => transcript.slice(afterSend)).toContain(`Question (typed answer, version 1)\n  ${firstQuestion.prompt}`);
    } finally {
      input.end(":quit\n");
      await terminal;
    }
  } finally {
    await close();
  }
});
