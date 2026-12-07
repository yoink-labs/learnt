import { describe, expect, it } from "vitest";
import { DemoAdapter, GPS_FIXTURE, fractionIds, gpsIds, type TutorPrompt, type TurnSink } from "@learnt/bridge";
import { createHostApi, OPEN_TEXT_PRACTICE_V1, PracticeShelf, practicePending, type PracticeChoice, type SavedPractice } from "@learnt/protocol";
import { lessonQuestions } from "../src/protocol.ts";
import { cid, expectValid, rawRequest, startHost, tempDir, type Running } from "./harness.ts";

const command = (host: Running, lesson: string, body: Record<string, unknown>) =>
  host.post(`/api/v1/lessons/${lesson}/commands`, { commandId: cid(), ...body });
const pair = async (host: Running) => {
  const response = await rawRequest(host.port, "POST", "/api/v1/auth/pair", {
    host: `127.0.0.1:${host.port}`, "content-type": "application/json",
  }, JSON.stringify({ code: host.host.issuePairing().code, name: "Practice test phone" }));
  expect(response.status, response.text).toBe(200);
  return response.json() as { token: string; deviceId: string; fingerprint: string };
};

type CardVersion = Pick<PracticeChoice, "cardId" | "version">;
type SelectionInput = { goal: string; candidates: (CardVersion & {
  prompt: string;
  recentAttempts: { at: string; correct: boolean }[];
})[] };

class SelectionTutor extends DemoAdapter {
  inputs: SelectionInput[] = [];
  cancellationCount = 0;
  releaseCount = 0;
  select: (input: SelectionInput, sink: TurnSink) => void = (_, sink) =>
    sink.error({ code: "network", message: "Unavailable", recoverable: true });

  override send(params: TutorPrompt, sink: TurnSink): void {
    if (!params.turnId.startsWith("practice_selection_")) return super.send(params, sink);
    expect(sink.tool).toBeUndefined();
    expect(sink.question).toBeUndefined();
    const input = JSON.parse(params.text.split("\n").at(-1)!) as SelectionInput;
    this.inputs.push(input);
    return this.select(input, sink);
  }

  override cancel(params: { threadId: string; turnId: string }): boolean {
    this.cancellationCount++;
    return super.cancel(params);
  }

  override releaseThread(threadId: string): void {
    this.releaseCount++;
    super.releaseThread(threadId);
  }
}

class ReviewTutor extends DemoAdapter {
  reviews: Record<string, unknown>[] = [];

  override send(params: TutorPrompt, sink: TurnSink): void {
    if (!params.turnId.startsWith("practice_feedback_")) return super.send(params, sink);
    expect(sink.tool).toBeUndefined();
    expect(sink.question).toBeUndefined();
    expect(sink.canvas).toBeUndefined();
    const review = JSON.parse(params.text.split("\n").at(-1)!);
    this.reviews.push(review);
    if (this.reviews.length === 1) {
      sink.error({ code: "network", message: "Unavailable", recoverable: true });
      return;
    }
    setTimeout(() => sink.completed(`Feedback for ${review.answer.trim()}`, "demo-tutor"), 30);
  }
}

describe("downloaded practice", () => {
  it("keeps open responses out of legacy native recommendations and direct downloads", async () => {
    const tutor = new SelectionTutor(0);
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson("Fraction practice");
    await host.send(lesson, "Help me add fractions.");
    await host.waitSettled(lesson);
    const numericId = fractionIds(lesson).step("lcd");
    const openId = "fraction_explanation";
    const turnId = String(host.host.db.get("SELECT turn_id FROM questions WHERE id = ?", numericId)?.turn_id);
    host.host.questions.apply(lesson, {
      kind: "question.open", commandId: cid(), questionId: openId,
      prompt: "Explain why fractions need a common denominator.", criteria: { kind: "open_text", rubric: "Explain shared units." },
    }, { author: "tutor", turnId });
    for (const questionId of [numericId, openId]) {
      expect((await command(host, lesson, { kind: "card.save", questionId })).status).toBe(200);
    }
    const ref = (questionId: string): CardVersion => ({
      cardId: String(host.host.db.get("SELECT id FROM bank_cards WHERE question_id = ?", questionId)?.id), version: 1,
    });
    const numeric = ref(numericId);
    const written = ref(openId);
    tutor.select = (_, sink) => sink.completed(JSON.stringify([written]), "demo-tutor");
    const device = await pair(host);
    const desktop = createHostApi({
      baseUrl: host.origin, headers: () => ({ cookie: `learnt_session=${host.cookie}`, origin: host.origin }),
    });
    const paired = createHostApi({ baseUrl: host.origin, headers: () => ({ authorization: `Bearer ${device.token}` }) });
    const goal = "Find a common denominator";

    for (const legacy of [desktop, paired]) {
      const selection = await legacy.practiceChoices(goal);
      expect(selection.cards.map(({ cardId }) => cardId)).toEqual([numeric.cardId]);
      expect(tutor.inputs.at(-1)?.candidates.map(({ cardId }) => cardId)).toEqual([numeric.cardId]);
      await expect(legacy.practiceDownload(goal, [written])).rejects.toMatchObject({ status: 400 });
      await expect(legacy.practiceDownload(goal, [numeric, written])).rejects.toMatchObject({ status: 400 });
    }
    expect(host.host.db.get("SELECT count(*) AS count FROM practice_downloads")?.count).toBe(0);

    const future = await host.get("/api/v1/practice?goal=fractions&capability=open_text_v2");
    expect(future.status).toBe(200);
    expect(future.json().cards.map(({ cardId }: PracticeChoice) => cardId)).toEqual([numeric.cardId]);
    expect((await host.post("/api/v1/practice/downloads", { goal, cards: [written], capability: "open_text_v2" })).status).toBe(400);

    const legacyPack = await paired.practiceDownload(goal, [numeric]);
    expect(legacyPack.questions.map(({ kind }) => kind)).toEqual(["numeric"]);
    const upload = { attemptId: "legacy_numeric", downloadId: legacyPack.id, cardId: numeric.cardId, questionVersion: numeric.version,
      answer: { text: "  12  " }, revealOrder: "never" as const, answeredAt: "2026-12-07T12:00:00.000Z" };
    expect(await paired.practiceUpload(upload)).toEqual({ attemptId: upload.attemptId });
    expect(await desktop.practiceUpload({ ...upload, answer: { text: "12" } })).toEqual({ attemptId: upload.attemptId });
    expect(host.host.db.get("SELECT count(*) AS count FROM attempts WHERE id = ?", upload.attemptId)?.count).toBe(1);

    const capable = await desktop.practiceChoices(goal, undefined, OPEN_TEXT_PRACTICE_V1);
    expect(capable.cards[0]).toMatchObject({ ...written, suggested: true });
    const writtenPack = await desktop.practiceDownload(goal, [written], OPEN_TEXT_PRACTICE_V1);
    expect(writtenPack.questions.map(({ kind }) => kind)).toEqual(["open_text"]);
  });

  it("records open responses before review and only saves one feedback event per exact attempt", async () => {
    const tutor = new ReviewTutor(0);
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson("Safe retries");
    await host.send(lesson, "Help me add fractions.");
    await host.waitSettled(lesson);
    const turnId = String(host.host.db.get("SELECT id FROM turns WHERE lesson_id = ?", lesson)?.id);
    const open = (questionId: string, solution?: string) => host.host.questions.apply(lesson, {
      kind: "question.open", commandId: cid(), questionId, prompt: `Explain ${questionId}.`,
      criteria: { kind: "open_text", rubric: "Explain the effect of reusing a key." }, ...(solution && { solution }),
    }, { author: "tutor", turnId });
    open("safe_retry", "Use the original key.");
    open("new_key");
    for (const questionId of ["safe_retry", "new_key"]) {
      expect((await command(host, lesson, { kind: "card.save", questionId })).status).toBe(200);
    }
    const device = await pair(host);
    const api = createHostApi({ baseUrl: host.origin, headers: () => ({ authorization: `Bearer ${device.token}` }) });
    const selection = await api.practiceChoices("Safe retries", undefined, OPEN_TEXT_PRACTICE_V1);
    const cards = selection.cards.map(({ cardId, version }) => ({ cardId, version }));
    const pack = await api.practiceDownload(selection.goal, cards, OPEN_TEXT_PRACTICE_V1);
    const authored = pack.questions.find((q) => q.prompt === "Explain safe_retry.")!;
    const unprepared = pack.questions.find((q) => q.prompt === "Explain new_key.")!;
    expect(authored.explanation).toBe("Use the original key.");
    expect(unprepared.explanation).toBeNull();
    const upload = {
      attemptId: "offline_open_one", downloadId: pack.id, cardId: authored.cardId, questionVersion: 1,
      answer: { text: "  The key identifies\nthe original payment. " }, revealOrder: "before" as const,
      answeredAt: "2026-12-07T12:00:00.000Z",
    };
    const withoutReveal = { ...upload, attemptId: "offline_open_two", cardId: unprepared.cardId, answer: { text: "a second answer" } };
    await expect(api.practiceFeedback(pack.id, upload.attemptId)).rejects.toMatchObject({ status: 404 });
    await expect(api.practiceUpload(withoutReveal)).rejects.toMatchObject({ status: 400 });
    await api.practiceUpload({ ...withoutReveal, revealOrder: "never" });
    await api.practiceUpload(upload);
    await api.practiceUpload(upload);
    await expect(api.practiceUpload({ ...upload, questionVersion: 2 })).rejects.toMatchObject({ status: 409 });
    await expect(api.practiceFeedback("different_download", upload.attemptId)).rejects.toMatchObject({ status: 404 });
    await expect(api.practiceFeedback(pack.id, upload.attemptId)).rejects.toMatchObject({ status: 503 });
    const beforeReview = await api.questions(lesson);
    const state = beforeReview.questions.find(({ question }) => question.id === "safe_retry")!;
    const [attempt] = state.attempts;
    const [reveal] = state.evidence;
    expect(state.attempts).toHaveLength(1);
    expect(attempt).toMatchObject({
      id: upload.attemptId, answer: upload.answer.text, offline: { downloadId: pack.id, revealOrder: "before" },
      result: { kind: "open_text", status: "ungraded" }, assistance: [{ kind: "reveal", evidenceId: reveal!.id }],
    });
    expect(reveal!.sequence).toBeLessThan(attempt!.sequence);

    const request = () => api.practiceFeedback(pack.id, upload.attemptId);
    const replies = await Promise.all([request(), request()]);
    expect(replies[0]).toEqual(replies[1]);
    expect(await request()).toEqual(replies[0]);
    const other = await api.practiceFeedback(pack.id, withoutReveal.attemptId);
    expect(other.feedback).toBe("Feedback for a second answer");
    expect(tutor.reviews).toHaveLength(3);
    expect(tutor.reviews[1]).toMatchObject({ attemptId: upload.attemptId, questionVersion: 1,
      answer: upload.answer.text, revealOrder: "before", explanation: authored.explanation });
    expect(tutor.reviews[2]).toMatchObject({ attemptId: withoutReveal.attemptId, revealOrder: "never" });
    expect(tutor.reviews[2]).not.toHaveProperty("explanation");
    const events = host.host.store.eventsAfter(lesson, 0);
    expect(events.filter((event) => event.type === "attempt.submitted")).toHaveLength(2);
    const feedbackEvents = events.filter((event) => event.type === "attempt.feedback");
    expect(feedbackEvents.map((event) => event.result)).toEqual([replies[0], other]);
  });

  it("lets the tutor choose from bounded saved revisions and keeps the full picker editable", async () => {
    const tutor = new SelectionTutor(0);
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson("Number sense");
    await host.send(lesson, "Help me add fractions.");
    await host.waitSettled(lesson);
    const questionId = fractionIds(lesson).step("lcd");
    const original = host.host.db.get("SELECT * FROM questions WHERE id = ?", questionId)!;
    const submit = (questionVersion: number, answer: string) => command(host, lesson, {
      kind: "question.submit", questionId, questionVersion, answer,
    });
    expect((await submit(1, "5")).status).toBe(200);
    expect((await command(host, lesson, { kind: "card.save", questionId })).status).toBe(200);
    const frozenId = String(host.host.db.get("SELECT id FROM bank_cards WHERE question_id = ?", questionId)?.id);
    const open = (id: string, prompt: string) => host.host.questions.apply(lesson, {
      kind: "question.open", commandId: cid(), questionId: id, prompt,
      criteria: { kind: "numeric", value: 7, tolerance: 0 },
    }, { author: "tutor", turnId: String(original.turn_id) });
    open(questionId, "Revised question");
    expect((await submit(2, "7")).status).toBe(200);
    for (let n = 0; n < 24; n++) {
      const id = `saved_${n}`;
      open(id, `Saved arithmetic question ${n}`);
      expect((await command(host, lesson, { kind: "card.save", questionId: id })).status).toBe(200);
    }
    open("unsaved", "Unsaved arithmetic question");
    const api = createHostApi({ baseUrl: host.origin, headers: () => ({ cookie: `learnt_session=${host.cookie}` }) });
    const goal = "Find a common denominator";
    const fallback = await api.practiceChoices(goal);
    const input = tutor.inputs[0]!;
    expect(input.goal).toBe(goal);
    expect(input.candidates).toHaveLength(24);
    expect(fallback.cards).toHaveLength(25);
    const frozen = input.candidates.find((card) => card.cardId === frozenId)!;
    expect(frozen).toMatchObject({ version: 1, prompt: original.prompt, recentAttempts: [{ at: expect.any(String), correct: false }] });
    expect(input.candidates.some(({ prompt }) => prompt === "Unsaved arithmetic question" || prompt === "Revised question")).toBe(false);
    expect(Object.keys(frozen)).not.toContain("criteria");
    await api.practiceChoices("Geometry");
    expect(tutor.inputs[1]?.candidates[0]).toMatchObject({ cardId: frozenId, version: 1 });
    const alternate = input.candidates.find(({ cardId }) => cardId !== frozenId)!;
    const outside = fallback.cards.find(({ cardId }) => !input.candidates.some((card) => card.cardId === cardId))!;
    expect(fallback.cards.filter((card) => card.suggested).map((card) => card.cardId)).toEqual([frozenId]);

    const reply = (text: string) => { tutor.select = (_, sink) => sink.completed(text, "demo-tutor"); };
    const ref = ({ cardId, version }: CardVersion) => ({ cardId, version });
    reply(JSON.stringify([ref(alternate)]));
    const selection = await api.practiceChoices(goal);
    expect(selection.cards[0]).toMatchObject({ ...ref(alternate), suggested: true });
    expect(selection.cards.filter((card) => card.suggested)).toHaveLength(1);
    expect(selection.cards).toHaveLength(25);
    expect(selection.cards.find(({ cardId }) => cardId === outside.cardId)?.suggested).toBe(false);

    const device = await pair(host);
    const paired = createHostApi({ baseUrl: host.origin, headers: () => ({ authorization: `Bearer ${device.token}` }) });
    const pack = await paired.practiceDownload(selection.goal, [ref(outside), ref(frozen)]);
    expect(pack.questions.map(ref)).toEqual([ref(outside), ref(frozen)]);
    for (const invalid of [
      "not JSON",
      JSON.stringify([ref(alternate), { cardId: "invented", version: 1 }]),
      JSON.stringify([ref(outside)]),
      JSON.stringify([{ ...ref(frozen), version: 2 }]),
      JSON.stringify([ref(alternate), ref(alternate)]),
      JSON.stringify(input.candidates.slice(0, 6).map(ref)),
    ]) {
      reply(invalid);
      expect(await api.practiceChoices(goal)).toEqual(fallback);
    }
    reply("[]");
    expect((await api.practiceChoices(goal)).cards.every((card) => !card.suggested)).toBe(true);
    expect(tutor.releaseCount).toBe(tutor.inputs.length);
  });

  it("cancels a timed-out tutor turn and returns the deterministic selection", async () => {
    const tutor = new SelectionTutor(0);
    const host = await startHost(tempDir(), { tutor, practiceSelectionTimeoutMs: 50 });
    const lesson = await host.createLesson("Adding fractions");
    await host.send(lesson, "Help me add fractions.");
    await host.waitSettled(lesson);
    expect((await command(host, lesson, { kind: "card.save", questionId: fractionIds(lesson).step("lcd") })).status).toBe(200);
    const api = createHostApi({ baseUrl: host.origin, headers: () => ({ cookie: `learnt_session=${host.cookie}` }) });
    const fallback = await api.practiceChoices("Adding fractions");
    tutor.select = async () => { throw new Error("The tutor connection closed."); };
    expect(await api.practiceChoices("Adding fractions")).toEqual(fallback);
    tutor.select = () => {};
    expect(await api.practiceChoices("Adding fractions")).toEqual(fallback);
    expect(fallback.cards.filter((card) => card.suggested)).toHaveLength(1);
    expect(tutor.cancellationCount).toBe(1);

    tutor.select = (_, sink) => sink.error({
      code: "rate_limited", message: "Try again later", recoverable: true,
      resetAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(await api.practiceChoices("Adding fractions")).toEqual(fallback);
    const requests = tutor.inputs.length;
    expect(await api.practiceChoices("Adding fractions")).toEqual(fallback);
    expect(tutor.inputs).toHaveLength(requests);
  });

  it("cancels the tutor when the client disconnects during selection", async () => {
    const tutor = new SelectionTutor(0);
    const host = await startHost(tempDir(), { tutor });
    const lesson = await host.createLesson("Adding fractions");
    await host.send(lesson, "Help me add fractions.");
    await host.waitSettled(lesson);
    expect((await command(host, lesson, { kind: "card.save", questionId: fractionIds(lesson).step("lcd") })).status).toBe(200);
    tutor.select = () => {};
    const client = new AbortController();
    const request = fetch(`${host.origin}/api/v1/practice?goal=fractions`, {
      headers: { cookie: `learnt_session=${host.cookie}` }, signal: client.signal,
    });
    await expect.poll(() => tutor.inputs.length).toBe(1);
    client.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    await expect.poll(() => tutor.cancellationCount).toBe(1);
    expect(tutor.releaseCount).toBe(1);
  });

  it("keeps the frozen revision and each reveal order across loss, restart and re-pairing", async () => {
    const dir = tempDir();
    let host = await startHost(dir, { tutor: new DemoAdapter(0) });
    const fractions = await host.createLesson("Adding fractions");
    await host.send(fractions, "Help me add fractions.");
    await host.waitSettled(fractions);
    const gps = await host.createLesson("GPS distance rings");
    const sourceAsset = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jbr8AAAAASUVORK5CYII=", "base64");
    const asset = await fetch(`${host.origin}/api/v1/assets`, {
      method: "POST", headers: { "content-type": "image/png", cookie: `learnt_session=${host.cookie}`, origin: host.origin }, body: sourceAsset,
    });
    expect(asset.status).toBe(200);
    const { hash } = await asset.json() as { hash: string };
    await command(host, gps, { kind: "object.create", object: { kind: "image", assetHash: hash, x: 10, y: 10, width: 30, height: 30, text: "Reference photo" } });
    await host.send(gps, "How does GPS find me?");
    await host.waitSettled(gps);
    const questions = [
      { lesson: fractions, questionId: fractionIds(fractions).step("lcd") },
      { lesson: fractions, questionId: fractionIds(fractions).step("add") },
      { lesson: gps, questionId: gpsIds(gps).question },
    ];
    for (const { lesson, questionId } of questions) {
      const saved = await command(host, lesson, { kind: "card.save", questionId });
      expect(saved.status, saved.text).toBe(200);
    }

    const gpsQuestion = questions[2]!;
    const gpsRow = host.host.db.get("SELECT * FROM questions WHERE id = ?", gpsQuestion.questionId)!;
    host.host.questions.apply(gps, {
      kind: "question.open", commandId: cid(), questionId: gpsQuestion.questionId,
      prompt: "Find the point shared by all three GPS rings.", criteria: JSON.parse(String(gpsRow.criteria_json)),
    }, { author: "tutor", turnId: String(gpsRow.turn_id) });

    const device = await pair(host);
    const api = createHostApi({ baseUrl: host.origin, headers: () => ({ authorization: `Bearer ${device.token}` }) });
    const selection = await api.practiceChoices("Adding fractions");
    expect(selection.cards.filter((c) => c.suggested)).toHaveLength(2);
    const pack = await api.practiceDownload(selection.goal, selection.cards.map(({ cardId, version }) => ({ cardId, version })));
    expect(pack.questions).toHaveLength(3);
    const diagram = pack.questions.find((q) => q.kind === "diagram_selection")!;
    expect(diagram.diagram?.uri).toMatch(/^data:image\/jpeg;base64,/);
    expect(diagram.version).toBe(1);
    expect(pack.assets[hash]).toMatch(/^data:image\/jpeg;base64,/);

    // Change a live numeric key after the download. Reconnect must grade the old revision.
    const denom = questions[0]!;
    host.host.questions.apply(fractions, {
      kind: "question.open", commandId: cid(), questionId: denom.questionId,
      prompt: "What is 3 plus 4?", criteria: { kind: "numeric", value: 7, tolerance: 0 },
    }, { author: "tutor", turnId: String(host.host.db.get("SELECT turn_id FROM questions WHERE id = ?", denom.questionId)?.turn_id) });

    let persisted = "[]";
    const storage = {
      load: async () => JSON.parse(persisted) as SavedPractice[],
      update: async (transform: (current: SavedPractice[]) => SavedPractice[]) => {
        const packs = transform(JSON.parse(persisted) as SavedPractice[]);
        persisted = JSON.stringify(packs);
        return packs;
      },
    };
    let shelf = new PracticeShelf(storage);
    await shelf.add(pack);
    const chosen = pack.questions.filter((q) => q.kind === "numeric");
    const first = chosen.find((q) => q.skill.includes("denominator") && !q.skill.includes("adding"))!;
    const second = chosen.find((q) => q !== first)!;
    const firstId = cid();
    const secondId = cid();
    const diagramId = cid();
    await shelf.reveal(pack.id, first.cardId);
    await shelf.answer(pack.id, first, firstId, { text: "12" });
    await shelf.finish(pack.id, first.cardId);
    await shelf.answer(pack.id, second, secondId, { text: "11/12" });

    shelf = new PracticeShelf(storage); // Client restarts while holding the first response.
    await shelf.load();
    await shelf.reveal(pack.id, second.cardId);
    await shelf.answer(pack.id, second, cid(), { text: "42" }); // First response remains immutable.
    await shelf.finish(pack.id, second.cardId);
    await shelf.answer(pack.id, diagram, diagramId, { marks: [GPS_FIXTURE.receiver] });
    await shelf.finish(pack.id, diagram.cardId);
    await expect(shelf.remove(pack.id)).rejects.toThrow("sync your answers");

    await expect(shelf.sync(device.fingerprint, async (upload) => {
      if (upload.attemptId !== firstId) throw new Error("Connection gone before commit");
      await api.practiceUpload(upload);
      throw new Error("Connection gone after commit, before acknowledgment");
    })).rejects.toThrow("after commit");
    expect(host.host.db.get("SELECT count(*) AS n FROM attempts WHERE offline_json IS NOT NULL")?.n).toBe(1);
    expect(practicePending(shelf.snapshot()![0]!)).toBe(3);

    await host.stop();
    host = await startHost(dir, { tutor: new DemoAdapter(0) });
    const revoked = await host.request("DELETE", `/api/v1/devices/${device.deviceId}`, { headers: { origin: host.origin } });
    expect(revoked.status).toBe(200);
    const oldPair = createHostApi({ baseUrl: host.origin, headers: () => ({ authorization: `Bearer ${device.token}` }) });
    await expect(shelf.sync(device.fingerprint, oldPair.practiceUpload)).rejects.toMatchObject({ status: 401 });
    expect(practicePending(shelf.snapshot()![0]!)).toBe(3);

    const fresh = await pair(host);
    const repaired = createHostApi({ baseUrl: host.origin, headers: () => ({ authorization: `Bearer ${fresh.token}` }) });
    let retried: Parameters<typeof repaired.practiceUpload>[0] | undefined;
    await expect(shelf.sync(fresh.fingerprint, async (upload) => {
      const receipt = await repaired.practiceUpload(upload);
      if (upload.attemptId !== secondId) return receipt;
      retried = upload;
      return { attemptId: firstId }; // A mismatched acknowledgment must leave just this answer pending.
    })).rejects.toThrow("another answer");
    expect(practicePending(shelf.snapshot()![0]!)).toBe(1);
    await shelf.sync(fresh.fingerprint, repaired.practiceUpload);
    await shelf.sync(fresh.fingerprint, repaired.practiceUpload);
    expect(practicePending(shelf.snapshot()![0]!)).toBe(0);
    await expect(repaired.practiceUpload({ ...retried!, answer: { text: "42" } })).rejects.toMatchObject({ status: 409 });

    const response = await repaired.questions(fractions);
    expectValid(lessonQuestions, response);
    const attempts = response.questions.flatMap((q) => q.attempts);
    expect(attempts).toHaveLength(2);
    expect(attempts.find((a) => a.id === firstId)).toMatchObject({
      questionVersion: 1, answer: "12", result: { correct: true }, offline: { revealOrder: "before" },
      assistance: [{ kind: "reveal" }],
    });
    expect(attempts.find((a) => a.id === secondId)).toMatchObject({
      answer: "11/12", result: { correct: true }, offline: { revealOrder: "after" }, assistance: [],
    });
    const diagramAttempts = (await repaired.questions(gps)).questions.flatMap((q) => q.attempts);
    expect(diagramAttempts).toHaveLength(1);
    expect(diagramAttempts[0]).toMatchObject({ id: diagramId, questionVersion: 1, result: { correct: true }, offline: { revealOrder: "never" } });
    await shelf.remove(pack.id);
    expect(shelf.snapshot()).toEqual([]);
  });
});
