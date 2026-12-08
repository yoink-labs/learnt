import { describe, expect, it } from "vitest";
import {
  DEFAULT_PROMPT_ID, DEFAULT_PROMPT_TEXT, renderLearnerContext,
  type SettingsCommand, type SettingsEdit, type SettingsSnapshot, type TutorRouting,
} from "@learnt/protocol";
import { cid, startHost, tempDir, type Running } from "./harness.ts";
import { RoutingFake, models, question } from "./routing-fake.ts";

const base = "/api/v1/settings";
const read = async (host: Running): Promise<SettingsSnapshot> => (await host.get(base)).json();
const send = (host: Running, edit: SettingsEdit, expectedSequence: number, commandId = cid()) =>
  host.post(`${base}/commands`, { ...edit, expectedSequence, commandId } satisfies SettingsCommand);
const choices = {
  haiku: { modelId: "haiku", effort: "low" },
  sonnet: { modelId: "sonnet", effort: "medium" },
  opus: { modelId: "opus", effort: "high" },
};
const defaultRoute: TutorRouting = {
  tutors: [choices.haiku, choices.opus, choices.sonnet],
  consultant: choices.opus, auto: true, fallbackOnProviderFailure: true, backgroundModel: "reader",
};

describe("library Settings", () => {
  it("authenticates snapshots, commands, effective instructions and event replay and rejects cross-origin edits", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    for (const path of ["", "/instructions", "/events?after=0"]) expect((await host.get(base + path)).status).toBe(401);
    const edit = { kind: "profile.set", key: "displayName", value: "Alex" } as const;
    expect((await send(host, edit, 0)).status).toBe(401);
    await host.signIn();
    expect((await host.request("POST", `${base}/commands`, {
      headers: { origin: "https://foreign.test" }, body: { ...edit, expectedSequence: 0, commandId: cid() },
    })).status).toBe(403);
    expect((await read(host)).sequence).toBe(0);
  });

  it("commits changes, events and receipts once, rejects stale writes, and replays across restart", async () => {
    const dir = tempDir();
    const host = await startHost(dir);
    const edit = { kind: "profile.set", key: "displayName", value: "Alex" } as const;
    const commandId = cid();
    const before = await read(host);
    expect(before.profileSetBy.displayName).toBe("default");
    const first = await send(host, edit, 0, commandId);
    expect(first.status).toBe(200);
    expect(first.json()).toMatchObject({
      commandId, sequence: 1, result: { type: "settings.changed", schemaVersion: 1, sequence: 1, result: edit, setBy: "learner" },
    });
    expect((await send(host, { ...edit, value: "Other" }, 0, commandId)).json().error.code).toBe("command_id_reused");
    expect((await send(host, { ...edit, value: "A stale edit" }, 0)).json().error).toMatchObject({ code: "stale_revision", sequence: 1 });
    const saved = await read(host);
    expect(saved.profile.displayName).toBe("Alex");
    expect(saved.profileSetBy.displayName).toBe("learner");
    expect((await host.get(`${base}/events?after=0`)).json()).toEqual({ events: [first.json().result], latestSequence: 1 });
    expect((await host.get(`${base}/events?after=1`)).json()).toEqual({ events: [], latestSequence: 1 });
    await host.stop();
    const reopened = await startHost(dir, { cookie: host.cookie });
    expect((await send(reopened, edit, 0, commandId)).json()).toEqual(first.json());
    expect((await send(reopened, { ...edit, value: null }, 1)).status).toBe(200);
    expect(await read(reopened)).toMatchObject({ sequence: 2, profile: { displayName: "" }, profileSetBy: { displayName: "default" } });
  });

  it("rejects a classroom routing edit when Settings changes during catalog lookup", async () => {
    const tutor = new RoutingFake(() => {});
    const host = await startHost(tempDir(), { tutor });
    let entered!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    tutor.catalog = async () => {
      entered();
      await waiting;
      return models;
    };
    const classroom = host.request("PUT", "/api/v1/tutor/routing", {
      headers: { origin: host.origin }, body: defaultRoute,
    });
    await started;
    tutor.catalog = async () => models;
    const routing = { ...defaultRoute, fallbackOnTimeout: false };
    try {
      expect((await send(host, { kind: "routing.set", routing }, 0)).status).toBe(200);
    } finally { release(); }
    expect((await classroom).status).toBe(409);
    expect((await read(host)).tutor.routing).toEqual(routing);
  });

  it("persists the learner profile across restart and applies it to the next turn", async () => {
    const tutor = new RoutingFake((model, _prompt, sink) => sink.completed("Ready", model));
    const dir = tempDir();
    const host = await startHost(dir, { tutor });
    expect((await send(host, { kind: "profile.set", key: "timezone", value: "wrong/time" }, 0)).status).toBe(400);
    expect((await send(host, { kind: "profile.set", key: "availability", value: [40, 40] }, 0)).status).toBe(400);
    expect((await send(host, { kind: "profile.set", key: "timezone", value: "Europe/London" }, 0)).status).toBe(200);
    const availability = [60, 0, 45, 0, 60, 30, 0];
    expect((await send(host, { kind: "profile.set", key: "availability", value: availability }, 1)).status).toBe(200);
    expect((await send(host, { kind: "profile.set", key: "description", value: "I learn from geometry." }, 2)).status).toBe(200);
    expect((await send(host, { kind: "profile.set", key: "displayName", value: "Alex" }, 3)).status).toBe(200);
    await host.stop();
    const reopened = await startHost(dir, { cookie: host.cookie, tutor });
    expect(await read(reopened)).toMatchObject({
      profile: { displayName: "Alex", timezone: "Europe/London", availability, description: "I learn from geometry." },
      profileSetBy: { displayName: "learner", timezone: "learner", availability: "learner", description: "learner" },
    });
    const lesson = await reopened.createLesson();
    await reopened.send(lesson, "Start");
    await reopened.waitSettled(lesson);
    expect(tutor.sends[0]?.prompt.instructions).toContainEqual({
      source: "learner profile", title: "Display name", text: "Alex", setBy: "learner",
    });
    expect(tutor.sends[0]?.prompt.instructions).toContainEqual({
      source: "learner profile", title: "About the learner", text: "I learn from geometry.", setBy: "learner",
    });
  });

  it("reports the signed-in client and revokes its session on sign-out", async () => {
    const host = await startHost(tempDir());
    expect((await read(host)).account).toEqual({ client: "web", webSessions: 1, macSessions: 0 });
    const res = await host.post("/api/v1/session/sign-out", {});
    expect(res.status).toBe(200);
    expect(res.headers["set-cookie"]).toEqual([expect.stringContaining("Max-Age=0")]);
    expect((await host.get(base)).status).toBe(401);
    await host.signIn();
    expect((await read(host)).account.webSessions).toBe(1);
  });

  it("uses the edited default and fallback order after restart and explains the route", async () => {
    const dir = tempDir();
    const first = await startHost(dir, { adapter: "daex", tutor: new RoutingFake((model, _prompt, sink) => sink.completed("Ready", model)) });
    const lesson = await first.createLesson("Fractions");
    expect((await send(first, { kind: "routing.set", routing: defaultRoute }, 0)).status).toBe(200);
    await first.send(lesson, "First turn");
    expect((await first.waitSettled(lesson)).turns[0]).toMatchObject({ model: "haiku" });

    const routing = { ...defaultRoute, tutors: [choices.sonnet, choices.opus, choices.haiku] };
    const routed = { kind: "routing.set", routing } as const;
    const commandId = cid();
    const receipt = await send(first, routed, 1, commandId);
    expect(receipt.status).toBe(200);
    const prompt = { id: "coach", title: "Coach", text: "Draw the first step." };
    expect((await send(first, { kind: "prompt.save", ...prompt }, 2)).status).toBe(200);
    expect((await send(first, { kind: "prompt.default", id: prompt.id }, 3)).status).toBe(200);
    await first.stop();

    const reloaded = new RoutingFake((model, _prompt, sink) => {
      if (model === "sonnet") return sink.error({ code: "rate_limited", message: "Rate limit", recoverable: true });
      sink.completed("Next tutor", model);
    });
    const host = await startHost(dir, { adapter: "daex", tutor: reloaded, cookie: first.cookie });
    expect((await read(host)).tutor.routing).toEqual(routing);
    reloaded.available = [];
    expect((await send(host, routed, 1, commandId)).json()).toEqual(receipt.json());
    reloaded.available = models;

    await host.send(lesson, "Next turn");
    const { turns } = await host.waitSettled(lesson);
    expect(reloaded.sends.map(({ model, prompt }) => [model, prompt.effort])).toEqual([["sonnet", "medium"], ["opus", "high"]]);
    for (const { prompt: sent } of reloaded.sends) expect(sent.instructions?.[0]?.text).toBe(prompt.text);
    expect(turns.at(-1)).toMatchObject({ status: "completed", model: "opus" });
    expect((await read(host)).routes[0]).toMatchObject({
      title: "Fractions", route: { selectedBy: "default", active: { id: "opus" },
        switches: [{ from: { id: "sonnet" }, to: { id: "opus" }, reason: "usage_limit" }] },
    });
  });

  it.each([
    ["model_unavailable", "fallbackOnUnavailable", "model_unavailable"],
    ["rate_limited", "fallbackOnUsageLimit", "usage_limit"],
    ["provider_error", "fallbackOnProviderFailure", "provider_failure"],
    ["context_overflow", "fallbackOnContextOverflow", "context_overflow"],
    ["tutor_timeout", "fallbackOnTimeout", "timeout"],
  ] as const)("uses the saved %s fallback switch", async (code, toggle, reason) => {
    const tutor = new RoutingFake((model, _prompt, sink) => {
      if (model === "haiku") sink.error({ code, message: "No reply", recoverable: true });
      else sink.completed("Next tutor", model);
    });
    const host = await startHost(tempDir(), { tutor });
    expect((await send(host, { kind: "routing.set", routing: { ...defaultRoute, [toggle]: false } }, 0)).status).toBe(200);
    const lesson = await host.createLesson();
    await host.send(lesson, "Disabled");
    expect((await host.waitSettled(lesson)).turns[0]?.status).toBe("failed");
    expect(tutor.sends.map(({ model }) => model)).toEqual(["haiku"]);
    expect((await send(host, { kind: "routing.set", routing: { ...defaultRoute, [toggle]: true } }, 1)).status).toBe(200);
    await host.send(lesson, "Enabled");
    expect((await host.waitSettled(lesson)).turns.at(-1)).toMatchObject({
      status: "completed", model: "opus", route: { switches: [{ reason }] },
    });
  });

  it("consults the next enabled advisor when the first is unavailable", async () => {
    const tutor = new RoutingFake((model, prompt, sink) => {
      if (prompt.text === "Practice") sink.question?.(question);
      if (model === "opus") return sink.error({ code: "provider_error", message: "Unavailable", recoverable: true });
      sink.completed(model === "reader" ? "Try converting to sixths." : "Let's try fractions.", model);
    });
    const host = await startHost(tempDir(), { tutor });
    expect((await send(host, { kind: "routing.set", routing: { ...defaultRoute,
      additionalConsultants: [{ modelId: "reader", effort: null }],
    } }, 0)).status).toBe(200);
    const lesson = await host.createLesson();
    await host.send(lesson, "Practice");
    await host.waitSettled(lesson);
    expect((await host.post(`/api/v1/lessons/${lesson}/commands`, {
      kind: "question.submit", commandId: cid(), questionId: question.questionId, questionVersion: 1, answer: "2/5",
    })).status).toBe(200);
    await host.send(lesson, "Why is that incorrect?");
    expect((await host.waitSettled(lesson)).turns.at(-1)?.route?.consultant?.id).toBe("reader");
    expect(tutor.sends.at(-1)?.prompt.advice).toBe("Try converting to sixths.");
  });

  it("reports a missing catalog without losing previously saved routing", async () => {
    const tutor = new RoutingFake(() => {});
    const host = await startHost(tempDir(), { tutor });
    expect((await send(host, { kind: "routing.set", routing: defaultRoute }, 0)).status).toBe(200);
    tutor.available = [];
    tutor.readiness = async () => ({ ready: false, adapter: tutor.name, provider: "claude", detail: null, model: models[0]! });
    expect(await read(host)).toMatchObject({ tutor: { models: [], readiness: { ready: false }, routing: defaultRoute } });
    expect((await send(host, { kind: "routing.set", routing: { ...defaultRoute, backgroundModel: "missing" } }, 1)).status).toBe(400);
    expect((await read(host)).sequence).toBe(1);
  });

  it("imports prompts atomically, saves focus instructions, and previews what the next turn receives", async () => {
    const tutor = new RoutingFake((model, prompt, sink) => {
      if (prompt.text === "Start practice") sink.question?.({ ...question, topic: "fractions" });
      sink.completed("Try one half plus one third.", model);
    });
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson("Adding fractions");
    const { prompts } = await read(host);
    expect(prompts[0]?.current.text).toBe(DEFAULT_PROMPT_TEXT);
    const prompt = { id: "fractions", title: "Fraction coach", text: "Start from a common denominator.\n  Keep this exact." };
    expect((await send(host, { kind: "prompt.import", prompts: [prompt, { ...prompt }] }, 0)).status).toBe(400);
    expect((await read(host)).prompts).toEqual(prompts);
    expect((await send(host, { kind: "prompt.import", prompts: [prompt] }, 0)).status).toBe(200);
    expect((await send(host, { kind: "prompt.default", id: prompt.id }, 1)).status).toBe(200);
    await host.send(lesson, "Start practice");
    await host.waitSettled(lesson);
    const active = (await read(host)).focuses.find(({ id }) => id === "topic:fractions");
    expect(active).toBeDefined();
    expect((await send(host, { kind: "focus.set", id: active!.id, promptId: DEFAULT_PROMPT_ID, override: "Ask which fraction changes first." }, 2)).status).toBe(200);
    const previewPath = `${base}/instructions?lesson=${lesson}`;
    const preview = (await host.get(previewPath)).json();
    expect(preview).toMatchObject({ focus: active!.id, parts: [
      { source: "library prompt", text: DEFAULT_PROMPT_TEXT, setBy: "default" },
      { source: "focus override", text: "Ask which fraction changes first.", setBy: "learner" },
      { source: "tutor note" },
    ] });
    expect((await host.get(`${base}/instructions?focus=topic%3Afractions`)).json()).toEqual(preview);
    await host.send(lesson, "What next?");
    await host.waitSettled(lesson);
    expect(tutor.sends.at(-1)?.prompt.instructions).toEqual(preview.parts.slice(0, 2));
    expect(renderLearnerContext(tutor.sends.at(-1)?.prompt.learner)).toBe(preview.parts[2].text);
    expect((await send(host, { kind: "focus.set", id: active!.id, promptId: null, override: "" }, 3)).status).toBe(200);
    expect((await host.get(previewPath)).json().parts[0].text).toBe(prompt.text);
  });

  it("restores archived lesson material and focus instructions across a host restart", async () => {
    const tutor = new RoutingFake((model, _prompt, sink) => {
      sink.question?.({ ...question, topic: "fractions" });
      sink.completed("Try a common denominator.", model);
    });
    const dir = tempDir();
    const host = await startHost(dir, { tutor });
    const lesson = await host.createLesson("Fraction practice");
    const lessonPath = `/api/v1/lessons/${lesson}`;
    const instructions = `${base}/instructions?lesson=${lesson}`;
    const focusId = "topic:fractions";
    const override = "Ask for a sketch of each fraction.";
    await host.send(lesson, "Help me add fractions");
    await host.waitSettled(lesson);
    const attempt = await host.post(`${lessonPath}/commands`, {
      kind: "question.submit", commandId: cid(), questionId: question.questionId, questionVersion: 1, answer: "2/5",
    });
    expect(attempt.status, attempt.text).toBe(200);
    const notebook = await host.post(`${lessonPath}/commands`, {
      kind: "notebook.compose", commandId: cid(), pageId: "notes", title: "Fraction notes",
      blocks: [{ kind: "passage", id: "p1", text: "Equivalent fractions have the same value." }],
    });
    expect(notebook.status, notebook.text).toBe(200);
    expect((await send(host, { kind: "focus.set", id: focusId, promptId: DEFAULT_PROMPT_ID, override }, 0)).status).toBe(200);
    const before = await host.snapshot(lesson);
    const questions = (await host.get(`${lessonPath}/questions`)).json();
    const prompts = (await read(host)).prompts;
    const active = (await host.get(instructions)).json();
    expect(active.parts).toContainEqual({ source: "focus override", title: "Focus override", text: override, setBy: "learner" });

    expect((await send(host, { kind: "learning.lesson_archive", id: lesson, archived: true }, 1)).status).toBe(200);
    expect((await send(host, { kind: "learning.focus_archive", topic: "fractions", archived: true }, 2)).status).toBe(200);
    expect((await host.get("/api/v1/lessons")).json().lessons).toEqual([]);
    expect((await host.get(instructions)).json().focus).toBe(`lesson:${lesson}`);
    expect(await host.snapshot(lesson)).toEqual(before);
    await host.stop();

    const reopened = await startHost(dir, { tutor, cookie: host.cookie });
    expect((await read(reopened)).learning).toMatchObject({
      lessons: [{ id: lesson, archived: true }], focuses: [{ id: "fractions", archived: true }],
    });
    expect((await send(reopened, { kind: "learning.lesson_archive", id: lesson, archived: false }, 3)).status).toBe(200);
    expect((await send(reopened, { kind: "learning.focus_archive", topic: "fractions", archived: false }, 4)).status).toBe(200);
    expect((await reopened.get("/api/v1/lessons")).json().lessons).toMatchObject([{ id: lesson }]);
    expect((await reopened.get(instructions)).json()).toEqual(active);
    expect(await reopened.snapshot(lesson)).toEqual(before);
    expect((await reopened.get(`${lessonPath}/questions`)).json()).toEqual(questions);

    expect((await send(reopened, { kind: "learning.focus_delete", topic: "fractions" }, 5)).status).toBe(200);
    const after = await read(reopened);
    expect(after.learning?.focuses).toEqual([]);
    expect(after.focusInstructions[focusId]).toBeUndefined();
    expect(after.focuses.some(({ id }) => id === focusId)).toBe(false);
    expect(after.prompts).toEqual(prompts);
    expect(await reopened.snapshot(lesson)).toEqual(before);
    expect((await reopened.get(`${lessonPath}/questions`)).json()).toEqual(questions);
  });

  it("requires a current impact preview before deleting a lesson and preserves other work", async () => {
    const tutor = new RoutingFake((model, _prompt, sink) => sink.completed("Ready", model));
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson("Temporary lesson");
    const keep = await host.createLesson("Keep this lesson");
    const path = `/api/v1/library/data/lessons/${lesson}`;
    const remove = (confirmation?: string) => host.request("DELETE", path, {
      headers: { origin: host.origin, ...(confirmation && { "if-match": `"${confirmation}"` }) },
    });
    const original = (await host.get(path)).json();
    expect(original).toMatchObject({ id: lesson, messages: 0, blocked: null });
    expect((await remove()).status).toBe(409);
    await host.send(lesson, "One last message");
    await host.waitSettled(lesson);
    expect((await remove(original.confirmation)).json().error.code).toBe("lesson_changed");
    const current = (await host.get(path)).json();
    expect(current).toMatchObject({ messages: 2, blocked: null });

    expect((await remove(current.confirmation)).status).toBe(200);
    expect((await host.get(`/api/v1/lessons/${lesson}/snapshot`)).status).toBe(404);
    expect((await read(host)).learning?.lessons).toMatchObject([{ id: keep }]);
  });

  it("protects per-client saved drafts while allowing cursor-only changes after a deletion preview", async () => {
    const host = await startHost(tempDir());
    const lesson = await host.createLesson("Drafts to manage");
    const path = `/api/v1/library/data/lessons/${lesson}`;
    const reading = `/api/v1/lessons/${lesson}/reading`;
    const save = async (clientId: string, draft: string, draftAt: number, draftSelection?: { start: number; end: number }) => {
      const response = await host.request("PUT", reading, {
        headers: { origin: host.origin }, body: { clientId, draft, draftAt, draftSelection },
      });
      expect(response.status, response.text).toBe(200);
      return response.json();
    };
    const preview = async () => {
      const response = await host.get(path);
      expect(response.status, response.text).toBe(200);
      expect(response.text).not.toContain("Private draft");
      return response.json();
    };
    const remove = (confirmation: string) => host.request("DELETE", path, {
      headers: { origin: host.origin, "if-match": `"${confirmation}"` },
    });
    const expectStale = async (confirmation: string) => {
      const response = await remove(confirmation);
      expect(response.status).toBe(409);
      expect(response.json().error.code).toBe("lesson_changed");
    };

    await save("first", "Private draft A", 1);
    const initial = await preview();
    expect(initial.drafts).toBe(1);
    await save("second", "Private draft B", 1);
    await expectStale(initial.confirmation);
    expect((await host.get(`${reading}?client=first`)).json().draft).toBe("Private draft A");
    expect((await host.get(`${reading}?client=second`)).json().draft).toBe("Private draft B");

    const beforeEdit = await preview();
    expect(beforeEdit.drafts).toBe(2);
    await save("second", "Private draft C", 2);
    await expectStale(beforeEdit.confirmation);
    const beforeRemoval = await preview();
    expect(beforeRemoval.drafts).toBe(2);

    // Replace the removed draft with identical text from a different client.
    await save("second", "", 3);
    await save("third", "Private draft C", 1);
    const refreshed = await preview();
    expect(refreshed.drafts).toBe(2);
    await expectStale(beforeRemoval.confirmation);

    const moved = await save("third", "Private draft C", 2, { start: 1, end: 3 });
    expect(moved.draftSelection).toEqual({ start: 1, end: 3 });
    expect((await preview()).confirmation).toBe(refreshed.confirmation);
    expect((await remove(refreshed.confirmation)).status).toBe(200);
    expect((await host.get(`${reading}?client=third`)).status).toBe(404);
  });

  it("restores the original prompt title and instruction bytes for the next focus turn", async () => {
    const tutor = new RoutingFake((model, _prompt, sink) => sink.completed("Ready", model));
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson("Fractions");
    const focus = `lesson:${lesson}`;
    const instructionsPath = `${base}/instructions?focus=${encodeURIComponent(focus)}`;
    const original = { id: DEFAULT_PROMPT_ID, title: "New name", text: "First line.\n\tLeave whitespace alone.\n" };
    const replacement = { ...original, title: "Replacement name", text: "Replacement" };
    expect((await send(host, { kind: "prompt.save", ...original }, 0)).status).toBe(200);
    expect((await send(host, { kind: "prompt.save", ...replacement }, 1)).status).toBe(200);
    expect((await send(host, { kind: "focus.set", id: focus, promptId: original.id, override: "Ask for a sketch." }, 2)).status).toBe(200);
    expect((await host.get(instructionsPath)).json().parts[0]).toMatchObject({ title: replacement.title, text: replacement.text });
    expect((await send(host, { kind: "prompt.revert", id: DEFAULT_PROMPT_ID, version: 1 }, 2)).status).toBe(409);
    expect((await send(host, { kind: "prompt.revert", id: DEFAULT_PROMPT_ID, version: 1 }, 3)).status).toBe(200);
    const saved = (await read(host)).prompts[0]!;
    expect(saved.current).toMatchObject({ version: 3, title: original.title, text: original.text, setBy: "learner" });
    expect(saved.history.map(({ version }) => version)).toEqual([3, 2, 1, 0]);
    const preview = (await host.get(instructionsPath)).json();
    expect(preview).toMatchObject({ focus, parts: [
      { source: "library prompt", title: original.title, text: original.text },
      { source: "focus override", text: "Ask for a sketch." },
    ] });
    await host.send(lesson, "What next?");
    await host.waitSettled(lesson);
    expect(tutor.sends.at(-1)?.prompt.instructions).toEqual(preview.parts);
  });
});
