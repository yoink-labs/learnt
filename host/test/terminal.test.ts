import { Readable, Writable } from "node:stream";
import { DemoAdapter, FRACTIONS_FIXTURE, GPS_FIXTURE } from "@learnt/bridge";
import { commonIntersections, type LessonQuestions } from "@learnt/protocol";
import { expect, it } from "vitest";
import { runTerminal } from "../src/terminal.ts";
import { connectTerminal, listenForTerminal } from "../src/terminalLaunch.ts";
import { startHost, tempDir } from "./harness.ts";

async function classroom() {
  const dir = tempDir();
  const browser = await startHost(dir, { adapter: "demo", tutor: new DemoAdapter(0) });
  const close = await listenForTerminal(dir, browser.port, browser.host.auth);
  async function terminal(script: string) {
    let transcript = "";
    const output = new Writable({ write(chunk, _encoding, done) { transcript += chunk.toString(); done(); } });
    await runTerminal(await connectTerminal(dir, browser.port), Readable.from([script]), output);
    return transcript;
  }
  return { browser, close, terminal };
}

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

    const transcript = await terminal(":check \\frac{12}{1}\n:quit\n");
    expect(transcript).toContain(FRACTIONS_FIXTURE.sum);
    expect(transcript).toContain("Answer checked");
    const after = (await browser.get(`/api/v1/lessons/${lesson}/questions`)).json() as LessonQuestions;
    expect(after.questions[0]?.attempts[0]).toMatchObject({
      questionId: question.id, questionVersion: question.version, answer: "\\frac{12}{1}", result: { correct: true },
    });
  } finally {
    await close();
  }
});
