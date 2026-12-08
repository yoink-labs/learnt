import { Readable, Writable } from "node:stream";
import { createHostApi, HttpError, type PracticeUpload } from "@learnt/protocol";
import { expect, it } from "vitest";
import { runTerminal } from "../src/terminal.ts";
import { connectTerminal, listenForTerminal, type TerminalConnection } from "../src/terminalLaunch.ts";
import { cid, startHost, tempDir } from "./harness.ts";

it("answers a frozen single-choice download offline and syncs it once after a lost receipt", async () => {
  const dataDir = tempDir();
  const host = await startHost(dataDir);
  const lesson = await host.createLesson("Safe retries");
  const { turnId } = (await host.send(lesson, "How do retries avoid duplicate payments?")).json().result;
  await host.waitSettled(lesson);
  const questionId = "retry_choice";
  const prompt = "Which key should you send when retrying a payment?";
  const explanation = "The original key lets the server recognize the same payment.";
  const open = (options: string[], key: number, solution: string) => host.host.questions.apply(lesson, {
    kind: "question.open", commandId: cid(), questionId, prompt, solution,
    criteria: { kind: "single_choice", options, key: [key] },
  }, { author: "tutor", turnId });

  async function terminal(script: string, connection: TerminalConnection, reconnect = async () => connection) {
    let transcript = "";
    const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
    await runTerminal(connection, Readable.from([script + "\n:quit\n"]), output, { dataDir, reconnect });
    return transcript;
  }

  open(["A new key", "The original key", "No key"], 1, explanation);
  expect((await host.post(`/api/v1/lessons/${lesson}/commands`, {
    kind: "card.save", commandId: cid(), questionId,
  })).status).toBe(200);
  const close = await listenForTerminal(dataDir, host.port, host.host.auth);
  try {
    const connection = await connectTerminal(dataDir, host.port);
    const downloaded = await terminal(":practice Safe retries\n:download 1", connection);
    expect(downloaded).toContain("Use :download with the card numbers you want.");
    expect(downloaded).toContain("Use :practice-answer with one option number.");
    open(["The original key", "A new key", "No key"], 0, "The original key is now the first option.");
  } finally {
    await close();
  }
  await host.stop();

  const offline = {
    api: createHostApi({ baseUrl: host.origin }),
    headers: { authorization: "" },
    eventsUrl: `ws://127.0.0.1:${host.port}/api/v1/events`,
  };
  const reconnectOffline = () => connectTerminal(dataDir, host.port);
  const numbered = /1\.\n\s+A new key\n\s+2\.\n\s+The original key\n\s+3\.\n\s+No key/;
  const answered = await terminal([
    ":practice-open 1",
    ":practice-answer 4",
    ":practice-next",
    ":practice-answer 1 2",
    ":practice-answer 2",
    ":practice-reveal",
  ].join("\n"), offline, reconnectOffline);
  expect(answered).toContain("Mac unreachable.");
  expect(answered).toMatch(numbered);
  expect(answered.match(/Select one option\./g)).toHaveLength(2);
  expect(answered).toContain("Save an answer first.");
  expect(answered.indexOf("Explanation unopened")).toBeLessThan(answered.indexOf(explanation));
  expect(answered).toContain("Explanation opened after answering.");

  const resumed = await terminal(":practice-open 1\n:practice-next", offline, reconnectOffline);
  expect(resumed).toMatch(numbered);
  expect(resumed).toContain(explanation);
  expect(resumed).toContain("Explanation opened after answering.");
  expect(resumed).toContain("Answers are waiting to sync.");

  const restarted = await startHost(dataDir);
  const closeRestarted = await listenForTerminal(dataDir, restarted.port, restarted.host.auth);
  try {
    const connection = await connectTerminal(dataDir, restarted.port);
    const upload = connection.api.practiceUpload;
    const uploads: PracticeUpload[] = [];
    connection.api.practiceUpload = async (value) => {
      uploads.push(value);
      const receipt = await upload(value);
      if (uploads.length === 1) throw new HttpError(0, "network", "Lost upload receipt.");
      return receipt;
    };
    const synced = await terminal(":practice\n:practice-sync\n:practice", connection);
    expect(synced).toContain("1 pending\nAll answers synced.\n1. Safe retries · 0 remaining · 0 pending");
    expect(uploads).toHaveLength(2);
    expect(uploads[0]).toEqual(uploads[1]);
    expect(uploads[0]).toMatchObject({ questionVersion: 1, answer: { choices: [1] }, revealOrder: "after" });
    const { questions } = await connection.api.questions(lesson);
    const state = questions.find(({ question }) => question.id === questionId)!;
    expect(state.question.version).toBe(2);
    expect(state.attempts).toEqual([expect.objectContaining({
      id: uploads[0]!.attemptId, questionVersion: 1, assistance: [],
      result: expect.objectContaining({ choices: [1], correct: true }),
      offline: { downloadId: uploads[0]!.downloadId, revealOrder: "after" },
    })]);
    expect(state.evidence).toEqual([expect.objectContaining({
      kind: "reveal", questionVersion: 1, text: explanation,
    })]);
    expect(state.attempts[0]!.sequence).toBeLessThan(state.evidence[0]!.sequence);
  } finally {
    await closeRestarted();
  }
});
