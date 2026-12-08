// @vitest-environment happy-dom
/** S11 web: Hint / Show answer / Skip / Ask from the question card, the draft, and the attempt history in plain language. */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  AnswerStore,
  currentQuestion,
  type AnswerTransport,
  type AnswerView,
  type Attempt,
  type CommandReceipt,
  type Evidence,
  type LessonQuestions,
  type QuestionState,
  type RecordEvidenceCommand,
  type RecordEvidenceResult,
  type SubmitAnswerCommand,
  type SubmitAnswerResult,
} from "@learnt/protocol";
import { HttpError } from "../api.ts";
import { historyLines, statusLine } from "../canvas/evidenceText.ts";
import { QuestionCard } from "../canvas/QuestionCard.tsx";

const L = "lsn_gps";

const question = (id: string, skill: string, prompt = `Prompt ${id}`): QuestionState => ({
  question: {
    id,
    lessonId: L,
    version: 1,
    kind: "diagram_selection",
    prompt,
    criteria: { kind: "ring_intersection", ringIds: ["a", "b"], tolerance: 12 },
    author: "tutor",
    turnId: "t1",
    createdAt: "2026-12-04T10:00:00Z",
    skill: { id: skill, label: `Skill ${skill}` },
    hintCount: 2,
    topic: null,
    target: null,
  },
  attempts: [],
  evidence: [],
  status: { status: "unknown", attemptId: null, correctionId: null },
  draft: null,
});

const ev = (questionId: string, sequence: number, e: Partial<Evidence> & Pick<Evidence, "kind">): Evidence =>
  ({
    id: `evd_${sequence}`,
    lessonId: L,
    questionId,
    questionVersion: 1,
    author: "learner",
    turnId: null,
    messageId: null,
    sequence,
    createdAt: "2026-12-04T10:00:00Z",
    ...e,
  }) as Evidence;

const attempt = (questionId: string, number: number, sequence: number, status: Exclude<Attempt["result"]["status"], "ungraded">, assistance: Attempt["assistance"] = []): Attempt => ({
  id: `att_${number}`,
  lessonId: L,
  questionId,
  questionVersion: 1,
  number,
  selected: [{ objectId: "m1", revision: 1, x: 300, y: 260 }],
  canvasSequence: sequence - 1,
  objectRevisions: {},
  assistance,
  result: { status, correct: status === "correct", expected: [], found: 1, extra: 0, marks: [true], tolerance: 12, feedback: status === "correct" ? "Correct." : "Partly." },
  submittedAt: "2026-12-04T10:00:00Z",
  revisionOf: number > 1 ? `att_${number - 1}` : null,
  answer: null,
  sequence,
});

/** The pilot state: step 1 solved independently, step 2 revised after a hint, step 3 skipped. */
function pilot(): QuestionState[] {
  const s1 = question("q1", "two-rings");
  s1.attempts = [attempt("q1", 1, 5, "correct")];
  s1.status = { status: "independent", attemptId: "att_1", correctionId: null };
  const s2 = question("q2", "third-ring", "Where is the receiver?");
  const hint = ev("q2", 7, { kind: "hint", level: 1, text: "Only one crossing is on ring C.", author: "tutor", turnId: "t2", messageId: "m2" });
  const first = attempt("q2", 1, 8, "partial", [{ kind: "hint", evidenceId: hint.id, level: 1 }]);
  const revised = attempt("q2", 2, 10, "correct", [
    { kind: "hint", evidenceId: hint.id, level: 1 },
    { kind: "feedback", attemptId: first.id, status: "partial" },
  ]);
  s2.attempts = [first, revised];
  s2.evidence = [hint];
  s2.status = { status: "with_help", attemptId: revised.id, correctionId: null };
  const s3 = question("q3", "touching");
  s3.evidence = [ev("q3", 11, { kind: "skip", reason: null })];
  return [s1, s2, s3];
}

class FakeHost implements AnswerTransport {
  states: QuestionState[] = [question("q1", "s1"), question("q2", "s2")];
  hints = ["First hint", "Second hint"];
  receipts = new Map<string, CommandReceipt<RecordEvidenceResult>>();
  sent: RecordEvidenceCommand[] = [];
  drafts: Array<[string, string]> = [];
  failures: HttpError[] = [];
  seq = 20;
  private ids = 0;
  newId() {
    return `cmd_${++this.ids}`;
  }
  async sleep() {}
  async questions(): Promise<LessonQuestions> {
    return { lessonId: L, questions: structuredClone(this.states) };
  }
  async submit(_l: string, _c: SubmitAnswerCommand): Promise<CommandReceipt<SubmitAnswerResult>> {
    throw new Error("not used");
  }
  async saveDraft(_l: string, questionId: string, text: string) {
    this.drafts.push([questionId, text]);
    return { draft: text ? { questionId, text, updatedAt: "now" } : null };
  }
  async record(_l: string, command: RecordEvidenceCommand): Promise<CommandReceipt<RecordEvidenceResult>> {
    this.sent.push(command);
    const failure = this.failures.shift();
    if (failure) throw failure;
    const seen = this.receipts.get(command.commandId);
    if (seen) return seen;
    const q = this.states.find((s) => s.question.id === command.questionId)!;
    const input = command.evidence;
    let e: Evidence;
    if (input.kind === "hint") {
      const level = q.evidence.filter((x) => x.kind === "hint").length + 1;
      if (level > this.hints.length) throw new HttpError(409, "no_more_hints", "That was the last hint.");
      e = ev(q.question.id, ++this.seq, { kind: "hint", level, text: this.hints[level - 1]! });
    } else if (input.kind === "reveal") {
      e = ev(q.question.id, ++this.seq, { kind: "reveal", text: "At (300, 260)." });
    } else if (input.kind === "skip") {
      e = ev(q.question.id, ++this.seq, { kind: "skip", reason: null });
    } else if (input.kind === "clarification" || input.kind === "thought") {
      e = ev(q.question.id, ++this.seq, { kind: input.kind, text: input.text });
      q.draft = null;
    } else {
      throw new Error("unused");
    }
    q.evidence.push(e);
    const receipt = { commandId: command.commandId, lessonId: L, sequence: this.seq, result: { evidence: e } };
    this.receipts.set(command.commandId, receipt);
    return receipt;
  }
}

const noop = () => {};
const card = (view: Partial<AnswerView> & Pick<AnswerView, "questions">, store?: AnswerStore) =>
  renderToStaticMarkup(
    <QuestionCard
      view={{ submitting: null, error: null, last: null, selected: null, recording: null, ...view }}
      answers={store ?? new AnswerStore(L, new FakeHost())}
      markCount={1}
      marking={false}
      viewing={null}
      onMarkTool={noop}
      onCheck={noop}
    />,
  );
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

it("keeps an unapplied edit and an applied answer out of the next question version", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const state = question("q1", "fractions");
  state.question = { ...state.question, kind: "numeric", criteria: { kind: "numeric", tolerance: 0 } };
  const answers = new AnswerStore(L, new FakeHost());
  const mount = document.body.appendChild(document.createElement("div"));
  const root = createRoot(mount);
  const render = () => act(async () => root.render(
    <QuestionCard view={{ ...answers.state, questions: [state] }} answers={answers}
      markCount={0} marking={false} viewing={null} onMarkTool={noop} onCheck={noop} />,
  ));
  try {
    await render();
    const input = mount.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1/1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => mount.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click());
    expect(mount.querySelector("textarea")?.value).toBe("1/1");
    state.question = { ...state.question, version: 2 };
    await render();
    expect(mount.querySelector("dialog")).toBeNull();
    expect(mount.querySelector("input")?.value).toBe("");
    expect(mount.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    vi.unstubAllGlobals();
  }
});

describe("the question card's history in plain language", () => {
  it("lists the first answer, the hint and the revision in order, with the help seen before each", () => {
    const [, s2] = pilot();
    const lines = historyLines(s2!);
    expect(lines.map((l) => [l.title, l.detail, l.fromChat])).toEqual([
      ["Hint 1", "Only one crossing is on ring C.", true],
      ["First answer", "Partly right · 1 mark · after hint 1", false],
      ["Revised answer (attempt 2)", "Correct · 1 mark · after hint 1", false],
    ]);
  });

  it("keeps the first answer visible after a correction, and strikes a superseded correction", () => {
    const s = question("q1", "s");
    s.attempts = [attempt("q1", 1, 3, "correct")];
    const c1 = ev("q1", 4, { kind: "correction", attemptId: "att_1", text: "I guessed", interpretation: "difficulty", supersedes: null });
    const c2 = ev("q1", 5, { kind: "correction", attemptId: "att_1", text: "No, I knew it", interpretation: "independent", supersedes: c1.id });
    s.evidence = [c1, c2];
    s.status = { status: "independent", attemptId: "att_1", correctionId: c2.id };
    const lines = historyLines(s);
    expect(lines.map((l) => l.title)).toEqual(["First answer", "Correction", "Correction"]);
    expect(lines[0]!.detail).toBe("Correct · 1 mark · on your own");
    expect(lines[1]).toMatchObject({ superseded: true, detail: "“I guessed” — your first answer now counts as still working on it. The answer itself is kept." });
    expect(lines[2]!.superseded).toBeFalsy();
    const html = text(card({ questions: [s] }));
    expect(html).toContain("First answer");
    expect(html).toContain("replaced by a later correction");
  });

  it("renders the pilot state: steps with status, the current step's hint, first answer and revision", () => {
    const questions = pilot();
    // Step 3 (skipped) is settled, so the card follows the last question unless the learner picks one.
    const html = text(card({ questions, selected: "q2" }));
    expect(html).toContain("Question 2 of 3");
    expect(html).toContain("Solved on your own"); // step 1
    expect(html).toContain("Solved with help"); // step 2
    expect(html).toContain("Skipped · not tested yet"); // step 3
    expect(html).toContain("Hint 1 of 2. Only one crossing is on ring C.");
    expect(html).toMatch(/Hint 1 Only one crossing is on ring C\. · from chat First answer Partly right .*after hint 1.* Revised answer \(attempt 2\) Correct/);
    expect(html).toContain("Another hint (2 of 2)");
    expect(statusLine(questions[2]!)).toBe("Skipped · not tested yet");
  });

  it("opens on the first unanswered, unskipped question", () => {
    const [s1, s2, s3] = pilot();
    s2!.attempts = [];
    s2!.status = { status: "unknown", attemptId: null, correctionId: null };
    expect(currentQuestion({ questions: [s1!, s2!, s3!], selected: null })?.question.id).toBe("q2");
    expect(currentQuestion({ questions: [s1!, s2!, s3!], selected: "q3" })?.question.id).toBe("q3");
    expect(currentQuestion({ questions: pilot(), selected: null })?.question.id).toBe("q3");
  });

  it("resumes a diagnostic at an unanswered question after an incorrect attempt", () => {
    const [first, second] = pilot();
    first!.attempts = [attempt("q1", 1, 5, "incorrect")];
    second!.attempts = [];
    const questions = [first!, second!];
    expect(currentQuestion({ questions, selected: null })?.question.id).toBe("q1");
    expect(currentQuestion({ questions, selected: null, advanceAfterSubmission: true })?.question.id).toBe("q2");
  });

  it("a fresh question offers Hint, Show answer and Skip; no history yet", () => {
    const html = card({ questions: [question("q1", "s")] });
    expect(text(html)).toContain("Not tested yet");
    expect(html).toContain('data-testid="ask-hint"');
    expect(text(html)).toMatch(/Hint\s+Show answer\s+Skip/);
    expect(html).not.toContain('data-testid="question-history"');
    expect(html).not.toContain('data-testid="hint-shown"');
  });
});

describe("AnswerStore evidence actions", () => {
  it("Hint: shows the recorded hint only after the host returns it; levels advance; the last hint is reported", async () => {
    const host = new FakeHost();
    const store = new AnswerStore(L, host);
    await store.refresh();
    const h1 = await store.record("q1", { kind: "hint" });
    expect(h1).toMatchObject({ kind: "hint", level: 1, text: "First hint" });
    expect(store.state.questions[0]!.evidence.map((e) => e.kind)).toEqual(["hint"]);
    await store.record("q1", { kind: "hint" });
    expect(await store.record("q1", { kind: "hint" })).toBeNull();
    expect(store.state.error).toBe("That was the last hint.");
    expect(store.state.recording).toBeNull();
  });

  it("a network failure retries with the same command ID, so one hint is recorded", async () => {
    const host = new FakeHost();
    host.failures = [new HttpError(0, "network", "down"), new HttpError(503, "busy", "busy")];
    const store = new AnswerStore(L, host);
    await store.refresh();
    const e = await store.record("q1", { kind: "hint" });
    expect(e).toMatchObject({ level: 1 });
    expect(new Set(host.sent.map((c) => c.commandId)).size).toBe(1);
    expect(host.sent).toHaveLength(3);
    expect(host.states[0]!.evidence).toHaveLength(1);
  });

  it("Skip and Show answer are recorded against the chosen question", async () => {
    const host = new FakeHost();
    const store = new AnswerStore(L, host);
    await store.refresh();
    store.select("q2");
    expect(store.current?.question.id).toBe("q2");
    await store.record("q2", { kind: "skip" });
    await store.record("q2", { kind: "reveal" });
    expect(host.sent.map((c) => [c.questionId, c.evidence.kind])).toEqual([
      ["q2", "skip"],
      ["q2", "reveal"],
    ]);
    expect(text(card(store.state, store))).toContain("Answer. At (300, 260).");
  });

  it("keeps an in-flight draft across refresh and finishes saving it before sending", async () => {
    const host = new FakeHost();
    let finish!: () => void;
    const started = new Promise<void>((resolve) => {
      host.saveDraft = async () => {
        resolve();
        await new Promise<void>((done) => { finish = done; });
        return { draft: null };
      };
    });
    const store = new AnswerStore(L, host);
    await store.refresh();
    store.editDraft("q1", "My working", 0);
    await started;
    await store.refresh();
    expect(store.current?.draft?.text).toBe("My working");
    const recorded = store.record("q1", { kind: "thought", text: "My working" });
    expect(host.sent).toEqual([]);
    finish();
    await recorded;
    expect(store.current?.draft).toBeNull();
  });

  it("the card's text is a draft (debounced, latest only) until it is sent as a question or as working", async () => {
    const host = new FakeHost();
    const store = new AnswerStore(L, host);
    await store.refresh();
    store.editDraft("q1", "What does", 0);
    store.editDraft("q1", "What does cross mean?", 0);
    expect(store.state.questions[0]!.draft?.text).toBe("What does cross mean?");
    await new Promise((r) => setTimeout(r, 5));
    expect(host.drafts).toEqual([["q1", "What does cross mean?"]]);
    expect(host.states[0]!.evidence).toEqual([]); // a draft is not evidence
    await store.record("q1", { kind: "clarification", text: "What does cross mean?" });
    expect(store.state.questions[0]!.draft).toBeNull();
    expect(host.states[0]!.evidence.map((e) => e.kind)).toEqual(["clarification"]);
  });
});
