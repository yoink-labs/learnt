import {
  assessmentReadiness, assessmentReview, glossaryExchanges, gradeNumericAnswer, gradeRingAnswer, parseNumberAnswer, questionOptions, ringCircle, strongest,
  type NumericCriteria, type RingIntersectionCriteria, type AssessmentAction, type AssessmentAnswer, type AssessmentCommand, type AssessmentDraft,
  type AssessmentAttempt, type AssessmentItem, type AssessmentLibrary, type AssessmentResponse, type AssessmentResult,
  type AssessmentRun, type AssessmentRunSummary, type AssessmentSkill, type AssessmentVersion,
  type AuthoredQuestion, type Circle, type Point, type SkillStatus, type StudySubmissionHelp,
} from "@learnt/protocol";
import type { TutorAdapter, TutorPrompt } from "@learnt/bridge";
import type { CanvasStore } from "./canvas.ts";
import { utcnow, type Database, type Row } from "./db.ts";
import { choiceKey, criteriaOf, hintsOf, toQuestion } from "./questions.ts";
import { CommandRejected, newId, payloadHash, toMessage } from "./store.ts";
import type { StudyStore } from "./study.ts";
import type { TutorRouter } from "./routing.ts";

interface Item {
  question: AssessmentItem;
  criteria: NumericCriteria | RingIntersectionCriteria | { kind: "choice"; key: number[] } | { kind: "rubric"; rubric: string };
  hints: string[];
  solution: string | null;
}

interface Definition extends Omit<AssessmentVersion, "items"> {
  items: Item[];
}

interface Progress {
  index: number;
  responses: AssessmentResponse[];
}

type ActCommand = Extract<AssessmentCommand, { kind: "act" }>;
type InterviewAction = Extract<AssessmentAction, { kind: "clarification" | "collaboration" }>;

function json<T>(value: Row[string] | undefined): T { return JSON.parse(String(value)) as T; }
function bad(message: string): never { throw new CommandRejected("bad_request", message, 400); }
function conflict(message: string): never { throw new CommandRejected("assessment_changed", message, 409); }
function missing(message: string): never { throw new CommandRejected("not_found", message, 404); }

function publicVersion({ items, ...definition }: Definition): AssessmentVersion {
  return { ...definition, items: items.map(({ question }) => question) };
}

function summary(row: Row, definition: Definition, progress: Progress): AssessmentRunSummary {
  const completed = progress.responses.filter(({ attempts }) => attempts.length > 0).length;
  const skipped = progress.responses.filter(({ state }) => state === "skipped").length;
  return {
    id: String(row.id), assessmentId: definition.id, version: definition.version, title: definition.title,
    revision: Number(row.revision), state: row.state as AssessmentRunSummary["state"],
    completed, skipped, remaining: progress.responses.length - completed - skipped,
  };
}

function assessedStatus(attempt: AssessmentAttempt, notes: AssessmentResponse["notes"]): SkillStatus | undefined {
  const grade = attempt.grade;
  if (!grade) return assessmentReview(notes, attempt.id)?.outcome;
  if (!grade.correct) return "difficulty";
  return attempt.support.some(({ kind }) => kind !== "clarification") ? "with_help" : "independent";
}

function skillEvidence(definition: Definition, progress: Progress): AssessmentSkill[] {
  const skills = new Map<string, AssessmentSkill>();
  definition.items.forEach(({ question: { skill } }, index) => {
    let best = skills.get(skill.id) ?? { skill, status: "unknown" as const, attemptId: null, index };
    const { attempts, notes } = progress.responses[index]!;
    for (const attempt of attempts) {
      const status = assessedStatus(attempt, notes);
      if (!status) continue;
      const candidate: AssessmentSkill = { skill, status, attemptId: attempt.id, index };
      if (strongest({ ...best, correctionId: null }, { ...candidate, correctionId: null }).attemptId === attempt.id) best = candidate;
    }
    skills.set(skill.id, best);
  });
  return [...skills.values()];
}

/** Only finished rounds contribute assessment evidence to a linked study goal. */
export function assessmentGoalEvidence(db: Database, goalId: string) {
  const evidence = new Map<string, AssessmentSkill & { runId: string }>();
  const anchors = new Map<string, string>();
  const submissions: (StudySubmissionHelp & { skillId: string; submittedAt: string })[] = [];
  for (const row of db.all(
    `SELECT r.id, r.state_json, v.definition_json FROM assessment_versions v
       JOIN assessment_runs r USING (assessment_id, version) WHERE v.goal_id = ? AND r.state = 'finished'
       ORDER BY r.rowid DESC`, goalId,
  )) {
    const definition = json<Definition>(row.definition_json);
    const progress = json<Progress>(row.state_json);
    const runId = String(row.id);
    for (const candidate of skillEvidence(definition, progress)) {
      if (!candidate.attemptId) continue;
      const previous = evidence.get(candidate.skill.id);
      if (!previous || strongest({ ...previous, correctionId: null }, { ...candidate, correctionId: null }).attemptId === candidate.attemptId) {
        evidence.set(candidate.skill.id, { ...candidate, runId });
      }
    }
    definition.items.forEach(({ question }, index) => {
      const { attempts, notes } = progress.responses[index]!;
      for (const attempt of attempts) {
        submissions.push({ skillId: question.skill.id, submittedAt: attempt.submittedAt, attemptId: attempt.id,
          lessonId: null, assessment: { runId, index }, assistance: [...new Set(attempt.support.map(({ kind }) => kind))] });
        const previous = anchors.get(question.skill.id);
        if (assessedStatus(attempt, notes) && (!previous || attempt.submittedAt < previous)) anchors.set(question.skill.id, attempt.submittedAt);
      }
    });
  }
  return { evidence, anchors, submissions };
}

function diagramRings(item: Item, ringIds: string[]): Circle[] {
  return ringIds.map((id) => {
    const object = item.question.diagram?.objects.find((object) => object.id === id && object.kind === "ring");
    if (!object) return bad("That saved question has an incomplete diagram.");
    return ringCircle(object);
  });
}

function validateAnswer(item: Item, answer: AssessmentAnswer, submitting: boolean): void {
  if (item.criteria.kind === "choice") {
    const count = item.question.options!.length;
    if (!Array.isArray(answer) || answer.some((i) => typeof i !== "number" || i >= count)
      || new Set<number | Point>(answer).size !== answer.length || (item.question.kind === "single" && answer.length > 1)) bad("Select valid choices.");
    if (submitting && !answer.length) bad("Select an answer first.");
  } else if (item.criteria.kind === "ring_intersection") {
    if (!Array.isArray(answer) || answer.some((point) => typeof point !== "object")) bad("Mark positions on the diagram.");
  } else {
    if (typeof answer !== "string") return bad("Enter a text answer.");
    if (submitting && !answer.trim()) bad("Enter an answer first.");
  }
}

function grade(item: Item, answer: AssessmentAnswer) {
  const criteria = item.criteria;
  switch (criteria.kind) {
    case "choice": {
      const picked = answer as number[];
      const correct = picked.length === criteria.key.length && criteria.key.every((i) => picked.includes(i));
      return { correct, feedback: correct ? "Correct." : "The selection differs from the answer key." };
    }
    case "numeric": {
      const given = answer as string;
      const number = parseNumberAnswer(given);
      if (number === null) return bad("Enter a number or fraction such as 3/4.");
      const { correct, feedback } = gradeNumericAnswer(criteria, given, number);
      return { correct, feedback };
    }
    case "ring_intersection": {
      const { correct: matches, found, expected } = gradeRingAnswer(diagramRings(item, criteria.ringIds), answer as Point[], criteria.tolerance);
      const correct = matches && (answer as Point[]).length === expected.length;
      return { correct, feedback: correct ? "Correct." : `You marked ${found} of ${expected.length} shared intersections. Check the positions and number of marks.` };
    }
    case "rubric":
      return undefined;
  }
}

function solutionFor(item: Item): string | null {
  if (item.solution) return item.solution;
  const criteria = item.criteria;
  switch (criteria.kind) {
    case "choice":
      return criteria.key.map((i) => item.question.options![i]).join("\n");
    case "numeric":
      return `${criteria.value}${criteria.unit ? ` ${criteria.unit}` : ""}`;
    case "ring_intersection": {
      const { expected } = gradeRingAnswer(diagramRings(item, criteria.ringIds), [], criteria.tolerance);
      return expected.length ? expected.map(({ x, y }) => `(${Math.round(x)}, ${Math.round(y)})`).join(" and ") : "The rings have no common intersection.";
    }
    case "rubric":
      return null;
  }
}

export class AssessmentStore {
  private readonly stop = new AbortController();
  private readonly interviews = new Map<string, { hash: string; result: Promise<AssessmentResult> }>();

  constructor(readonly db: Database, readonly canvas: CanvasStore, readonly study: StudyStore,
    private readonly adapter: TutorAdapter, private readonly router: TutorRouter, private readonly interviewTimeoutMs = 45_000) {}

  close() { this.stop.abort(); }

  library(): AssessmentLibrary {
    return this.db.read(() => ({
      questionnaires: this.db.all(
        `SELECT definition_json FROM assessment_versions v WHERE version = (
           SELECT MAX(version) FROM assessment_versions WHERE assessment_id = v.assessment_id
         ) ORDER BY rowid DESC`,
      ).map((row) => publicVersion(json(row.definition_json))),
      runs: this.db.all(
        "SELECT r.*, v.definition_json FROM assessment_runs r JOIN assessment_versions v USING (assessment_id, version) ORDER BY r.rowid DESC",
      ).map((row) => summary(row, json(row.definition_json), json(row.state_json))),
    }));
  }

  run(id: string): AssessmentRun {
    const row = this.runRow(id);
    const definition = json<Definition>(row.definition_json);
    const progress = json<Progress>(row.state_json);
    const overview = summary(row, definition, progress);
    const finished = overview.state === "finished";
    const showGrades = finished || definition.format === "pair";
    return {
      ...overview, index: progress.index, questionnaire: publicVersion(definition),
      responses: progress.responses.map((response, index) => {
        const { criteria, question } = definition.items[index]!;
        const showGlossary = finished || (definition.format === "pair" && response.support.some(({ kind }) => kind === "reveal"));
        const glossary = showGlossary && question.source && this.sourceGlossary(question.source);
        return {
          ...response, attempts: response.attempts.map(({ grade, ...attempt }) => showGrades && grade ? { ...attempt, grade } : attempt),
          ...(finished && criteria.kind === "rubric" ? { rubric: criteria.rubric } : {}),
          ...(glossary ? { glossary } : {}),
        };
      }),
      skills: finished ? skillEvidence(definition, progress) : [],
      readiness: finished && definition.goalId ? assessmentReadiness(this.study.plan(definition.goalId, { includeDeleted: true })) : null,
    };
  }

  private sourceGlossary(source: NonNullable<AssessmentItem["source"]>) {
    const row = source.messageId
      ? this.db.get("SELECT * FROM messages WHERE id = ? AND lesson_id = ? AND author = 'tutor'", source.messageId, source.lessonId)
      : this.db.get(
          `SELECT m.* FROM bank_cards c JOIN questions q ON q.id = c.question_id AND q.version = c.question_version
             JOIN messages m ON m.turn_id = q.turn_id AND m.lesson_id = q.lesson_id
             WHERE c.id = ? AND q.lesson_id = ? AND q.version = ? AND m.author = 'tutor'
             ORDER BY m.position LIMIT 1`, source.cardId, source.lessonId, source.questionVersion,
        );
    return row && glossaryExchanges([toMessage(row)])[0];
  }

  apply(command: AssessmentCommand): AssessmentResult | Promise<AssessmentResult> {
    const hash = payloadHash("assessment", command);
    const previous = this.receipt(command.commandId, hash);
    if (previous) return previous;
    const pending = this.interviews.get(command.commandId);
    if (pending) {
      if (pending.hash !== hash) conflict("That command ID was already used for a different action.");
      return pending.result;
    }
    if (command.kind === "act" && (command.action.kind === "clarification" || command.action.kind === "collaboration")) {
      const result = this.ask(command, command.action, hash).finally(() => this.interviews.delete(command.commandId));
      this.interviews.set(command.commandId, { hash, result });
      return result;
    }
    return this.commit(command, hash);
  }

  private receipt(commandId: string, hash: string): AssessmentResult | undefined {
    const receipt = this.db.get("SELECT * FROM assessment_receipts WHERE command_id = ?", commandId);
    if (!receipt) return;
    if (receipt.payload_hash !== hash) conflict("That command ID was already used for a different action.");
    return json(receipt.result_json);
  }

  private commit(command: AssessmentCommand, hash: string, reply?: string): AssessmentResult {
    return this.db.write(() => {
      const previous = this.receipt(command.commandId, hash);
      if (previous) return previous;
      const result = command.kind === "save" ? this.saveIn(command.questionnaire, command.id, command.expectedVersion)
        : command.kind === "start" ? this.start(command) : this.act(command, reply);
      this.db.run("INSERT INTO assessment_receipts VALUES (?, ?, ?)", command.commandId, hash, JSON.stringify(result));
      return result;
    });
  }

  private async ask(command: ActCommand, action: InterviewAction, hash: string): Promise<AssessmentResult> {
    const { definition, progress, state } = this.currentRound(command);
    if (state !== "active") conflict("This round is not active.");
    if (action.index !== undefined && action.index !== progress.index) conflict("Ask about the current question.");
    if (action.kind === "collaboration" && definition.format !== "pair") conflict("Independent rounds only allow requirements clarification.");
    const { prompt, options, unit } = definition.items[progress.index]!.question;
    const history = progress.responses[progress.index]!.support.filter(({ kind }) => kind === action.kind)
      .slice(-4).map(({ text, reply }) => ({ text, reply }));
    const requirements = prompt.split(/\n+|(?<=[.!?])\s+/).map((part) => part.trim()).filter(Boolean);
    if (unit) requirements.push(`Give your answer in ${unit}.`);
    const interview = action.kind === "clarification"
      ? { kind: action.kind, requirements, history } : { kind: action.kind, prompt, options, history };
    const answer = await this.interviewerReply(action.text.trim(), interview);
    let reply = answer;
    if (interview.kind === "clarification") {
      // Only public wording or a fixed reply can come back from a clarification turn.
      const requirement = /^(0|[1-9]\d*)$/.test(answer) ? requirements[Number(answer)] : undefined;
      reply = requirement ? `The question specifies: ${requirement}`
        : answer === "unspecified" ? "The question leaves that unspecified. State your assumption in your answer."
        : definition.format === "independent" ? "I can clarify the requirements now. We’ll discuss approaches, hints, and feedback in the debrief."
        : "That goes beyond the requirements. Switch to Collaboration to discuss your approach.";
    }
    // Recheck the revision inside the write. The learner may have moved on while the interviewer answered.
    return this.commit(command, hash, reply);
  }

  private async interviewerReply(text: string, interview: NonNullable<TutorPrompt["interview"]>): Promise<string> {
    const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(this.interviewTimeoutMs)]);
    const choice = this.router.config()?.routing.tutors.find(({ modelId }) => !this.router.coolingDown(modelId));
    const turnId = newId("interview");
    let threadId: string | undefined;
    let onAbort: (() => void) | undefined;
    const release = async (id: string) => {
      try { await this.adapter.releaseThread?.(id); }
      catch (error) { console.warn("[learnt] Could not release the interviewer thread.", error); }
    };
    try {
      const reply = await new Promise<string>((resolve, reject) => {
        signal.throwIfAborted();
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
        void this.adapter.openThread({
          lessonId: turnId, model: choice?.modelId ?? null, history: [], role: "consultant",
          purpose: "interview", transient: true, signal,
        }).then((thread) => {
          if (signal.aborted) {
            void release(thread.threadId);
            return;
          }
          threadId = thread.threadId;
          if (thread.classroom) throw new Error("The interviewer needs a thread without classroom tools.");
          this.adapter.send({ threadId, turnId, text, interview, effort: choice?.effort }, {
            delta() {},
            completed: resolve,
            error: ({ message }) => reject(new Error(message)),
            cancelled: () => reject(new Error("The interviewer stopped before replying.")),
          });
        }).catch(reject);
      });
      signal.throwIfAborted();
      if (!reply.trim() || reply.length > 8000) throw new Error("The interviewer returned an invalid reply.");
      return reply.trim();
    } catch {
      throw new CommandRejected("interviewer_unavailable", "The interviewer couldn’t reply. Try asking again.", 503);
    } finally {
      if (onAbort) signal.removeEventListener("abort", onAbort);
      if (threadId) {
        if (signal.aborted) {
          try { this.adapter.cancel({ threadId, turnId }); }
          catch (error) { console.warn("[learnt] Could not cancel the interviewer turn.", error); }
        }
        void release(threadId);
      }
    }
  }

  private runRow(id: string): Row {
    return this.db.get("SELECT r.*, v.definition_json FROM assessment_runs r JOIN assessment_versions v USING (assessment_id, version) WHERE r.id = ?", id)
      ?? missing("Assessment run not found.");
  }

  private bankItem(cardId: string): Item {
    const row = this.db.get(
      `SELECT q.* FROM bank_cards c JOIN questions q
         ON q.id = c.question_id AND q.version = c.question_version WHERE c.id = ?`, cardId,
    ) ?? missing("Saved question not found.");
    const { lessonId, prompt, skill, version, criteria: presentation, turnId, canReveal } = toQuestion(row);
    const criteria = criteriaOf(row);
    const sequence = Number(row.sequence);
    const messageId = turnId ? this.db.get(
      "SELECT id FROM messages WHERE turn_id = ? AND author = 'tutor' ORDER BY position LIMIT 1", turnId,
    )?.id : null;
    const hints = hintsOf(row);
    const question = {
      prompt, skill, hintCount: hints.length, canReveal: canReveal ?? true,
      source: { cardId, lessonId, questionVersion: version, messageId: messageId ? String(messageId) : null },
    };
    const common = { hints, solution: row.solution ? String(row.solution) : null };
    if (criteria.kind === "ring_intersection") {
      const diagram = { sequence, objects: this.canvas.objectsAtIn(lessonId, sequence).filter(({ kind }) => kind !== "mark") };
      const item: Item = { ...common, question: { ...question, kind: "diagram", diagram }, criteria };
      diagramRings(item, criteria.ringIds);
      return item;
    }
    if (criteria.kind === "numeric") return { ...common, question: { ...question, kind: "numeric", unit: criteria.unit }, criteria };
    if ("key" in criteria) {
      return { ...common, question: { ...question, kind: criteria.kind === "multiple_choice" ? "multiple" : "single",
        options: [...questionOptions(presentation)!] }, criteria: { kind: "choice", key: choiceKey(criteria) } };
    }
    return { ...common, question: { ...question, kind: criteria.kind === "code" ? "code" : "text" },
      criteria: { kind: "rubric", rubric: criteria.rubric } };
  }

  private freeze(input: AuthoredQuestion, prior: Definition | null): Item {
    if (input.kind === "keep") return prior?.items[input.index] ?? bad("Select a question from the previous version.");
    if (input.kind === "bank") return this.bankItem(input.cardId);
    const hints = input.hint ? [input.hint.trim()] : [];
    const question: AssessmentItem = { kind: input.kind, prompt: input.prompt.trim(), skill: input.skill, hintCount: hints.length, canReveal: "options" in input || !!input.solution };
    let criteria: Item["criteria"];
    if ("options" in input) {
      if (input.options.length < 2 || new Set(input.options.map((option) => option.trim())).size !== input.options.length
        || new Set(input.key).size !== input.key.length || input.key.some((i) => i >= input.options.length)
        || !input.key.length || (input.kind === "single" && input.key.length !== 1)) bad("Add distinct choices and select a valid answer key.");
      question.options = input.options.map((option) => option.trim());
      criteria = { kind: "choice", key: input.key };
    } else {
      if (input.publicCriteria) question.publicCriteria = input.publicCriteria.trim();
      criteria = { kind: "rubric", rubric: input.rubric.trim() };
    }
    return { question, criteria, hints, solution: input.solution?.trim() ?? null };
  }

  /** Classroom tool calls have an outer transaction and their own receipts. */
  saveIn(questionnaire: AssessmentDraft, existingId?: string, expectedVersion?: number): AssessmentResult {
    const id = existingId ?? newId("assessment");
    const row = existingId ? this.db.get(
      "SELECT version, definition_json FROM assessment_versions WHERE assessment_id = ? ORDER BY version DESC LIMIT 1", id,
    ) : undefined;
    const latest = row?.version;
    const prior = row ? json<Definition>(row.definition_json) : null;
    if (existingId && !latest) missing("Questionnaire not found.");
    if (expectedVersion !== (latest ?? undefined)) conflict("The questionnaire changed. Reload before saving a new version.");
    const { items, title, objective, format, goalId } = questionnaire;
    if (goalId && goalId !== prior?.goalId &&
        !this.db.get("SELECT 1 FROM study_goals WHERE lesson_id = ? AND deleted_at IS NULL", goalId)) {
      missing("Study goal not found.");
    }
    const version = Number(latest ?? 0) + 1;
    const definition: Definition = { id, version, title: title.trim(), objective: objective.trim(), format, goalId, items: items.map((item) => this.freeze(item, prior)) };
    this.db.run("INSERT INTO assessment_versions VALUES (?, ?, ?, ?)", id, version, goalId, JSON.stringify(definition));
    return { kind: "save", id, version };
  }

  private start(command: Extract<AssessmentCommand, { kind: "start" }>): AssessmentResult {
    const row = this.db.get("SELECT definition_json FROM assessment_versions WHERE assessment_id = ? AND version = ?", command.id, command.version)
      ?? missing("Questionnaire version not found.");
    const definition = json<Definition>(row.definition_json);
    if (!definition.items.length) bad("Add a question before starting.");
    const id = newId("run");
    const progress: Progress = { index: 0, responses: definition.items.map(() => ({ draft: null, state: "pending", attempts: [], support: [], notes: [] })) };
    this.db.run("INSERT INTO assessment_runs VALUES (?, ?, ?, 1, 'active', ?)", id, command.id, command.version, JSON.stringify(progress));
    return { kind: "run", id, revision: 1 };
  }

  private currentRound({ id, expectedRevision }: ActCommand) {
    const row = this.runRow(id);
    if (row.revision !== expectedRevision) conflict("This round changed on another client. Review the current question before trying again.");
    return { state: row.state as AssessmentRunSummary["state"], definition: json<Definition>(row.definition_json),
      progress: json<Progress>(row.state_json) };
  }

  private act(command: ActCommand, reply?: string): AssessmentResult {
    const { id, expectedRevision, action } = command;
    const { definition, progress, state } = this.currentRound(command);
    const nextState = this.update(state, definition, progress, action, reply);
    const revision = expectedRevision + 1;
    this.db.run("UPDATE assessment_runs SET revision = ?, state = ?, state_json = ? WHERE id = ?", revision, nextState, JSON.stringify(progress), id);
    return { kind: "run", id, revision };
  }

  private update(state: AssessmentRunSummary["state"], definition: Definition, progress: Progress, action: AssessmentAction, reply?: string): AssessmentRunSummary["state"] {
    const current = progress.responses[progress.index]!;
    const item = definition.items[progress.index]!;
    if (action.kind === "note") {
      const response = progress.responses[action.index] ?? missing("Question not found in this round.");
      if (action.note.kind === "feedback" && (state !== "finished" || !action.attemptId)) {
        conflict("Choose a submitted answer in the debrief to record review feedback.");
      }
      if (action.attemptId && !response.attempts.some(({ id }) => id === action.attemptId)) missing("Submission not found for this question.");
      if (action.note.kind === "feedback" && action.note.outcome && definition.items[action.index]!.criteria.kind !== "rubric") {
        bad("Record a review outcome for an open response.");
      }
      if (state !== "finished" && action.index !== progress.index) conflict("Open the current question to add a note.");
      response.notes.push({ id: newId("note"), attemptId: action.attemptId, note: action.note });
      return state;
    }
    if ((action.kind === "hint" || action.kind === "reveal") && state === "finished") {
      this.help(definition, progress, action);
      return state;
    }
    if (action.kind === "resume" && state === "paused") return "active";
    if (state !== "active") conflict("This round is not active.");
    switch (action.kind) {
      case "resume": return state;
      case "pause": return "paused";
      case "finish":
        if (current.state === "submitted") current.state = "completed";
        return "finished";
      case "skip":
      case "advance":
        if (action.kind === "skip" ? current.state !== "pending" || current.attempts.length > 0 : current.state !== "submitted") {
          conflict("Submit an answer or skip the unanswered question before continuing.");
        }
        current.state = action.kind === "skip" ? "skipped" : "completed";
        if (progress.index === progress.responses.length - 1) return "finished";
        progress.index += 1;
        break;
      case "revise":
        if (current.state !== "submitted") conflict("Submit an answer before revising it.");
        current.state = "pending";
        const previous = current.attempts.at(-1)!;
        current.draft = previous.answer;
        if (definition.format === "pair" && previous.grade) {
          current.support.push({ kind: "feedback", text: previous.grade.feedback });
        }
        break;
      case "draft":
      case "submit":
        if (current.state !== "pending") conflict("This submission is already closed. Choose Revise to try again.");
        validateAnswer(item, action.answer, action.kind === "submit");
        if (action.kind === "draft") {
          current.draft = action.answer;
        } else {
          current.attempts.push({
            id: newId("assessment_attempt"), submittedAt: utcnow(), answer: action.answer,
            revisionOf: current.attempts.at(-1)?.id ?? null, support: [...current.support], grade: grade(item, action.answer),
          });
          current.draft = null;
          current.state = "submitted";
        }
        break;
      case "clarification":
      case "collaboration":
        current.support.push({ kind: action.kind, text: action.text.trim(), reply });
        break;
      case "hint":
      case "reveal":
        if (definition.format !== "pair" || action.index !== progress.index) conflict("Help for this question is held until the debrief.");
        this.help(definition, progress, action);
        break;
    }
    return state;
  }

  private help(definition: Definition, progress: Progress, { index, kind }: { index: number; kind: "hint" | "reveal" }): void {
    const response = progress.responses[index] ?? missing("Question not found in this round.");
    const item = definition.items[index]!;
    const text = kind === "hint" ? item.hints[response.support.filter((support) => support.kind === "hint").length]
      : item.question.canReveal ? solutionFor(item) : null;
    if (!text) conflict(kind === "hint" ? "There are no more hints for this question." : "There is no authored solution. Review the evaluation criteria.");
    if (kind === "reveal" && response.support.some((support) => support.kind === "reveal")) return;
    response.support.push({ kind, text });
  }
}
