import { EventEmitter, once } from "node:events";
import type { TutorPrompt, TurnSink } from "@learnt/bridge";
import sharp from "sharp";
import { expect, it } from "vitest";
import { FakeAdapter } from "./fakes.ts";
import { cid, expectValid, startHost, tempDir } from "./harness.ts";
import { lessonEvent, lessonSnapshot } from "../src/protocol.ts";

const deliveryTimeoutMs = 8_000;

class SignalingTutor extends FakeAdapter {
  readonly deliveries = new EventEmitter<{ delivery: [TutorPrompt, TurnSink] }>();

  override send(prompt: TutorPrompt, sink: TurnSink): void {
    super.send(prompt, sink);
    this.deliveries.emit("delivery", prompt, sink);
  }
}

it("keeps an exact PDF citation and glossary on a reply that consumed a canvas crop", async () => {
  const dir = tempDir();
  const term = {
    term: "Tension",
    definition: "Tension is a pulling force.",
    example: "A rope holds a hanging load.",
  };
  const tutor = new SignalingTutor({ auto: false, reply: term.definition + " " + term.example });
  let host = await startHost(dir, { tutor });
  const lessonId = await host.createLesson("Pulley systems");
  const command = async (body: Record<string, unknown>) => {
    const response = await host.post(`/api/v1/lessons/${lessonId}/commands`, { commandId: cid(), ...body });
    expect(response.status, response.text).toBe(200);
    return response.json().result;
  };
  const sendToTutor = async (text: string, options: Record<string, unknown>) => {
    const abort = new AbortController();
    const delivery = (once(tutor.deliveries, "delivery", { signal: abort.signal }) as Promise<[TutorPrompt, TurnSink]>)
      .catch((error: unknown) => { throw abort.signal.reason ?? error; });
    const timeout = setTimeout(() => {
      abort.abort(new Error(`Fake tutor did not receive "${text}" for lesson ${lessonId} within ${deliveryTimeoutMs} ms.`));
    }, deliveryTimeoutMs);
    try {
      const [{ turnId }, [prompt, sink]] = await Promise.all([
        command({ kind: "message.send", text, ...options }),
        delivery,
      ]);
      expect(prompt.turnId).toBe(turnId);
      expect(tutor.held.get(turnId)).toBe(prompt);
      return { turnId, context: prompt.context, sink };
    } finally {
      clearTimeout(timeout);
      abort.abort();
    }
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
  const { turnId, context: captured, sink } = await sendToTutor("Explain this diagram using page 4.", {
    selection, attachments: [attachment],
  });
  expect(captured?.visualRegion?.objects).toContainEqual({ objectId, revision: 1 });
  expect(await sharp(captured!.visualRegionPng!).metadata()).toMatchObject({ format: "png" });
  const tool = sink.tool!;
  const read = tool({ name: "read_photo", actionId: cid(), args: { attachment: 1 } });
  expect(read.ok && await read.image).toMatchObject({ mimeType: "image/jpeg" });
  expect(tool({ name: "save_glossary_term", actionId: cid(), args: term })).toMatchObject({ ok: true });
  expect(tool({ name: "cite_pdf_page", actionId: cid(), args: { attachment: 1 } })).toMatchObject({ ok: true });
  tutor.release(turnId);
  const reply = (await host.waitSettled(lessonId)).messages.at(-1)!;
  expect(reply).toMatchObject({ glossary: [term], pdfCitations: [{ hash, name: attachment.name, page: attachment.page }] });

  const followUp = await sendToTutor("Tell me more about this diagram.", { selection });
  const repeated = followUp.context;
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
}, 25_000);
