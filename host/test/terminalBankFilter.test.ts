import { Readable, Writable } from "node:stream";
import { DemoAdapter } from "@learnt/bridge";
import { type LessonQuestions, type StudyCommand, type StudyCommandResult } from "@learnt/protocol";
import { expect, it } from "vitest";
import { runTerminal } from "../src/terminal.ts";
import { connectTerminal, listenForTerminal } from "../src/terminalLaunch.ts";
import { cid, startHost, tempDir } from "./harness.ts";

it("searches saved cards by topic, lesson, and goal and numbers the latest results", async () => {
  const dir = tempDir();
  const host = await startHost(dir, { adapter: "demo", tutor: new DemoAdapter(0) });
  const close = await listenForTerminal(dir, host.port, host.host.auth);
  try {
    async function study(command: StudyCommand): Promise<StudyCommandResult> {
      const response = await host.post("/api/v1/study/commands", command);
      expect(response.status, response.text).toBe(200);
      return response.json().result;
    }

    async function seedCard(title: string, goal: string, skillId: string, message: string) {
      const deadline = new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10);
      const { goalId } = await study({
        commandId: cid(), kind: "study.import",
        timing: { deadline, timezone: "UTC", availability: Array(7).fill(60) },
        share: {
          format: "learnt.study-plan", version: 1, timeline: { kind: "flexible" },
          target: { title: goal, description: "Review the basics.", deadline, timezone: "UTC" },
          proposal: {
            summary: "Review the basics.", sources: [{ kind: "official", title: "Guide", url: "https://example.com" }],
            activities: [{ id: "basics", title, skillId, description: message, minutes: 25, sourceIndexes: [0] }],
          },
        },
      });
      const { sessionLessonId: lessonId } = await study({ commandId: cid(), kind: "study.start", goalId, activityId: "basics" });
      if (!lessonId) throw new Error("Expected the study activity to open a lesson.");
      expect((await host.send(lessonId, message)).status).toBe(200);
      await host.waitSettled(lessonId);
      const path = `/api/v1/lessons/${lessonId}`;
      const { questions } = (await host.get(`${path}/questions`)).json() as LessonQuestions;
      const { question } = questions[0]!;
      const saved = await host.post(`${path}/commands`, { commandId: cid(), kind: "card.save", questionId: question.id });
      expect(saved.status, saved.text).toBe(200);
      return { lessonId, cardId: saved.json().result.card.id, question };
    }

    const maths = await seedCard("Sharing equally", "Kitchen maths", "fractions.common-denominator", "How do I add fractions?");
    const navigation = await seedCard("Locating a receiver", "Field survey", "gps.two-rings", "How does GPS find my position?");
    expect(maths.question.topic).toBe("fractions");
    expect(navigation.question.topic).toBe("gps");

    const connection = await connectTerminal(dir, host.port);
    const before = (await connection.api.bank()).cards;
    expect(before.map(({ card }) => card.id)).toEqual([navigation.cardId, maths.cardId]);
    let transcript = "";
    const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
    const actions: string[] = [];
    const revisit = connection.api.revisitCard;
    connection.api.revisitCard = (lessonId, cardId) => {
      actions.push(`revisit ${lessonId} ${cardId}`);
      return revisit(lessonId, cardId);
    };
    const command = connection.api.command;
    connection.api.command = (lessonId, request) => {
      if (request.kind === "card.practice") actions.push(`practice ${lessonId} ${request.cardId}`);
      return command(lessonId, request);
    };
    await runTerminal(connection, Readable.from([
      ":bank\n:bank FRACTIONS\n:bank Locating receiver\n:bank Kitchen Maths\n:revisit 1\n:bank-practice 1\n",
      ":bank no-such-card\n:revisit 1\n:bank-practice 1\n:bank\n:quit\n",
    ]), output);

    const lists = [...transcript.matchAll(/^Saved cards\n([\s\S]*?)^Use :revisit/gm)].map(([, rows]) =>
      rows!.split("\n").filter((row) => /^\d+\./.test(row)));
    const fullList = ["1. Locating a receiver", "2. Sharing equally"];
    expect(lists).toEqual([fullList, ["1. Sharing equally"], ["1. Locating a receiver"], ["1. Sharing equally"], fullList]);
    expect(transcript).toContain("Revisit · Sharing equally");
    expect(transcript).toContain("No saved cards match. Use :bank to list all saved cards.");
    expect(transcript).toContain("Use :bank, then :revisit with a listed card number.");
    expect(transcript).toContain("Use :bank, then :bank-practice with a listed card number.");
    expect(actions).toEqual([
      `revisit ${maths.lessonId} ${maths.cardId}`,
      `practice ${maths.lessonId} ${maths.cardId}`,
    ]);
    await host.waitSettled(maths.lessonId);
    const { practice } = await revisit(maths.lessonId, maths.cardId);
    expect(practice.map(({ question }) => question.practiceOf)).toEqual([maths.cardId]);
  } finally {
    await close();
  }
});
