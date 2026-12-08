import { homedir } from "node:os";
import { readFile, readdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DaexAdapter } from "../src/adapters/daex/index.ts";
import { Recorder, type Recorded } from "./recorder.ts";
import { FakeClient } from "./fake-daex.ts";

const MODEL = "anthropic/claude-haiku-5-5";

/** The DAEX adapter called in-process as the host calls it, with the fake SDK underneath. */
function harness(opts: { defaultModel?: string | null; connect?: () => Promise<FakeClient>; cwd?: string; log?: (line: string) => void } = {}) {
  const client = new FakeClient();
  const adapter = new DaexAdapter({
    connect: opts.connect ?? (async () => client),
    cwd: opts.cwd ?? "/tmp/learnt-test-work",
    log: opts.log,
    defaultModel: opts.defaultModel ?? null,
    cancelGraceMs: 30,
    doneGraceMs: 10,
  });
  const recorder = new Recorder(adapter);
  const out = recorder.out;
  const call = (method: string, params: unknown) => recorder.call(method, params);
  const waitFor = (pred: (m: Recorded) => boolean) =>
    new Promise<Recorded>((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        const hit = out.find(pred);
        if (hit) return resolve(hit);
        if (Date.now() - started > 2000) return reject(new Error("timeout"));
        setTimeout(tick, 2);
      };
      tick();
    });
  const terminal = (turnId: string) =>
    waitFor((m) => (m.type === "turn.completed" || m.type === "turn.cancelled" || m.type === "turn.error") && m.turnId === turnId);
  const open = async (lessonId = "L1", model: string | null = null, history: unknown[] = []) => {
    const res = await call("thread.open", { lessonId, model, history });
    if (!res.ok) throw new Error(JSON.stringify(res.error));
    return res.result as { threadId: string; model: string };
  };
  return { client, adapter, out, call, waitFor, terminal, open };
}

describe("daex adapter in-process", () => {
  it("delivers the PNG as typed vision input alongside saved-run context", async () => {
    const cwd = await mkdtemp(join(process.cwd(), "canvas-attachment-test-"));
    const log = vi.fn();
    const h = harness({ cwd, log });
    try {
      const { threadId } = await h.open();
      const sdk = h.client.threadsByKey.get(threadId)!;
      const originalSend = sdk.send.bind(sdk);
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKFYAAAAASUVORK5CYII=", "base64");
      const send = vi.spyOn(sdk, "send").mockImplementation(async (text, options) => {
        const attachment = options?.attachments?.[0];
        expect(attachment).toMatchObject({ type: "image", mimeType: "image/png", bytes: png.byteLength });
        expect(attachment?.path.startsWith(cwd)).toBe(true);
        expect(await readFile(attachment!.path)).toEqual(png);
        return originalSend(text, options);
      });
      const codeRun = {
        id: "run", revision: { objectId: "draft", revision: 2 }, status: "failed",
        source: "const sum = -1;", tests: "", prediction: null, updates: [],
        startedAt: "2026-01-01T00:00:00Z", finishedAt: "2026-01-01T00:00:01Z",
      };
      await h.call("thread.send", {
        threadId, turnId: "visual", text: "Where does the saved run fail in this diagram?",
        context: {
          selection: { kind: "code_run", runId: codeRun.id, preview: "Failed run" },
          selectedObject: null, changes: [], codeRun, visualRegionPng: png,
          visualRegion: { id: "crop", bounds: { x: 0, y: 0, width: 20, height: 20 }, objects: [] },
        },
      });
      expect(await h.terminal("visual")).toMatchObject({ type: "turn.completed" });
      expect(send.mock.calls[0]?.[0]).toContain("Use the attached canvas crop");
      expect(send.mock.calls[0]?.[0]).toContain("Ground your answer in its recorded code revision");
      expect(send.mock.calls[0]?.[0]).toContain(`"codeRun":${JSON.stringify(codeRun)}`);
      expect(send.mock.calls[0]?.[0]).not.toContain("visualRegionPng");
      expect(log).toHaveBeenCalledWith(`Canvas turn input: objects=0 imageBytes=${png.byteLength}`);
      await vi.waitFor(async () => expect(await readdir(cwd)).toEqual([]));
    } finally {
      await h.adapter.dispose();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("reports readiness and only available models in the protocol shape", async () => {
    const h = harness();
    const ready = await h.call("readiness", {});
    expect(ready).toMatchObject({ ok: true, result: { ready: true, adapter: "daex", provider: "claude" } });
    expect((ready as { result: { detail: string } }).result.detail).toContain("Opus");
    const cat = await h.call("catalog", {});
    expect(cat).toMatchObject({
      ok: true,
      result: {
        models: [
          { id: MODEL, provider: "claude", label: "Haiku", efforts: ["low"], demo: false },
          { id: "anthropic/claude-opus-5-5", provider: "claude", label: "Opus", efforts: [], demo: false },
        ],
      },
    });
  });

  it("offers model selection when the configured default is missing on a signed-in machine", async () => {
    const h = harness({ defaultModel: "missing" });
    expect(await h.call("readiness", {})).toMatchObject({ result: { ready: false, detail: expect.stringContaining("Choose an available model") } });
    expect(await h.call("thread.open", { lessonId: "L1", model: null, history: [] })).toMatchObject({
      ok: false, error: { code: "model_unavailable", recoverable: true, recovery: "choose_model" },
    });
    expect((await h.open("L1", MODEL)).model).toBe(MODEL);
  });

  it("opens one DAEX thread per lesson on the default model when the host passes none", async () => {
    const h = harness();
    expect(await h.open("L1")).toEqual({ threadId: "learnt-classroom-L1", model: "anthropic/claude-opus-5-5", classroom: true });
    expect(h.client.openCalls[0]).toMatchObject({
      key: "learnt-classroom-L1",
      opts: { provider: "claude", permissions: { fallback: "deny" } },
    });
    const h2 = harness({ defaultModel: MODEL });
    expect((await h2.open("L2")).model).toBe(MODEL);
  });

  it("releases one-off tutor threads after each turn without removing classroom threads", async () => {
    const h = harness();
    try {
      const classroom = await h.open();
      for (let index = 0; index < 3; index++) {
        const turnId = `selection-${index}`;
        const { threadId } = await h.adapter.openThread({
          lessonId: turnId, role: "consultant", model: MODEL, history: [], transient: true,
        });
        const sink = { delta() {}, completed() {}, error() {}, cancelled() {} };
        await new Promise<void>((resolve, reject) => h.adapter.send({ threadId, turnId, text: "Select cards." }, {
          ...sink, completed: () => resolve(), error: reject, cancelled: reject,
        }));
        await h.adapter.releaseThread(threadId);
        expect(h.client.threadsByKey.size).toBe(1);
        expect(() => h.adapter.send({ threadId, turnId, text: "Select again." }, sink)).toThrow("No thread");
      }
      await h.adapter.releaseThread(classroom.threadId);
      expect(h.client.threadsByKey.has(classroom.threadId)).toBe(true);
    } finally {
      await h.adapter.dispose();
    }
  });

  it("isolates consultant threads and forwards effort, checkpoint and advice on the SDK send", async () => {
    const h = harness();
    try {
      const consultant = await h.adapter.openThread({ lessonId: "L1", model: MODEL, history: [], role: "consultant", contextId: "advice" });
      expect(consultant).toMatchObject({ threadId: "learnt-consultant-L1-advice", classroom: false });
      expect(h.client.openCalls[0]?.opts).toMatchObject({ mcpServers: {}, loadUserMcpServers: false });
      const successor = await h.adapter.openThread({ lessonId: "L1", model: MODEL, history: [], role: "classroom", contextId: "new-context" });
      expect(successor).toMatchObject({ threadId: "learnt-classroom-L1-new-context", classroom: true });
      const thread = h.client.threadsByKey.get(successor.threadId)!;
      await new Promise<void>((resolve, reject) => {
        h.adapter.send({
          threadId: successor.threadId, turnId: "t1", text: "Continue", effort: "low",
          advice: "Use sixths", checkpoint: [{ tool: "create_object", result: { id: "box" } }],
        }, { tool: () => ({ ok: true, value: null }), delta() {}, completed: () => resolve(), error: reject, cancelled: () => reject(new Error("Cancelled")) });
      });
      expect(thread.efforts).toEqual(["low"]);
      expect(thread.sent[0]).toContain("Use sixths");
      expect(thread.sent[0]).toContain('"tool":"create_object"');
    } finally {
      await h.adapter.dispose();
    }
  });

  it("sends interview rules and the current requirements through a transient thread without classroom tools", async () => {
    const h = harness();
    try {
      const { threadId, classroom } = await h.adapter.openThread({
        lessonId: "interview-1", model: MODEL, history: [], role: "consultant", purpose: "interview", transient: true,
      });
      expect(classroom).toBe(false);
      expect(h.client.openCalls[0]?.opts).toMatchObject({
        instructions: { text: expect.stringContaining("the interviewer") },
        mcpServers: {}, loadUserMcpServers: false,
      });
      const text = "Do network timeouts count?";
      const requirements = ["Consider only network timeouts."];
      const thread = h.client.threadsByKey.get(threadId)!;
      const send = vi.spyOn(thread, "send");
      await new Promise<void>((resolve, reject) => {
        h.adapter.send({
          threadId, turnId: "interview-1", text, interview: { kind: "clarification", requirements, history: [] },
          context: { selection: null, selectedObject: null, changes: [], visualRegionPng: new Uint8Array([1]),
            visualRegion: { id: "classroom-crop", bounds: { x: 0, y: 0, width: 20, height: 20 }, objects: [] } },
        }, { delta() {}, completed: () => resolve(), error: reject, cancelled: () => reject(new Error("Cancelled")) });
      });
      const prompt = thread.sent[0];
      expect(prompt).toContain('Return "defer" for requests for guidance');
      expect(prompt).toContain(JSON.stringify({ kind: "clarification", requirements, history: [], request: text }));
      expect(prompt).not.toContain("Lesson canvas context");
      expect(send.mock.calls[0]?.[1]?.attachments).toBeUndefined();
      await h.adapter.releaseThread(threadId);
      expect(h.client.threadsByKey.has(threadId)).toBe(false);
    } finally {
      await h.adapter.dispose();
    }
  });

  it("sends the current teaching prompt and focus override on every managed turn", async () => {
    const h = harness();
    try {
      const { threadId } = await h.adapter.openThread({ lessonId: "lesson", model: MODEL, history: [], managedInstructions: true });
      const config = h.client.openCalls[0]?.opts as { instructions: { text: string } };
      expect(config.instructions.text).toContain("They replace the teaching instructions supplied on earlier turns.");
      expect(config.instructions.text).not.toContain("Teach the learner step by step");
      const thread = h.client.threadsByKey.get(threadId)!;
      for (const [turnId, text] of [["t1", "Ask one question.\n"], ["t2", "Pause after the first example."]]) {
        await new Promise<void>((resolve, reject) => {
          h.adapter.send({
            threadId, turnId: turnId!, text: "Continue",
            instructions: [
              { source: "library prompt", title: "Coach", text: text!, setBy: "learner" },
              { source: "focus override", title: "Fractions", text: "Use sixths.", setBy: "learner" },
            ],
          }, { tool: () => ({ ok: true, value: null }), delta() {}, completed: () => resolve(), error: reject, cancelled: () => reject(new Error("Cancelled")) });
        });
        expect(thread.sent.at(-1)).toContain(`Teaching instructions from the library prompt:\n${text}`);
        expect(thread.sent.at(-1)).toContain("Teaching instructions from the focus override:\nUse sixths.");
      }
      expect(thread.sent.at(-1)).not.toContain("Ask one question.");
    } finally {
      await h.adapter.dispose();
    }
  });

  it("emits one usage-limit failure with a provider reset even if the SDK repeats its notification", async () => {
    const h = harness();
    try {
      const { threadId } = await h.open();
      const thread = h.client.threadsByKey.get(threadId)!;
      const resetAt = "2099-01-01T00:00:00Z";
      thread.script = (turnId) => {
        const meta = { type: "session_meta_updated", usageLimitResume: { turnId, resetAt, state: "paused" } };
        return [
          { ...meta, usageLimitResume: { turnId: "earlier-turn", resetAt } },
          meta, meta,
          { type: "error", turnId, message: "Rate limit", errorInfo: { category: "rate_limit" } },
          { type: "done", turnId, status: "failed" },
        ];
      };
      const error = vi.fn();
      h.adapter.send({ threadId, turnId: "t1", text: "Continue" }, { delta() {}, completed() {}, cancelled() {}, error });
      await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: "rate_limited", resetAt })));
      expect(error).toHaveBeenCalledTimes(1);
      expect(thread.interrupts).toBe(1);
    } finally {
      await h.adapter.dispose();
    }
  });

  it("seeds a new thread with the lesson's history, but not a resumed one", async () => {
    const h = harness();
    const history = [
      { author: "learner", text: "What is entropy?" },
      { author: "tutor", text: "A count of microstates." },
    ];
    const { threadId } = await h.open("L1", MODEL, history);
    const created = h.client.openCalls[0]?.opts as { instructions: { text: string } };
    expect(created.instructions.text).not.toContain("What is entropy?");
    for (const id of ["first", "resumed"]) {
      await new Promise<void>((resolve, reject) => {
        h.adapter.send({ threadId, turnId: id, text: "Continue" }, {
          delta() {}, completed: () => resolve(), cancelled: () => reject(new Error("Cancelled")), error: reject,
        });
      });
      const thread = h.client.threadsByKey.get(threadId)!;
      const prompt = thread.sent.at(-1)!;
      // Formatting guidance is current even when reopening a thread created before Markdown support.
      expect(prompt).toContain("Use Markdown for learner-visible prose");
      expect(prompt.endsWith("\n\nContinue")).toBe(true);
      if (id === "first") {
        expect(prompt).toContain(JSON.stringify(history));
        await h.open("L1", MODEL, history);
      } else {
        expect(prompt).not.toContain(JSON.stringify(history));
      }
    }
    await h.adapter.dispose();
  });

  it("refuses to start a classroom turn with incomplete SDK isolation", async () => {
    const h = harness();
    try {
      const { threadId } = await h.open();
      const thread = h.client.threadsByKey.get(threadId)!;
      thread.mcpCapability = { ...thread.mcpCapability!, strictRequested: false };
      const error = await new Promise((resolve) => {
        h.adapter.send({ threadId, turnId: "t1", text: "Hello" }, {
          tool: () => ({ ok: true, value: null }), delta() {}, completed() {}, cancelled() {}, error: resolve,
        });
      });
      expect(error).toMatchObject({ code: "model_unavailable" });
      h.client.nextThread = () => thread;
      thread.mcpCapability = { ...thread.mcpCapability!, strictRequested: true };
      thread.permissionCapability = { level: "best-effort", mechanism: "fake", residual: "unfiltered reads" };
      expect(await h.call("thread.open", { lessonId: "L1", model: MODEL, history: [] }))
        .toMatchObject({ ok: false, error: { code: "model_unavailable" } });
      expect(thread.sent).toHaveLength(0);
    } finally {
      await h.adapter.dispose();
    }
  });

  it("advertises lesson tools through SDK MCP and binds calls to the active turn", async () => {
    const h = harness();
    try {
      const { threadId } = await h.open();
      const thread = h.client.threadsByKey.get(threadId)!;
      thread.script = () => "hold";
      const tool = vi.fn(({ name }: { name: string }) => name === "read_photo"
        ? { ok: true as const, value: "Selected photo", image: Promise.resolve({ mimeType: "image/png", data: "cGhvdG8=" }) }
        : { ok: true as const, value: { id: "box", revision: 2 } });
      const completed = new Promise<void>((resolve, reject) => {
        h.adapter.send({ threadId, turnId: "t1", text: "Label this", conceptCandidates: [{
          name: "Clock drift", lessonTitle: "Clock lab", quote: "Physical clocks drift over time.",
        }], context: {
          selection: { kind: "object", objectId: "box", revision: 1, preview: "Box · rev 1" },
          selectedObject: null, changes: [], attachments: [{ name: "Worksheet.pdf", page: 4 }],
        } }, { tool, delta() {}, completed: () => resolve(), cancelled: () => reject(new Error("Cancelled")), error: reject });
      });
      await vi.waitFor(() => expect(thread.sent).toHaveLength(1));
      expect(thread.sent[0]).toContain('"objectId":"box","revision":1');
      expect(thread.sent[0]).toContain("call cite_pdf_page after reading it with read_photo");
      expect(thread.sent[0]).toContain("save_glossary_term");
      expect(thread.sent[0]).toContain("call cite_past_concept once");
      expect(thread.sent[0]).toContain('"appearance":1,"name":"Clock drift","lessonTitle":"Clock lab","quote":"Physical clocks drift over time."');
      const config = thread.mcpServers!.classroom!;
      if (config.type !== "http") throw new Error("Expected Streamable HTTP");
      const rpc = (method: string, params?: object, headers: Record<string, string> = config.headers ?? {}) =>
        fetch(config.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 3, method, params }) });
      const listed = await (await rpc("tools/list")).json() as { result: { tools: { name: string }[] } };
      expect(listed.result.tools.map((entry) => entry.name)).toEqual([
        "save_glossary_term", "create_exploration", "read_notebook", "compose_notebook", "read_photo", "cite_pdf_page", "cite_past_concept", "place_photo", "write_transcription", "read_selection", "read_current_objects", "create_object", "update_object", "add_label", "highlight", "move_view",
        "set_teaching_guidance", "propose_study_plan", "propose_study_change", "read_questions", "read_skills", "record_evidence", "ask_question", "read_learner_context", "record_observation", "correct_observation", "list_saved_questions", "save_questionnaire", "save_to_bank",
      ]);
      expect(listed.result.tools.find((entry) => entry.name === "create_object")).toMatchObject({
        inputSchema: { properties: { object: { properties: { kind: { enum: expect.arrayContaining(["ring", "mark"]) } } } } },
      });
      const params = { name: "add_label", arguments: { objectId: "box", expectedRevision: 1, text: "Distance" } };
      expect((await rpc("tools/call", params, {})).status).toBe(401);
      expect((await rpc("tools/call", params, { ...config.headers, Origin: "https://example.com" })).status).toBe(403);
      expect(await (await rpc("tools/call", params)).json()).toMatchObject({
        result: { content: [{ type: "text", text: expect.stringContaining('"revision":2') }] },
      });
      expect(tool).toHaveBeenCalledTimes(1);
      expect(tool).toHaveBeenCalledWith({ name: "add_label", actionId: "3", args: params.arguments });
      expect(await (await rpc("tools/call", { name: "read_photo" })).json()).toMatchObject({
        result: { content: [{ type: "text", text: "Selected photo" }, { type: "image", mimeType: "image/png", data: "cGhvdG8=" }] },
      });
      await rpc("tools/call", { name: "cite_pdf_page", arguments: { attachment: 1 } });
      expect(tool).toHaveBeenLastCalledWith({ name: "cite_pdf_page", actionId: "3", args: { attachment: 1 } });
      await rpc("tools/call", { name: "cite_past_concept", arguments: { appearance: 1 } });
      expect(tool).toHaveBeenLastCalledWith({ name: "cite_past_concept", actionId: "3", args: { appearance: 1 } });
      thread.emit({ type: "done", status: "completed", turnId: "turn-1" });
      await completed;
      expect((await rpc("tools/call", params)).status).toBe(401);
    } finally {
      await h.adapter.dispose();
    }
  });

  it("offers only the coaching tool on the separate Watch along thread", async () => {
    const h = harness();
    try {
      const { threadId } = await h.adapter.openThread({ lessonId: "L1", model: MODEL, history: [], purpose: "coaching" });
      expect(threadId).toBe("learnt-watch-L1");
      const thread = h.client.threadsByKey.get(threadId)!;
      thread.script = () => "hold";
      const tool = vi.fn(() => ({ ok: true as const, value: null }));
      const draft = {
        id: "draft", lessonId: "L1", revision: 2, kind: "text" as const, x: 0, y: 0, width: 300, height: 100,
        text: "Everyone will benefit.", deleted: false, author: "learner" as const, createdBy: "learner" as const,
        createdAt: "now", updatedAt: "now",
      };
      const completed = new Promise<void>((resolve, reject) => h.adapter.send({
        threadId, turnId: "watch-1", text: "Review", coaching: {
          mode: "writing", objective: "Support this claim", draft, deferred: null, allowPause: false,
          replies: [], undoneIssues: [], dismissedIssues: [],
        },
      }, { tool, delta() {}, completed: () => resolve(), cancelled: () => reject(new Error("Cancelled")), error: reject }));
      await vi.waitFor(() => expect(thread.sent).toHaveLength(1));
      expect(thread.sent[0]).toContain('"text":"Everyone will benefit."');
      const config = thread.mcpServers!.classroom!;
      if (config.type !== "http") throw new Error("Expected Streamable HTTP");
      const rpc = (method: string, params?: object) =>
        fetch(config.url, { method: "POST", headers: config.headers, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }) });
      expect(await (await rpc("tools/list")).json()).toMatchObject({ result: { tools: [{ name: "coach_work" }] } });
      expect(await (await rpc("tools/call", { name: "add_label" })).json()).toMatchObject({ result: { isError: true } });
      const args = { kind: "nudge", issue: "claim", message: "What supports this claim?", quote: draft.text };
      await rpc("tools/call", { name: "coach_work", arguments: args });
      expect(tool).toHaveBeenCalledTimes(1);
      expect(tool).toHaveBeenCalledWith({ name: "coach_work", actionId: "7", args });
      thread.emit({ type: "done", status: "completed", turnId: "turn-1" });
      await completed;
      expect((await rpc("tools/list")).status).toBe(401);
    } finally {
      await h.adapter.dispose();
    }
  });

  it("reports a turn as finished inside its terminal sink callback", async () => {
    const h = harness();
    const { threadId } = await h.open();
    const params = { threadId, turnId: "t1", text: "hi" };
    const accepted = await new Promise<boolean>((resolve, reject) => h.adapter.send(params, {
      delta() {},
      completed: () => resolve(h.adapter.cancel(params)),
      cancelled: () => reject(new Error("Unexpected cancellation")),
      error: reject,
    }));
    expect(accepted).toBe(false);
  });

  it("can stop and reuse a thread whose SDK send acknowledgement never arrives", async () => {
    const cwd = await mkdtemp(join(process.cwd(), "canvas-attachment-test-"));
    const h = harness({ cwd });
    try {
      const { threadId } = await h.open();
      const thread = h.client.threadsByKey.get(threadId)!;
      const send = thread.send.bind(thread);
      const stalled = vi.spyOn(thread, "send").mockImplementation(() => new Promise(() => {}));
      await h.call("thread.send", { threadId, turnId: "stalled", text: "hello",
        context: { changes: [], selection: null, selectedObject: null, visualRegionPng: Buffer.from([1]) } });
      await vi.waitFor(() => expect(stalled).toHaveBeenCalled());
      await h.call("thread.cancel", { threadId, turnId: "stalled" });
      expect(await h.terminal("stalled")).toMatchObject({ type: "turn.cancelled" });
      expect(thread.interrupts).toBe(1);
      await vi.waitFor(async () => expect(await readdir(cwd)).toEqual([]));
      thread.send = send;
      await h.call("thread.send", { threadId, turnId: "retry", text: "again" });
      expect(await h.terminal("retry")).toMatchObject({ type: "turn.completed" });
    } finally {
      await h.adapter.dispose();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("releases the thread when the provider refuses the host's stop", async () => {
    const h = harness();
    const { threadId } = await h.open();
    const thread = h.client.threadsByKey.get(threadId)!;
    thread.script = () => "hold";
    thread.interruptBehaviour = "throw";
    await h.call("thread.send", { threadId, turnId: "stopped", text: "hello" });
    await h.call("thread.cancel", { threadId, turnId: "stopped" });
    expect(await h.terminal("stopped")).toMatchObject({ type: "turn.error" });
    thread.script = (turnId) => [{ type: "done", status: "completed", turnId }];
    await h.call("thread.send", { threadId, turnId: "retry", text: "again" });
    expect(await h.terminal("retry")).toMatchObject({ type: "turn.completed" });
  });

  it("streams indexed deltas and a completed message", async () => {
    const h = harness();
    const { threadId } = await h.open();
    expect(await h.call("thread.send", { threadId, turnId: "t1", text: "hi" })).toMatchObject({ ok: true, result: { accepted: true } });
    await h.terminal("t1");
    expect(h.out.filter((m) => m.type.startsWith("turn."))).toEqual([
      { type: "turn.delta", threadId, turnId: "t1", index: 0, text: "Hello" },
      { type: "turn.delta", threadId, turnId: "t1", index: 1, text: " world" },
      { type: "turn.completed", threadId, turnId: "t1", text: "Hello world", model: "anthropic/claude-opus-5-5" },
    ]);
  });

  it("cancels mid-stream: interrupt reaches the SDK and the turn ends cancelled", async () => {
    const h = harness();
    const { threadId } = await h.open();
    const thread = h.client.threadsByKey.get(threadId)!;
    thread.script = () => "hold";
    await h.call("thread.send", { threadId, turnId: "t1", text: "long essay" });
    await h.waitFor((m) => m.type === "response" && m.id === 2);
    await new Promise((r) => setTimeout(r, 5));
    thread.emit({ type: "text", text: "Once", turnId: "turn-1" });
    await h.waitFor((m) => m.type === "turn.delta");
    expect(await h.call("thread.cancel", { threadId, turnId: "t1" })).toMatchObject({ ok: true, result: { cancelled: true } });
    expect(await h.terminal("t1")).toEqual({ type: "turn.cancelled", threadId, turnId: "t1" });
    expect(thread.interrupts).toBe(1);
    expect(await h.call("thread.cancel", { threadId, turnId: "t1" })).toMatchObject({ result: { cancelled: false } });
  });

  it("cancels a turn whose send has not been accepted yet", async () => {
    const h = harness();
    const { threadId } = await h.open();
    const thread = h.client.threadsByKey.get(threadId)!;
    thread.script = () => "hold";
    const send = thread.send.bind(thread);
    let release!: () => void;
    thread.send = (text: string) => new Promise<void>((r) => (release = r)).then(() => send(text));
    await h.call("thread.send", { threadId, turnId: "t1", text: "x" });
    expect(await h.call("thread.cancel", { threadId, turnId: "t1" })).toMatchObject({ result: { cancelled: true } });
    release();
    expect(await h.terminal("t1")).toMatchObject({ type: "turn.cancelled" });
  });

  it("an unknown model is a recoverable protocol error with a recovery hint", async () => {
    const h = harness();
    const res = await h.call("thread.open", { lessonId: "L1", model: "anthropic/claude-nope-9", history: [] });
    expect(res).toMatchObject({
      ok: false,
      error: { code: "model_unavailable", recoverable: true, recovery: "choose_model" },
    });
  });

  it("a provider failure mid-turn becomes turn.error, and the thread keeps working", async () => {
    const h = harness();
    const { threadId } = await h.open();
    const thread = h.client.threadsByKey.get(threadId)!;
    thread.script = (turnId) => [
      { type: "error", message: "You hit your usage limit", errorInfo: { category: "rate_limit" }, turnId },
      { type: "done", turnId, status: "failed" },
    ];
    await h.call("thread.send", { threadId, turnId: "t1", text: "hi" });
    expect(await h.terminal("t1")).toEqual({
      type: "turn.error",
      threadId,
      turnId: "t1",
      error: { code: "rate_limited", message: "You hit your usage limit", recoverable: true, recovery: "retry" },
    });
    thread.script = (turnId) => [{ type: "done", turnId, status: "completed" }];
    await h.call("thread.send", { threadId, turnId: "t2", text: "again" });
    expect(await h.terminal("t2")).toMatchObject({ type: "turn.completed" });
  });

  it("a send the runtime refuses becomes turn.error, not a crash", async () => {
    const h = harness();
    const { threadId } = await h.open();
    h.client.threadsByKey.get(threadId)!.sendError = Object.assign(new Error("socket closed"), { code: "transport_closed" });
    expect(await h.call("thread.send", { threadId, turnId: "t1", text: "hi" })).toMatchObject({ ok: true });
    expect(await h.terminal("t1")).toMatchObject({
      type: "turn.error",
      error: { code: "runtime_disconnected", recoverable: true, recovery: "retry" },
    });
  });

  it("rejects sends to unknown threads and duplicate turn ids", async () => {
    const h = harness();
    expect(await h.call("thread.send", { threadId: "nope", turnId: "t1", text: "hi" })).toMatchObject({
      ok: false,
      error: { code: "unknown_thread", recoverable: false },
    });
    const { threadId } = await h.open();
    h.client.threadsByKey.get(threadId)!.script = () => "hold";
    await h.call("thread.send", { threadId, turnId: "t1", text: "a" });
    expect(await h.call("thread.send", { threadId, turnId: "t1", text: "b" })).toMatchObject({
      ok: false,
      error: { code: "duplicate_turn" },
    });
  });

  it("a runtime that fails to start leaves the adapter answering, not ready", async () => {
    const h = harness({ connect: () => Promise.reject(Object.assign(new Error("no daex"), { code: "binary_not_found" })) });
    expect(await h.call("readiness", {})).toMatchObject({ ok: true, result: { ready: false, detail: "no daex" } });
    expect(await h.call("thread.open", { lessonId: "L1", model: null, history: [] })).toMatchObject({
      ok: false,
      error: { code: "runtime_unavailable", recoverable: false, recovery: "install" },
    });
    await expect(h.adapter.dispose()).resolves.toBeUndefined();
  });

  it("dispose aborts in-flight turns, unsubscribes listeners, and disposes the SDK client", async () => {
    const h = harness();
    const { threadId } = await h.open();
    const thread = h.client.threadsByKey.get(threadId)!;
    thread.script = () => "hold";
    await h.call("thread.send", { threadId, turnId: "t1", text: "hold" });
    await h.waitFor((m) => m.type === "response" && m.id === 2);
    await new Promise((r) => setTimeout(r, 5));
    await h.adapter.dispose();
    expect(h.client.disposed).toBe(true);
    expect(thread.listeners.event.size).toBe(0);
    expect(await h.terminal("t1")).toMatchObject({
      type: "turn.error",
      error: { code: "disposed", recoverable: false },
    });
  });

  it("refuses to reopen a thread while a turn is in flight", async () => {
    const h = harness();
    const { threadId } = await h.open("L1");
    h.client.threadsByKey.get(threadId)!.script = () => "hold";
    await h.call("thread.send", { threadId, turnId: "t1", text: "hold" });
    await new Promise((r) => setTimeout(r, 5));
    const res = await h.call("thread.open", { lessonId: "L1", model: null, history: [] });
    expect(res).toMatchObject({ ok: false, error: { code: "turn_in_flight", recoverable: true } });
    await h.adapter.dispose();
  });

  it("redacts home paths and provider credentials from error messages", async () => {
    const home = homedir();
    const raw = `Invalid API key: sk-ant-secret1234567890 (Bearer tok_abcdef1234567890) at ${home}/Library/learnt/daex`;
    const h = harness({ connect: () => Promise.reject(Object.assign(new Error(raw), { code: "sign_in_failed" })) });
    const ready = await h.call("readiness", {});
    const detail = (ready as { result: { detail: string } }).result.detail;
    expect(detail).not.toContain("sk-ant-secret1234567890");
    expect(detail).not.toContain("tok_abcdef1234567890");
    expect(detail).not.toContain(home);
    expect(detail).toContain("[REDACTED]");
    expect(detail).toContain("~/Library/learnt/daex");
  });
});
