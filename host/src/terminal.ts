import { stdin, stdout } from "node:process";
import { clearLine, createInterface, cursorTo } from "node:readline";
import type { Readable, Writable } from "node:stream";
import WebSocket from "ws";
import {
  activeQuestion, glossaryExchanges, HttpError, isQuestionOpen, markBox, MARK_SIZE, newCommandId, openLessonFeed, questionOptions, WORLD_LIMIT,
  type AnswerInput, type CancelTurnResult, type Lesson, type LessonCommand, type LessonFeedState, type LessonQuestions, type LessonSnapshot,
  type Message, type PracticeCardResult, type QuestionState, type ReadingState, type RecordEvidenceResult, type RelatedLesson, type SaveCardResult, type SubmitAnswerResult, type Turn,
} from "@learnt/protocol";
import { MAX_MESSAGE } from "./protocol.ts";
import { BANK_HELP, terminalBank } from "./terminalBank.ts";
import type { TerminalConnection } from "./terminalLaunch.ts";
import { PRACTICE_HELP, terminalPractice } from "./terminalPractice.ts";
import { STUDY_HELP, terminalStudy } from "./terminalStudy.ts";
import { answerHistory, diagramDescription, proseBlock, questionDescription, terminalText, textBlock, transcriptLine } from "./terminalView.ts";

const CLIENT_ID = "terminal";
const HELP = `Terminal classroom
  :lessons          List lessons
  :open <number>    Open a lesson from the list
  :resume           Continue the most recent lesson
  :glossary         Show terms explained in the current lesson
  :source <number>  Inspect a cited exchange in place
  :resume-lesson <number>  Resume the lesson from a tutor citation
  :show             Refresh transcript, question, draft, and diagram
  <text>            Save text as your message draft
  :draft <text>     Set the draft explicitly; :draft clears it
  :send             Send your message draft to the tutor
  :freeform         Pause the open question to practice in conversation
  :return           Reopen the paused question and its saved draft
  :choose <numbers> Save choices without submitting (e.g. :choose 1 3)
  :choose           Clear the saved choices
  :check <answer>   Submit a typed answer or choice numbers (e.g. :check 1 3)
  :check            Submit your saved choices or code
  :ask <text>       Ask for clarification on the open question
  :think <text>     Share your thinking on the open question
  :hint             Request the next hint for the open question
  :reveal           Reveal the solution to the open question
  :skip             Skip the open question
  :code             Enter multiline code, then :save, :check, or :cancel
  :mark <x> <y>     Add a candidate mark for a diagram question
  :unmark <id>      Remove a candidate mark shown in the diagram
  :check            Submit the candidate marks you last reviewed
  :stop             Stop the running tutor reply
  :retry            Retry a command with a lost receipt or an interrupted tutor reply
${PRACTICE_HELP}
${STUDY_HELP}
${BANK_HELP}
  :help             Show commands
  :quit             Leave the classroom`;

function turnLine(turn: Turn, latest: boolean): string {
  switch (turn.status) {
    case "streaming": return "The tutor is replying… Use :stop to stop it.";
    case "interrupted": return (turn.reason === "cancelled" ? "The tutor reply was stopped." : "The tutor reply was interrupted.")
      + (latest ? " Use :retry to try again." : "");
    case "failed": return textBlock("The tutor could not reply.", turn.error?.message ?? "See the host for details.");
    case "completed": return "";
  }
}

type QuestionScope = "due-review" | PracticeCardResult;
type QuestionFocus = { questionId: string; pausedVersion?: number };

function choiceIndices(values: string[], optionCount: number, verb: string): number[] {
  const choices = values.map((value) => /^\d+$/.test(value) ? Number(value) - 1 : -1);
  if (choices.some((index) => index < 0 || index >= optionCount)) {
    throw new Error(`Use ${verb} followed by the choice numbers.`);
  }
  return choices;
}

interface OpenLesson {
  snapshot: LessonSnapshot;
  question: QuestionState | null;
  questions: LessonQuestions["questions"];
  draft: Pick<ReadingState, "draft" | "draftAt"> & { unsaved?: true };
  scope?: QuestionScope;
  focus?: QuestionFocus;
}

export async function runTerminal(
  connection: TerminalConnection,
  source: Readable & { isTTY?: boolean } = stdin,
  output: Writable & { isTTY?: boolean } = stdout,
  practiceOptions?: { dataDir: string; reconnect: () => Promise<TerminalConnection> },
): Promise<void> {
  let { api } = connection;
  const start = await api.continuePreview(CLIENT_ID).catch((cause) => {
    if (!practiceOptions) throw cause;
    return null;
  });
  const interactive = Boolean(source.isTTY && output.isTTY);
  const write = (text: string) => output.write(text + "\n");
  const connect = practiceOptions?.reconnect ?? (async () => connection);
  const practice = practiceOptions && terminalPractice(practiceOptions.dataDir, async () => (await connect()).api, write);
  const study = terminalStudy(connect, write, (lessonId, recovered) => open(lessonId, "due-review", recovered));
  const bank = terminalBank({
    bank: () => api.bank(),
    revisitCard: (lessonId, cardId) => api.revisitCard(lessonId, cardId),
  }, write, async (lessonId, cardId) => {
    if (pending) throw new Error("Use :retry to resolve the pending command first.");
    await dispatch(lessonId, { commandId: newCommandId(), kind: "card.practice", cardId });
  });
  const input = createInterface({ input: source, output, terminal: interactive, prompt: "learnt> ", crlfDelay: Infinity });
  const lines = input[Symbol.asyncIterator]();
  const prompt = () => { if (interactive) input.prompt(true); };
  let lessons: Lesson[] = [];
  let current: OpenLesson | undefined;
  let pending: { lessonId: string; command: LessonCommand } | undefined;
  let codeLines: string[] | undefined;
  let stopFeed: (() => void) | undefined;
  let busy = true;
  let feed: LessonFeedState | undefined;
  let feedError: string | null = null;
  let reviewedSequence = 0;
  let seenMessages = new Set<string>();
  let seenTurns = new Map<string, Turn["status"]>();
  // Keep printed command targets stable across refreshes, feed updates, and lesson switches.
  const sources: Pick<RelatedLesson, "lessonId" | "messageId">[] = [];

  function sourceNumber(source: (typeof sources)[number]): number {
    const index = sources.findIndex(({ lessonId, messageId }) => lessonId === source.lessonId && messageId === source.messageId);
    return index === -1 ? sources.push(source) : index + 1;
  }

  function renderMessage(message: Message): string {
    const source = message.relatedLesson;
    if (message.author !== "tutor" || !source) return transcriptLine(message);
    return transcriptLine(message, sourceNumber(source));
  }

  async function citedExchange(verb: string, arg: string) {
    const source = /^[1-9]\d*$/.test(arg) ? sources[Number(arg) - 1] : undefined;
    if (!source) throw new Error(`Use ${verb} with a citation number shown in a tutor reply or the glossary.`);
    const snapshot = await api.snapshot(source.lessonId).catch((err: unknown) => {
      if (err instanceof HttpError && err.status === 404) return null;
      throw err;
    });
    const cited = snapshot?.messages.find(({ id }) => id === source.messageId);
    if (!snapshot || !cited) throw new Error("The cited exchange is no longer available.");
    return { snapshot, cited };
  }

  function flushUpdates(): boolean {
    if (!feed) return false;
    const { state, error } = feed;
    const updates: string[] = [];
    if (error && error !== feedError) updates.push(terminalText(error));
    feedError = error;
    if (state && state.sequence >= reviewedSequence) {
      for (const message of state.messages) {
        if (seenMessages.has(message.id)) continue;
        seenMessages.add(message.id);
        updates.push(renderMessage(message));
      }
      let completed = false;
      const turns = Object.values(state.turns);
      for (const turn of turns) {
        if (seenTurns.get(turn.id) === turn.status) continue;
        seenTurns.set(turn.id, turn.status);
        if (turn.status !== "completed") updates.push(turnLine(turn, turn === turns.at(-1)));
        else completed = true;
      }
      if (completed) updates.push("Use :show to refresh the question and diagram.");
    }
    if (!updates.length) return false;
    if (interactive) {
      clearLine(output, 0);
      cursorTo(output, 0);
    }
    write(updates.join("\n"));
    return true;
  }

  async function review(
    lessonId: string, draft: OpenLesson["draft"], scope?: QuestionScope, lessonApi = api, focus?: QuestionFocus,
  ): Promise<OpenLesson> {
    const [snapshot, { questions }, saved] = await Promise.all([
      lessonApi.snapshot(lessonId),
      lessonApi.questions(lessonId),
      // The host restores the last view for this lesson. Explicit practice and due reviews keep their own target.
      scope === undefined && !focus ? lessonApi.canvasView(lessonId, CLIENT_ID, CLIENT_ID) : undefined,
    ]);
    if (focus) {
      const question = focus.pausedVersion === undefined
        ? questions.find((row) => row.question.id === focus.questionId) ?? null
        : null;
      return { snapshot, question, questions, draft, scope, focus };
    }
    if (typeof scope !== "object") {
      const selected = questions.find((row) => row.question.id === saved?.view?.selectedQuestionId && isQuestionOpen(row));
      return { snapshot, question: selected ?? activeQuestion(questions), questions, draft, scope };
    }
    // A practice review targets the question from this request, including a retried tutor turn.
    // Until it arrives, an answer must never fall through to an older question.
    const practiceTurns = new Set(snapshot.turns
      .filter((turn) => turn.learnerMessageId === scope.messageId)
      .map((turn) => turn.id));
    const question = questions.find(({ question }) =>
      question.practiceOf === scope.cardId && question.turnId !== null && practiceTurns.has(question.turnId)) ?? null;
    return { snapshot, question, questions, draft, scope };
  }

  function freeformStatus(version: number): string {
    return `Freeform practice · Question version ${version} paused. Use :send to chat or :return to reopen it.`;
  }

  function display(view: OpenLesson): void {
    const { snapshot, question, draft, scope, focus } = view;
    reviewedSequence = snapshot.latestSequence;
    seenMessages = new Set(snapshot.messages.map((message) => message.id));
    seenTurns = new Map(snapshot.turns.map((turn) => [turn.id, turn.status]));
    write(`\n${terminalText(snapshot.lesson.title)}\n\nTranscript`);
    if (!snapshot.messages.length) write("  No messages yet.");
    for (const message of snapshot.messages) write(renderMessage(message));
    const last = snapshot.turns.at(-1);
    if (last && last.status !== "completed") write(turnLine(last, true));
    if (focus?.pausedVersion !== undefined) {
      write("\n" + freeformStatus(focus.pausedVersion));
    } else if (typeof scope === "object" && !question) {
      const preparing = snapshot.turns.some((turn) => turn.learnerMessageId === scope.messageId && turn.status === "streaming");
      write(preparing
        ? "\nThe tutor is preparing your practice question. Use :show to refresh."
        : "\nNo fresh practice question is available. Use :show to refresh.");
    } else {
      write("\n" + questionDescription(question));
    }
    for (const row of view.questions) {
      if (row !== question && row.attempts.length) {
        write("\n" + proseBlock(`Question (version ${row.question.version})`, row.question.prompt));
        write(answerHistory(row));
      }
      for (const attempt of row.attempts) {
        if (!attempt.offline?.feedback) continue;
        const version = `Version ${attempt.questionVersion} · Attempt ${attempt.number}`;
        if (attempt.questionVersion === row.question.version) write(proseBlock(version, row.question.prompt));
        else write(version);
        write(textBlock("Your downloaded answer", (attempt.answer ?? "").replaceAll("\t", "    ")));
        write(proseBlock("Tutor feedback", attempt.offline.feedback));
      }
    }
    write(textBlock("\nMessage draft", draft.draft || "Empty."));
    write("\n" + diagramDescription(snapshot.objects, question) + "\n");
  }

  async function open(lessonId: string, scope?: QuestionScope, nextConnection = connection): Promise<void> {
    const practice = typeof scope === "object";
    if (pending && !practice) throw new Error("Resolve the pending command with :retry before opening another lesson.");
    if (!practice && current?.draft.unsaved) {
      const { draft, draftAt } = current.draft;
      current.draft = await api.saveReading(current.snapshot.lesson.id, { clientId: CLIENT_ID, draft, draftAt });
    }
    const { api: lessonApi, headers, eventsUrl } = nextConnection;
    const reading = await lessonApi.saveReading(lessonId, { clientId: CLIENT_ID, opened: true });
    const draft = practice && current?.snapshot.lesson.id === lessonId ? current.draft : reading;
    const next = await review(lessonId, draft, scope, lessonApi);
    stopFeed?.();
    connection = nextConnection;
    api = lessonApi;
    feed = undefined;
    feedError = null;
    current = next;
    display(next);
    stopFeed = openLessonFeed({
      lessonId,
      loadSnapshot: lessonApi.snapshot,
      openSocket: () => {
        const socket = new WebSocket(eventsUrl, { headers, handshakeTimeout: 10000 });
        socket.on("error", () => { /* the shared feed reconnects on close */ });
        return socket;
      },
      signedOutMessage: "Signed out. Reopen the terminal classroom.",
      onChange: (nextFeed) => {
        feed = nextFeed;
        if (!busy && flushUpdates()) prompt();
      },
    });
  }

  async function dispatch(lessonId: string, command: LessonCommand): Promise<void> {
    pending = { lessonId, command };
    let result: unknown;
    try {
      ({ result } = await api.command(lessonId, command));
    } catch (err) {
      if (err instanceof HttpError && err.status === 0) {
        throw new Error(`${err.message} Use :retry to resend the same command.`);
      }
      pending = undefined;
      throw err;
    }
    if (command.kind === "card.practice") {
      try {
        await open(lessonId, result as PracticeCardResult);
      } catch (err) {
        throw new Error(`${(err as Error).message} Use :retry to open the same practice request.`);
      }
      pending = undefined;
      return;
    }
    pending = undefined;
    if (command.kind === "card.save") {
      const { created } = result as SaveCardResult;
      write(created ? "Question saved. Use :bank to find it." : "Question already saved. Use :bank to find it.");
      return;
    }
    const view = current!;
    if (command.kind === "message.send") {
      if (!command.freeformQuestion) {
        if (typeof view.scope === "object") view.scope = undefined;
        view.focus = undefined;
      }
      if (view.draft.draftAt === command.draftAt) view.draft.draft = "";
      write("Message sent.");
    } else if (command.kind === "question.submit") {
      codeLines = undefined;
      const { attempt } = result as SubmitAnswerResult;
      view.focus = undefined;
      const row = view.questions.find(({ question }) => question.id === attempt.questionId);
      if (row && !row.attempts.some(({ id }) => id === attempt.id)) {
        row.attempts.push(attempt);
        if (row.question.version === attempt.questionVersion) delete row.answerDraft;
      }
      const grade = attempt.result;
      write(proseBlock(grade.status === "ungraded" ? "Answer submitted" : "Answer checked", grade.feedback));
    } else if (command.kind === "question.record") {
      const { evidence } = result as RecordEvidenceResult;
      if (evidence.kind === "clarification") write("Clarification recorded.");
      if (evidence.kind === "thought") write("Thinking recorded.");
      if (evidence.kind === "hint") write(proseBlock(`Hint ${evidence.level}`, evidence.text));
      if (evidence.kind === "reveal") write(proseBlock("Revealed answer", evidence.text));
      if (evidence.kind === "skip") {
        write("Question skipped.");
        const row = view.questions.find(({ question }) => question.id === evidence.questionId);
        if (row && !row.evidence.some(({ id }) => id === evidence.id)) row.evidence.push(evidence);
        const question = activeQuestion(view.questions);
        current = { ...view, question, focus: undefined, scope: view.scope === "due-review" ? view.scope : undefined };
        if (question !== view.question) {
          write(questionDescription(question));
          write(diagramDescription(view.snapshot.objects, question));
        }
      }
    } else if (command.kind === "turn.cancel") {
      if ((result as CancelTurnResult).status !== "interrupted") write("The tutor is no longer replying.");
    } else if (command.kind === "turn.retry") {
      write("Retrying the tutor reply.");
    } else {
      write(command.kind === "object.create" ? "Candidate mark added." : "Candidate mark removed.");
      current = await review(lessonId, view.draft, view.scope, api, view.focus);
      write(questionDescription(current.question));
      write(diagramDescription(current.snapshot.objects, current.question));
    }
  }

  async function saveAnswerDraft(state: QuestionState, draft: AnswerInput): Promise<void> {
    const { lessonId, id, version } = state.question;
    const lastAttempt = state.attempts.filter((attempt) => attempt.questionVersion === version).at(-1)?.number ?? 0;
    await api.saveAnswerDraft(lessonId, id, version, lastAttempt, draft);
    state.answerDraft = draft;
  }

  async function command(line: string): Promise<boolean> {
    const [verb, ...rest] = line.trim().split(/\s+/);
    const arg = rest.join(" ");
    if (codeLines && line === ":cancel") {
      codeLines = undefined;
      return true;
    }
    if (codeLines && line === ":save") {
      if (pending) throw new Error("Use :retry to resolve the pending command first.");
      const state = current?.question;
      if (!state || !isQuestionOpen(state)) throw new Error("No question is open. Use :cancel, then :show to refresh.");
      const answer = codeLines.join("\n");
      try {
        await saveAnswerDraft(state, { answer });
      } catch (err) {
        throw new Error(`${(err as Error).message} Code entry is still open. Use :save to retry or :cancel to leave code entry.`);
      }
      codeLines = undefined;
      write(answer ? "Code draft saved. Use :check to submit it." : "Saved code cleared.");
      return true;
    }
    if (codeLines && line !== ":check" && line !== ":stop" && !(pending && line === ":retry")) {
      codeLines.push(line);
      return true;
    }
    if (await practice?.command(verb, arg, line) || !verb) return true;
    if (verb === ":study-review" && pending) {
      throw new Error("Resolve the pending command with :retry before opening another lesson.");
    }
    if (verb?.startsWith(":study") && await study(verb, line.trim().slice(verb.length).trim())) return true;
    if (verb === ":bank" || verb === ":revisit" || verb === ":bank-practice") {
      await bank(verb, arg);
      return true;
    }
    switch (verb) {
      case ":quit": return false;
      case ":help": write(HELP); return true;
      case ":lessons":
        ({ lessons } = await api.lessons());
        write(lessons.length ? lessons.map((lesson, index) => `${index + 1}. ${terminalText(lesson.title)}`).join("\n") : "No lessons yet. Start one in the graphical classroom.");
        return true;
      case ":open": {
        const lesson = /^[1-9]\d*$/.test(arg) ? lessons[Number(arg) - 1] : undefined;
        if (!lesson) throw new Error("Use :lessons, then :open with a lesson number.");
        await open(lesson.id);
        return true;
      }
      case ":resume": {
        const { lesson } = await api.continuePreview(CLIENT_ID);
        if (lesson) await open(lesson.id);
        else write("No lessons yet. Start one in the graphical classroom.");
        return true;
      }
      case ":source":
      case ":resume-lesson": {
        const { snapshot, cited } = await citedExchange(verb, arg);
        if (verb === ":resume-lesson") await open(snapshot.lesson.id);
        else {
          // Retries share the learner message but commit their reply under a new turn ID.
          const learnerMessageId = snapshot.turns.find(({ id }) => id === cited.turnId)?.learnerMessageId;
          const turnIds = new Set(snapshot.turns.filter((turn) => turn.learnerMessageId === learnerMessageId).map(({ id }) => id));
          turnIds.add(cited.turnId);
          write(textBlock("Cited exchange", snapshot.lesson.title));
          for (const message of snapshot.messages) {
            if (turnIds.has(message.turnId)) write(transcriptLine(message));
          }
          write(`Resume lesson · :resume-lesson ${arg}`);
        }
        return true;
      }
    }
    if (verb === ":retry" && pending) {
      await dispatch(pending.lessonId, pending.command);
      return true;
    }
    if (!current) throw new Error("Open a lesson with :resume or :lessons and :open.");
    const view = current;
    const lessonId = view.snapshot.lesson.id;
    if (verb === ":glossary") {
      const { messages } = await api.snapshot(lessonId);
      const exchanges = glossaryExchanges(messages);
      write("Lesson glossary");
      if (!exchanges.length) write("  No terms saved for this lesson yet.");
      for (const { lessonId, messageId, terms } of exchanges) {
        const number = sourceNumber({ lessonId, messageId });
        for (const { term, definition, example } of terms) {
          write(textBlock("Term", term));
          write(textBlock("Definition", definition));
          write(textBlock("Example", example));
          write(`  Source · :source ${number}`);
        }
      }
      return true;
    }
    if (verb === ":show") {
      current = await review(lessonId, view.draft, view.scope, api, view.focus);
      display(current);
      return true;
    }
    if (verb === ":retry") {
      const turn = (await api.snapshot(lessonId)).turns.at(-1);
      if (turn?.status !== "interrupted") throw new Error("There is no interrupted tutor reply to retry.");
      await dispatch(lessonId, { commandId: newCommandId(), kind: "turn.retry", turnId: turn.id });
      return true;
    }
    if (pending) throw new Error("Use :retry to resolve the pending command first.");
    const question = view.question?.question;
    switch (verb) {
      case ":freeform":
        if (arg) throw new Error("Use :freeform on its own.");
        if (view.focus?.pausedVersion !== undefined) throw new Error("Freeform practice is already active. Use :return to reopen the question.");
        if (!view.question || !isQuestionOpen(view.question)) throw new Error("No question is open. Use :show to refresh.");
        current = { ...view, question: null, focus: { questionId: view.question.question.id, pausedVersion: view.question.question.version } };
        write(freeformStatus(view.question.question.version));
        break;
      case ":return": {
        if (arg) throw new Error("Use :return on its own.");
        const paused = view.focus;
        if (paused?.pausedVersion === undefined) throw new Error("No question is paused. Use :freeform to pause an open question.");
        const resumed = await review(lessonId, view.draft, view.scope, api, { questionId: paused.questionId });
        current = resumed;
        if (!resumed.question) {
          write("The paused question is no longer available.");
        } else if (resumed.question.question.version !== paused.pausedVersion) {
          write(`The question changed while paused. Showing version ${resumed.question.question.version}.`);
        } else {
          write("Returned to the paused question.");
        }
        display(resumed);
        break;
      }
      case ":save": {
        if (arg) throw new Error("Use :save on its own.");
        if (!question) throw new Error("No question is displayed. Use :show to refresh.");
        await dispatch(lessonId, { commandId: newCommandId(), kind: "card.save", questionId: question.id });
        break;
      }
      case ":stop": {
        if (arg) throw new Error("Use :stop on its own.");
        const turn = (await api.snapshot(lessonId)).turns.find(({ status }) => status === "streaming");
        if (!turn) throw new Error("There is no running tutor reply to stop.");
        await dispatch(lessonId, { commandId: newCommandId(), kind: "turn.cancel", turnId: turn.id });
        break;
      }
      case ":ask":
      case ":think": {
        const text = line.trim().slice(verb.length).trimStart();
        const clarification = verb === ":ask";
        if (!text) throw new Error(clarification
          ? "Use :ask followed by your clarification question."
          : "Use :think followed by your reasoning.");
        if (!view.question || !isQuestionOpen(view.question)) throw new Error("No question is open. Use :show to refresh.");
        const { id, version } = view.question.question;
        await dispatch(lessonId, {
          commandId: newCommandId(), kind: "question.record", questionId: id, questionVersion: version,
          evidence: { kind: clarification ? "clarification" : "thought", text },
        });
        break;
      }
      case ":skip":
        if (arg) throw new Error("Use :skip on its own.");
        if (!view.question || !isQuestionOpen(view.question)) throw new Error("No question is open. Use :show to refresh.");
        await dispatch(lessonId, {
          commandId: newCommandId(), kind: "question.record", questionId: view.question.question.id,
          questionVersion: view.question.question.version, evidence: { kind: "skip" },
        });
        break;
      case ":hint":
      case ":reveal": {
        if (arg) throw new Error(`Use ${verb} on its own.`);
        if (!question) throw new Error("No question is open. Use :show to refresh.");
        await dispatch(lessonId, {
          commandId: newCommandId(), kind: "question.record", questionId: question.id, questionVersion: question.version,
          evidence: { kind: verb === ":hint" ? "hint" : "reveal" },
        });
        break;
      }
      case ":code":
        if (question?.kind !== "code") throw new Error("Open a code question with :show first.");
        codeLines = [];
        write("Enter your code. On its own line, use :save to keep a draft, :check to submit, or :cancel to discard these edits.");
        break;
      case ":send": {
        if (!view.draft.draft.trim()) throw new Error("Type a message before sending.");
        const focus = view.focus;
        await dispatch(lessonId, {
          commandId: newCommandId(), kind: "message.send", text: view.draft.draft.trim(), clientId: CLIENT_ID, draftAt: view.draft.draftAt,
          ...(focus?.pausedVersion !== undefined && { freeformQuestion: { questionId: focus.questionId, questionVersion: focus.pausedVersion } }),
        });
        break;
      }
      case ":choose": {
        const state = view.question;
        if (!state || !isQuestionOpen(state)) throw new Error("No question is open. Use :show to refresh.");
        const options = questionOptions(state.question.criteria);
        if (!options) throw new Error("This question does not have numbered choices.");
        const choices = choiceIndices(rest, options.length, verb);
        await saveAnswerDraft(state, { choices });
        write(choices.length ? `Choices saved: ${choices.map((index) => index + 1).join(", ")}. Use :check to submit them.` : "Saved choices cleared.");
        break;
      }
      case ":check": {
        const state = view.question;
        if (!state) throw new Error("No question is open. Use :show to refresh.");
        const { question, answerDraft: draft } = state;
        const options = questionOptions(question.criteria);
        const savedChoices = draft && "choices" in draft ? draft.choices : [];
        if (options && !arg && savedChoices.length && !isQuestionOpen(state)) {
          throw new Error("No question is open. Use :show to refresh.");
        }
        const choices = options && (arg ? choiceIndices(rest, options.length, verb) : savedChoices);
        if (choices && !choices.length) {
          throw new Error("Use :choose to save choices or :check followed by the choice numbers.");
        }
        const savedCode = question.kind === "code" && !arg && draft && "answer" in draft ? draft.answer : undefined;
        if (!codeLines && savedCode && !isQuestionOpen(state)) {
          throw new Error("No question is open. Use :show to refresh.");
        }
        const answer = codeLines ? codeLines.join("\n") : savedCode ?? line.replace(/^\s*:check\s?/, "");
        if (!options && question.kind !== "diagram_selection" && !answer.trim()) {
          throw new Error(question.kind === "code" ? "Use :code to enter your code first." : "Use :check followed by your answer.");
        }
        if (question.kind === "diagram_selection" && arg) throw new Error("Use :mark to position candidates, then :check.");
        const objects = view.snapshot.objects;
        await dispatch(lessonId, {
          commandId: newCommandId(), kind: "question.submit", questionId: question.id, questionVersion: question.version,
          ...(choices ? { choices } : question.kind !== "diagram_selection" ? { answer } : {
            markIds: objects.filter((object) => object.kind === "mark").map((object) => object.id),
            expectedRevisions: Object.fromEntries(objects.map((object) => [object.id, object.revision])),
          }),
        });
        break;
      }
      case ":mark": {
        if (question?.kind !== "diagram_selection") throw new Error("Open a diagram question with :show first.");
        const [x, y] = rest.map(Number);
        if (rest.length !== 2 || x === undefined || y === undefined || ![x, y].every((n) => Number.isInteger(n) && Math.abs(n) <= WORLD_LIMIT - MARK_SIZE / 2)) {
          throw new Error("Use :mark followed by whole-number coordinates, for example :mark 360 260.");
        }
        await dispatch(lessonId, { commandId: newCommandId(), kind: "object.create", object: { kind: "mark", ...markBox({ x, y }) } });
        break;
      }
      case ":unmark": {
        if (view.focus?.pausedVersion !== undefined) throw new Error("Use :return to reopen the question before removing a mark.");
        const mark = view.snapshot.objects.find((object) => object.kind === "mark" && object.id === arg);
        if (!mark) throw new Error("Use :unmark followed by a candidate mark ID from the diagram.");
        await dispatch(lessonId, { commandId: newCommandId(), kind: "object.delete", objectId: mark.id, expectedRevision: mark.revision });
        break;
      }
      default: {
        if (verb?.startsWith(":") && verb !== ":draft") throw new Error("Unknown command. Use :help.");
        const draft = verb === ":draft" ? line.trimStart().slice(":draft".length).trimStart() : line;
        if (draft.length > MAX_MESSAGE) throw new Error(`Message drafts can be up to ${MAX_MESSAGE} characters.`);
        const draftAt = Math.max(Date.now(), view.draft.draftAt + 1);
        view.draft = { draft, draftAt, unsaved: true };
        try {
          view.draft = await api.saveReading(lessonId, { clientId: CLIENT_ID, draft, draftAt });
          write(view.draft.draft ? "Draft saved. Use :send to submit it." : "Draft cleared.");
        } catch (err) {
          throw new Error(`${(err as Error).message} Your draft is still here. Use :show to read it.`);
        }
      }
    }
    return true;
  }

  try {
    write("Terminal classroom. Use :help for commands.");
    if (!start) write("Mac unreachable. Use :practice to open downloads saved on this device.");
    else if (start.lesson) await open(start.lesson.id);
    else write("No lessons yet. Start one in the graphical classroom.");
    await practice?.sync(true).catch(() => {});
    busy = false;
    flushUpdates();
    prompt();
    for await (const line of { [Symbol.asyncIterator]: () => lines }) {
      busy = true;
      try {
        if (!await command(line)) break;
      } catch (err) {
        write(textBlock("learnt", (err as Error).message));
      } finally {
        busy = false;
      }
      flushUpdates();
      prompt();
    }
  } finally {
    stopFeed?.();
    input.close();
  }
}
