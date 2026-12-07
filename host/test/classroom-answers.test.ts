import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { Database, MIGRATIONS } from "../src/db.ts";
import { attempt, lessonEvent, lessonQuestions } from "../src/protocol.ts";
import { FakeAdapter } from "./fakes.ts";
import { cid, expectValid, startHost, tempDir } from "./harness.ts";

it("grades each keyed format, preserves written submissions, and replays public versions without private criteria", async () => {
  const dir = tempDir();
  const host = await startHost(dir, { tutor: new FakeAdapter({ auto: false }) });
  const lesson = await host.createLesson("Answer formats");
  const route = `/api/v1/lessons/${lesson}`;
  const command = (fields: object) => host.post(`${route}/commands`, { commandId: cid(), ...fields });
  const { turnId } = (await host.send(lesson, "Ask five questions")).json().result;
  await vi.waitFor(() => expect(host.fake.sinks.has(turnId)).toBe(true));
  const tool = host.fake.sinks.get(turnId)!.tool!;
  const ask = (questionId: string, criteria: object, details = {}) => tool({
    name: "ask_question", actionId: cid(), args: { questionId, prompt: `Answer ${questionId}`, criteria, ...details },
  });
  expect(ask("invalid", { kind: "single_choice", options: ["A", "B"], key: [0, 1] })).toMatchObject({ ok: false });
  expect(ask("invalid", { kind: "multiple_choice", options: ["A", "A "], key: [0] })).toMatchObject({ ok: false });
  expect(ask("invalid", { kind: "multiple_choice", options: ["A", "B"], key: [2] })).toMatchObject({ ok: false });
  expect(ask("bool", { kind: "true_false", key: false })).toMatchObject({ ok: true, value: { criteria: { kind: "true_false" } } });
  expect(ask("single", { kind: "single_choice", options: ["A", "B"], key: [0] })).toMatchObject({ ok: true });
  expect(ask("multi", { kind: "multiple_choice", options: ["A", "B", "C"], key: [0, 2] })).toMatchObject({ ok: true });
  expect(ask("text", { kind: "open_text", rubric: "PRIVATE RUBRIC" })).toMatchObject({ ok: true, value: { canReveal: false } });
  expect(ask("code", { kind: "code", rubric: "PRIVATE CODE RUBRIC" }, { topic: "python", solution: "AUTHORED SOLUTION" })).toMatchObject({ ok: true, value: { canReveal: true } });

  const list = async () => {
    const response = await host.get(`${route}/questions`);
    expect(response.status).toBe(200);
    expectValid(lessonQuestions, response.json());
    expect(response.text).not.toMatch(/PRIVATE|AUTHORED SOLUTION|"key"|"rubric"/);
    return response.json().questions;
  };
  expect(await list()).toHaveLength(5);
  const submit = (questionId: string, input: object) => command({ kind: "question.submit", questionId, questionVersion: 1, ...input });
  expect((await submit("bool", { choices: [1] })).json().result.attempt.result).toMatchObject({ correct: true, labels: ["False"] });
  expect((await submit("single", { choices: [0, 1] })).status).toBe(400);
  expect((await submit("single", { choices: [1] })).json().result.attempt.result.correct).toBe(false);
  expect((await submit("multi", { choices: [2, 2] })).status).toBe(400);
  expect((await submit("multi", { choices: [0] })).json().result.attempt.result.correct).toBe(false);
  const selection = { commandId: cid(), choices: [2, 0] };
  const graded = await submit("multi", selection);
  expect(graded.json().result.attempt.result).toMatchObject({ kind: "choice", correct: true, choices: [2, 0], labels: ["C", "A"] });
  expect((await submit("multi", selection)).json()).toEqual(graded.json());

  const answer = "\n  def square(n):\n\treturn n * n\n";
  const draftRoute = `${route}/questions/code/answer-draft`;
  const saveDraft = () => host.request("PUT", draftRoute, { body: { version: 1, lastAttempt: 0, input: { answer } }, headers: { origin: host.origin } });
  expect((await saveDraft()).status).toBe(200);
  expect((await list()).find((row: { question: { id: string } }) => row.question.id === "code")).toMatchObject({ answerDraft: { answer }, attempts: [] });
  const original = (await submit("code", { answer })).json().result.attempt;
  expectValid(attempt, original);
  expect(original).toMatchObject({ answer, result: { kind: "code", status: "ungraded", correct: false } });
  const saved = (await command({ kind: "card.save", questionId: "code" })).json().result.card;
  expect((await saveDraft()).json().error.code).toBe("answer_draft_stale");
  expect((await list()).find((row: { question: { id: string } }) => row.question.id === "code")).toMatchObject({ status: { status: "unknown" } });
  const written = (await submit("text", { answer: "  A fixed sequence.\n" })).json().result.attempt;
  expect(written).toMatchObject({ answer: "  A fixed sequence.\n", result: { kind: "open_text", status: "ungraded" } });
  const tutorRead = tool({ name: "read_questions", actionId: cid(), args: {} });
  expect(tutorRead).toMatchObject({ ok: true, value: { questions: expect.arrayContaining([expect.objectContaining({
    attempts: [original], gradingCriteria: { kind: "code", rubric: "PRIVATE CODE RUBRIC" },
  })]) } });
  expect(tool({ name: "record_observation", actionId: cid(), args: {
    questionId: "code", topic: "python", skill: { id: "code", label: "Answer code" },
    interpretation: "Returned the product of the argument with itself.", status: "independent",
    evidence: [{ kind: "attempt", id: original.id }],
  } })).toMatchObject({ ok: true, value: { evidence: [{ kind: "attempt", id: original.id }] } });
  const reveal = (questionId: string) => command({ kind: "question.record", questionId, evidence: { kind: "reveal" } });
  expect((await reveal("text")).status).toBe(409);
  expect((await reveal("code")).json().result.evidence.text).toBe("AUTHORED SOLUTION");
  expect(ask("code", { kind: "code", rubric: "REVISED RUBRIC" }, { prompt: "Write an updated function" })).toMatchObject({ ok: true, value: { version: 2 } });
  expect((await submit("code", { answer })).json().error.code).toBe("question_version_stale");

  expect(ask("numeric", { kind: "numeric", value: 42, tolerance: 0 })).toMatchObject({ ok: true });
  const numericAnswer = `${" ".repeat(198)}42`;
  expect((await submit("numeric", { answer: `${numericAnswer} ` })).status).toBe(400);
  expect((await submit("numeric", { answer: numericAnswer })).json().result.attempt).toMatchObject({
    answer: numericAnswer, number: 1, result: { kind: "numeric", correct: true, given: numericAnswer, value: 42 },
  });

  host.fake.release(turnId);
  await host.waitSettled(lesson);
  await host.stop();
  const reopened = await startHost(dir);
  const submitted = (await reopened.get(`${route}/attempts/${original.id}`)).json();
  expect(submitted).toMatchObject({ attempt: original, question: { version: 1, prompt: "Answer code", criteria: { kind: "code" } } });
  const card = (await reopened.get(`${route}/cards/${saved.id}`)).json();
  expect(card).toMatchObject({ firstAttempt: original, question: submitted.question });
  expect(JSON.stringify(card)).not.toMatch(/PRIVATE|REVISED RUBRIC|"rubric"/);
  const socket = await reopened.connect();
  const replay = (await socket.subscribe(lesson, 0)).flatMap((frame) => frame.kind === "event" ? [frame.event] : []);
  await socket.close();
  const opened = replay.filter((event) => event.type === "question.opened");
  expect(opened).toHaveLength(7);
  opened.forEach((event) => expectValid(lessonEvent, event));
  expect(JSON.stringify(opened)).not.toMatch(/PRIVATE|REVISED RUBRIC|AUTHORED SOLUTION|"key"|"rubric"/);
  expect(replay).toContainEqual(expect.objectContaining({ type: "attempt.submitted", result: { attempt: original } }));
});

it("counts answer drafts in lesson deletion previews and rejects confirmation after a draft edit", async () => {
  const host = await startHost(tempDir(), { tutor: new FakeAdapter({ auto: false }) });
  const lesson = await host.createLesson("Draft to review");
  const { turnId } = (await host.send(lesson, "Ask a code question")).json().result;
  await vi.waitFor(() => expect(host.fake.sinks.has(turnId)).toBe(true));
  expect(host.fake.sinks.get(turnId)!.tool!({
    name: "ask_question", actionId: cid(),
    args: { questionId: "code", prompt: "Write a function", criteria: { kind: "code", rubric: "Check the return value." } },
  })).toMatchObject({ ok: true });
  host.fake.release(turnId);
  await host.waitSettled(lesson);

  const draft = `/api/v1/lessons/${lesson}/questions/code/answer-draft`;
  const path = `/api/v1/library/data/lessons/${lesson}`;
  const save = (answer: string) => host.request("PUT", draft, {
    headers: { origin: host.origin }, body: { version: 1, lastAttempt: 0, input: { answer } },
  });
  const remove = (confirmation: string) => host.request("DELETE", path, {
    headers: { origin: host.origin, "if-match": `"${confirmation}"` },
  });
  expect((await save("")).status).toBe(200);
  expect((await host.get(path)).json()).toMatchObject({ drafts: 0 });
  expect((await save("Private draft\n  first")).status).toBe(200);
  const preview = await host.get(path);
  expect(preview.json()).toMatchObject({ drafts: 1, blocked: null });
  expect(preview.text).not.toContain("Private draft");

  expect((await save("Private draft\n  revised")).status).toBe(200);
  const stale = await remove(preview.json().confirmation);
  expect(stale.status).toBe(409);
  expect(stale.json().error.code).toBe("lesson_changed");
  expect((await remove((await host.get(path)).json().confirmation)).status).toBe(200);
});

it("upgrades a populated pre-0048 library and retains versioned references, events and receipts", () => {
  const db = new Database(join(tempDir(), "upgrade.sqlite3"));
  try {
    db.migrate(MIGRATIONS.filter(([name]) => !name.startsWith("0048")));
    db.write(() => {
      db.run("INSERT INTO lessons (id, title, created_at, updated_at, last_sequence) VALUES ('l', 'L', 'a', 'a', 9)");
      const numeric = { kind: "numeric", value: 42, tolerance: 0 };
      const diagram = { kind: "ring_intersection", ringIds: ["a", "b"], tolerance: 2 };
      db.run(`INSERT INTO questions (id, version, lesson_id, kind, prompt, criteria_json, author, command_id, sequence, created_at)
        VALUES ('q', 1, 'l', 'diagram_selection', 'Where?', ?, 'learner', 'q1', 2, 'a'),
               ('q', 2, 'l', 'numeric', 'How many?', ?, 'learner', 'q2', 4, 'a')`, JSON.stringify(diagram), JSON.stringify(numeric));
      db.run(`INSERT INTO bank_cards (id, lesson_id, question_id, question_version, saved_by, command_id, sequence, created_at)
        VALUES ('bank', 'l', 'q', 1, 'learner', 'save', 5, 'a')`);
      db.run(`INSERT INTO questions (id, version, lesson_id, kind, prompt, criteria_json, author, command_id, sequence, created_at, practice_of)
        VALUES ('practice', 1, 'l', 'numeric', 'Again?', ?, 'learner', 'practice', 6, 'a', 'bank')`, JSON.stringify(numeric));
      for (const n of [1, 2]) {
        db.run(`INSERT INTO attempts (id, lesson_id, question_id, question_version, number, canvas_sequence, object_revisions_json,
          selected_json, assistance_json, result_json, command_id, sequence, submitted_at, answer)
          VALUES (?, 'l', 'q', ?, ?, 7, '{}', '[]', '[]', '{}', ?, ?, 'a', ?)`, `a${n}`, n, n, `c${n}`, 7 + n, n === 2 ? "42" : null);
      }
      const result = { question: { id: "q", version: 2, criteria: numeric } };
      db.run("INSERT INTO events VALUES ('l', 4, 'question.opened', 'q2', ?, 'a')", JSON.stringify(result));
      db.run("INSERT INTO command_receipts VALUES ('q2', 'l', 'question.open', 'hash', ?, 'a')", JSON.stringify({ result }));
    });
    const tables = ["questions", "attempts", "bank_cards"];
    const rows = tables.map((table) => db.all(`SELECT * FROM ${table}`));
    expect(db.migrate()).toEqual(["0048_classroom_answer_formats.sql"]);
    expect(tables.map((table) => db.all(`SELECT * FROM ${table}`))).toEqual(rows);
    expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(db.get("PRAGMA foreign_keys")).toMatchObject({ foreign_keys: 1 });
    expect(() => db.run("UPDATE questions SET prompt = 'edited' WHERE id = 'q'")).toThrow("immutable");
    expect(db.get("SELECT result_json FROM events")?.result_json).not.toContain('"value"');
    expect(db.get("SELECT receipt_json FROM command_receipts")?.receipt_json).not.toContain('"value"');
    expect(db.migrate()).toEqual([]);
  } finally {
    db.close();
  }
});
