import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { FakeAdapter } from "./fakes.ts";
import { cid, expectValid, startHost, tempDir } from "./harness.ts";
import { lessonEvent, lessonSnapshot } from "../src/protocol.ts";

it("keeps an exact PDF citation and glossary on a reply that consumed a canvas crop", async () => {
  const dir = tempDir();
  const term = {
    term: "Tension",
    definition: "Tension is a pulling force.",
    example: "A rope holds a hanging load.",
  };
  const tutor = new FakeAdapter({ auto: false, reply: term.definition + " " + term.example });
  let host = await startHost(dir, { tutor });
  const lessonId = await host.createLesson("Pulley systems");
  const command = async (body: Record<string, unknown>) => {
    const response = await host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), ...body });
    expect(response.status, response.text).toBe(200);
    return response.json().result;
  };
  const { objectId } = await command({
    kind: "object.create",
    object: { kind: "rect", x: 40, y: 50, width: 180, height: 100, text: "Rope and load" },
  });
  const bytes = await sharp({ create: { width: 55, height: 80, channels: 3, background: "#eeffff" } }).png().toBuffer();
  const uploaded = await fetch(host.origin + "/api/v1/assets", {
    method: "POST",
    headers: { "content-type": "image/png", origin: host.origin, cookie: "learnt_session=" + host.cookie },
    body: new Uint8Array(bytes),
  });
  expect(uploaded.status).toBe(200);
  const { hash } = await uploaded.json() as { hash: string };
  const selection = { kind: "object", objectId, revision: 1 };
  const attachment = { hash, name: "Mechanics.pdf", page: 4, source: "web" };
  const baseline = await host.snapshot(lessonId);
  const { turnId } = await command({
    kind: "message.send", text: "Explain this diagram using page 4.", selection, attachments: [attachment],
  });
  await vi.waitFor(() => expect(tutor.held.has(turnId)).toBe(true));
  const captured = tutor.held.get(turnId)!.context;
  expect(captured?.visualRegion?.objects).toContainEqual({ objectId, revision: 1 });
  expect(await sharp(captured!.visualRegionPng!).metadata()).toMatchObject({ format: "png" });
  const tool = tutor.sinks.get(turnId)!.tool!;
  const read = tool({ name: "read_photo", actionId: cid(), args: { attachment: 1 } });
  expect(read.ok && await read.image).toMatchObject({ mimeType: "image/jpeg" });
  expect(tool({ name: "save_glossary_term", actionId: cid(), args: term })).toMatchObject({ ok: true });
  expect(tool({ name: "cite_pdf_page", actionId: cid(), args: { attachment: 1 } })).toMatchObject({ ok: true });
  tutor.release(turnId);
  const reply = (await host.waitSettled(lessonId)).messages.at(-1)!;
  expect(reply).toMatchObject({ glossary: [term], pdfCitations: [{ hash, name: attachment.name, page: attachment.page }] });

  const followUp = await command({ kind: "message.send", text: "Tell me more about this diagram.", selection });
  await vi.waitFor(() => expect(tutor.held.has(followUp.turnId)).toBe(true));
  const repeated = tutor.held.get(followUp.turnId)!.context;
  expect(repeated?.visualRegion).toEqual(captured?.visualRegion);
  expect(repeated?.visualRegionPng).toBeUndefined();
  tutor.release(followUp.turnId);
  const settled = await host.waitSettled(lessonId);
  expect(settled.messages.at(-1)).not.toHaveProperty("pdfCitations");
  expect(settled.messages.at(-1)).not.toHaveProperty("glossary");

  const { cookie, port } = host;
  await host.stop();
  host = await startHost(dir, { cookie, port });
  const reopened = await host.snapshot(lessonId);
  expectValid(lessonSnapshot, reopened);
  expect(reopened.messages.find(({ id }) => id === reply.id)).toEqual(reply);
  const socket = await host.connect();
  try {
    const frames = await socket.subscribe(lessonId, baseline.latestSequence);
    const completed = frames.find((frame) => frame.kind === "event" && frame.event.type === "turn.completed");
    expect(completed).toMatchObject({ event: { result: { message: reply } } });
    if (completed?.kind === "event") expectValid(lessonEvent, completed.event);
  } finally {
    await socket.close();
  }
});
