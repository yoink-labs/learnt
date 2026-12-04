import { describe, expect, it } from "vitest";
import { cid, startHost, tempDir } from "./harness.ts";

describe("lesson equations", () => {
  it("keeps math answers and canvas LaTeX searchable after a restart", async () => {
    const dir = tempDir();
    const first = await startHost(dir);
    const lesson = await first.createLesson();
    const elsewhere = await first.createLesson();
    const path = `/api/v1/lessons/${lesson}`;
    const answer = { commandId: cid(), kind: "message.send", purpose: "math_answer", text: String.raw`$\frac{ x }{2}$` };
    const search = (query: string) => `${path}/equations?q=${encodeURIComponent(query)}`;

    expect((await first.post(`${path}/commands`, { ...answer, text: "plain text" })).status).toBe(400);
    const receipt = await first.post(`${path}/commands`, answer);
    expect(receipt.status).toBe(200);
    expect(first.fake.calls.find(([name]) => name === "thread.send")?.[1].text)
      .toBe(`My math answer: ${answer.text}`);
    await first.waitSettled(lesson);
    expect((await first.post(`${path}/commands`, answer)).json()).toEqual(receipt.json());
    const { purpose: _, ...ordinary } = answer;
    expect((await first.post(`${path}/commands`, ordinary)).status).toBe(409);

    const canvasText = String.raw`Range $$\frac{x}{2} = y$$`;
    const add = await first.post(`${path}/commands`, {
      commandId: cid(), kind: "object.create", objectId: "formula",
      object: { kind: "text", x: 0, y: 0, width: 180, height: 60, text: canvasText },
    });
    expect(add.status, JSON.stringify(add.json())).toBe(200);
    await first.send(elsewhere, answer.text);
    await first.waitSettled(elsewhere);
    await first.stop();

    const host = await startHost(dir, { cookie: first.cookie });
    const snapshot = await host.snapshot(lesson);
    const message = snapshot.messages[0]!;
    expect(message).toMatchObject({ text: answer.text, purpose: "math_answer" });
    expect(snapshot.objects[0]).toMatchObject({ text: canvasText });
    expect((await host.get(search(String.raw` $\frac{x} { 2 }$ `))).json().matches).toEqual([
      { kind: "message", id: message.id, latex: String.raw`\frac{ x }{2}`, display: false },
      { kind: "canvas", id: "formula", latex: String.raw`\frac{x}{2} = y`, display: true },
    ]);
    expect((await host.get(search("x".repeat(2001)))).status).toBe(400);
    expect((await host.get(search("Range"))).json().matches).toEqual([]);
    expect((await host.get(search("$$ $$"))).status).toBe(400);
    expect((await host.post(`${path}/commands`, {
      commandId: cid(), kind: "object.delete", objectId: "formula", expectedRevision: 1,
    })).status).toBe(200);
    expect((await host.get(search("x"))).json().matches).toHaveLength(1);
  });
});
