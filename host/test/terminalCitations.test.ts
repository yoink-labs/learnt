import { PassThrough, Writable } from "node:stream";
import { HttpError } from "@learnt/protocol";
import { expect, it } from "vitest";
import { runTerminal } from "../src/terminal.ts";
import { connectTerminal, listenForTerminal } from "../src/terminalLaunch.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, startHost, tempDir } from "./harness.ts";

it.each([
  { interruptSave: false, retrySource: false },
  { interruptSave: true, retrySource: false },
  { interruptSave: false, retrySource: true },
])("inspects a cited exchange and resumes with the draft preserved ($interruptSave, $retrySource)", async ({ interruptSave, retrySource }) => {
  const dir = tempDir();
  const tutor = new FakeAdapter({ reply: "Write **one half** as three sixths." });
  const browser = await startHost(dir, { tutor });
  const { host, port } = browser;
  const close = await listenForTerminal(dir, port, host.auth);
  const input = new PassThrough();
  let run: Promise<void> | undefined;
  try {
    const earlier = await browser.createLesson("Adding fractions");
    if (retrySource) tutor.opts.failSend = new Error("Fixture tutor failed.");
    await browser.send(earlier, "How do I write one half in sixths?");
    const first = await browser.waitSettled(earlier);
    const cited = first.messages[0]!;
    if (retrySource) {
      expect(first.turns[0]).toMatchObject({ status: "failed", learnerMessageId: cited.id });
      tutor.opts.failSend = undefined;
      const retry = await browser.post(`/api/v1/lessons/${earlier}/commands`, {
        commandId: cid(), kind: "turn.retry", turnId: cited.turnId,
      });
      expect(retry.status, retry.text).toBe(200);
      const settled = await browser.waitSettled(earlier);
      expect(settled.messages[1]).toMatchObject({ author: "tutor", turnId: retry.json().result.turnId });
      expect(settled.messages[1]?.turnId).not.toBe(cited.turnId);
    }
    tutor.opts.reply = "A whole is six sixths.";
    await browser.send(earlier, "What about a whole?");
    await browser.waitSettled(earlier);

    const current = await browser.createLesson("Comparing fractions");
    tutor.auto = false;
    const { turnId } = (await browser.send(current, "How can I compare one half and two thirds?")).json().result;
    await expect.poll(() => tutor.sinks.has(turnId)).toBe(true);

    const connection = await connectTerminal(dir, port);
    const saveReading = connection.api.saveReading;
    let interruptNext = interruptSave;
    connection.api.saveReading = async (lessonId, update) => {
      if (interruptNext && update.draft) {
        interruptNext = false;
        throw new HttpError(0, "network", "Draft save interrupted.");
      }
      return saveReading(lessonId, update);
    };
    let transcript = "";
    const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
    run = runTerminal(connection, input, output);
    await expect.poll(() => transcript).toContain("Comparing fractions\n\nTranscript");

    // Seed the same completion event used by the host for live delivery and snapshot restore.
    host.bus.publish(host.store.completeTurn(turnId, "Rewrite both fractions in sixths.", "fake", {
      relatedLesson: { lessonId: earlier, lessonTitle: "Adding fractions", messageId: cited.id },
    }));
    tutor.release(turnId);
    const actions = "Earlier material · Adding fractions · :source 1\n  Resume lesson · :resume-lesson 1";
    await expect.poll(() => transcript).toContain(`Tutor\n  Rewrite both fractions in sixths.\n  ${actions}`);
    expect(transcript).not.toMatch(/[\x1b\x9b]/);

    const draft = "I want to compare the numerators next.";
    const beforeInspect = transcript.length;
    input.write(`:draft ${draft}\n:source 1\n:show\n`);
    await expect.poll(() => transcript.slice(beforeInspect)).toContain(`Message draft\n  ${draft}`);
    const inspected = transcript.slice(beforeInspect);
    expect(inspected).toContain("Cited exchange\n  Adding fractions\nYou\n  How do I write one half in sixths?\nTutor\n  Write one half as three sixths.");
    expect(inspected).not.toContain("What about a whole?");
    expect(inspected).toContain("Comparing fractions\n\nTranscript");
    expect(inspected).toContain(actions);
    expect(host.reading.get(earlier, "terminal").openedAt).toBeNull();
    expect(host.reading.continuePreview("terminal").lesson?.id).toBe(current);

    const beforeResume = transcript.length;
    input.write(":resume-lesson 1\n");
    await expect.poll(() => transcript.slice(beforeResume)).toContain("Adding fractions\n\nTranscript");
    expect(host.reading.get(earlier, "terminal").openedAt).not.toBeNull();
    expect(host.reading.get(current, "terminal").draft).toBe(draft);

    const beforeReturn = transcript.length;
    input.write(":lessons\n:open 1\n");
    await expect.poll(() => transcript.slice(beforeReturn)).toContain(`Message draft\n  ${draft}`);
    expect(transcript.slice(beforeReturn)).toContain("Comparing fractions\n\nTranscript");

    host.db.write(() => host.db.run("DELETE FROM messages WHERE id = ?", cited.id));
    const beforeMissing = transcript.length;
    input.end(":source 1\n:resume-lesson 1\n:show\n:quit\n");
    await run;
    expect(transcript.slice(beforeMissing).match(/The cited exchange is no longer available\./g)).toHaveLength(2);
    expect(transcript.slice(beforeMissing)).toContain("Comparing fractions\n\nTranscript");
  } finally {
    input.end();
    try {
      await run;
    } finally {
      await close();
    }
  }
});
