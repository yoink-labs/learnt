import { join } from "node:path";
import { DemoAdapter } from "@learnt/bridge";
import { createHostApi, glossaryExchanges } from "@learnt/protocol";
import { expect, it } from "vitest";
import { CanvasStore } from "../src/canvas.ts";
import { dbPath } from "../src/config.ts";
import { Database, MIGRATIONS } from "../src/db.ts";
import { savePersonalBackup } from "../src/personalBackup.ts";
import { lessonSnapshot } from "../src/protocol.ts";
import { QuestionStore } from "../src/questions.ts";
import { Store } from "../src/store.ts";
import { cid, expectValid, startHost, tempDir, type Running } from "./harness.ts";

const reference = { questionId: "fraction-practice", questionVersion: 2 };
const draft = "Both fractions must count the same units.";
const beforeFreeform = MIGRATIONS.filter(([name]) => !name.startsWith("0051_"));
const priorTerm = {
  term: "Reciprocal",
  definition: "The reciprocal of a number is one divided by that number.",
  example: "The reciprocal of 2 is 1/2.",
};

function seedLibrary(dataDir: string, migrations = MIGRATIONS) {
  const db = new Database(dbPath({ dataDir }));
  try {
    db.migrate(migrations);
    const store = new Store(db);
    const { lessonId } = store.createLesson(cid(), "Fraction practice").receipt;
    const { result } = store.sendMessage(lessonId, { commandId: cid(), kind: "message.send", text: "Can we practice fractions?" }).receipt;
    const turnId = String(result.turnId);
    const questions = new QuestionStore(store, new CanvasStore(store));
    for (const prompt of ["Add 1/4 and 2/3.", "Write 1/4 and 2/3 in twelfths, then add."]) {
      questions.apply(lessonId, {
        commandId: cid(), kind: "question.open", questionId: reference.questionId, prompt,
        criteria: { kind: "numeric", value: 11 / 12, tolerance: 0.0001 },
      }, { author: "tutor", turnId });
    }
    questions.saveDraft(lessonId, reference.questionId, draft);
    store.completeTurn(turnId, `${priorTerm.definition} ${priorTerm.example}`, "demo", { glossary: [priorTerm] });
    return lessonId;
  } finally {
    db.close();
  }
}

function backupApi(host: Running) {
  const token = host.host.auth.redeemNativeLaunch(host.host.auth.issueBootstrap("native"))!.token;
  return createHostApi({ baseUrl: host.origin, headers: () => ({ authorization: `Bearer ${token}` }) });
}

it.each([
  { library: "populated 0047", migrations: MIGRATIONS.filter(([name]) => name < "0048") },
  { library: "populated 0053 before 0051", migrations: beforeFreeform },
  { library: "fresh library", migrations: MIGRATIONS },
])(
  "exports and restores the transcript, glossary and paused question from a $library library",
  async ({ migrations }) => {
    const dataDir = tempDir();
    const lessonId = seedLibrary(dataDir, migrations);
    const host = await startHost(dataDir, { tutor: new DemoAdapter(0) });
    const api = backupApi(host);
    expect(host.host.db.schemaVersion()).toBeGreaterThanOrEqual(51);
    const command = { commandId: cid(), kind: "message.send" as const, text: "What is idempotency?", freeformQuestion: reference };
    await expect(api.command(lessonId, { ...command, purpose: "math_answer" })).rejects.toThrow("requires a conversational message");
    await expect(api.command(lessonId, { ...command, freeformQuestion: { ...reference, questionVersion: 3 } })).rejects.toThrow("could not be found");
    const receipt = await api.command(lessonId, command);
    expect(await api.command(lessonId, command)).toEqual(receipt);
    const snapshot = await host.waitSettled(lessonId);
    expectValid(lessonSnapshot, snapshot);
    expect(snapshot.messages.map(({ text }) => text)).toContain("Can we practice fractions?");
    expect(snapshot.messages.at(-2)?.freeformQuestion).toEqual(reference);
    expect(glossaryExchanges(snapshot.messages).map(({ terms }) => terms[0]?.term)).toEqual(["Reciprocal", "Idempotency"]);
    const questions = await api.questions(lessonId);
    expect(questions.questions[0]).toMatchObject({
      question: { id: reference.questionId, version: 2 }, draft: { text: draft }, attempts: [], evidence: [],
    });

    const path = join(tempDir(), "Fraction practice.learntbackup");
    const saved = await api.savePersonalBackup(path);
    const { preview } = await api.previewPersonalBackup(path);
    expect(preview.fingerprint).toEqual(saved.fingerprint);
    const { dataDir: restoredDir } = await api.restorePersonalBackup(path, preview.fingerprint);
    const restored = await startHost(restoredDir);
    expect(await restored.snapshot(lessonId)).toEqual(snapshot);
    expect(await backupApi(restored).questions(lessonId)).toEqual(questions);
  },
);

it("restores a backup exported before 0051 and opens the preserved question and glossary", async () => {
  const dataDir = tempDir();
  const lessonId = seedLibrary(dataDir, beforeFreeform);
  const path = join(tempDir(), "Before freeform.learntbackup");
  const saved = await savePersonalBackup({ dataDir }, path);
  const host = await startHost(tempDir());
  const { dataDir: restoredDir } = await backupApi(host).restorePersonalBackup(path, saved.fingerprint);
  const restored = await startHost(restoredDir);
  expect(glossaryExchanges((await restored.snapshot(lessonId)).messages)[0]?.terms).toEqual([priorTerm]);
  expect((await backupApi(restored).questions(lessonId)).questions[0]).toMatchObject({
    question: { id: reference.questionId, version: 2 }, draft: { text: draft },
  });
});

it("still rejects a development library that applied 0051 before 0047", async () => {
  const dataDir = tempDir();
  const db = new Database(dbPath({ dataDir }));
  try {
    db.migrate(MIGRATIONS.filter(([name]) => !name.startsWith("0047_")));
    db.migrate();
  } finally {
    db.close();
  }
  const host = await startHost(dataDir);
  const backup = join(tempDir(), "Out of order.learntbackup");
  await expect(backupApi(host).savePersonalBackup(backup)).rejects.toThrow("unexpected tables, columns or indexes");
});
