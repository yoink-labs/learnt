import { Readable, Writable } from "node:stream";
import { BANK_NOTES, DemoAdapter, GPS_FIXTURE, gpsIds } from "@learnt/bridge";
import { markBox, type LessonQuestions } from "@learnt/protocol";
import { expect, it } from "vitest";
import { runTerminal } from "../src/terminal.ts";
import { connectTerminal, listenForTerminal } from "../src/terminalLaunch.ts";
import { cid, startHost, tempDir } from "./harness.ts";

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
