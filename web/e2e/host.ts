// Child process for the production host, with an offline tutor controlled by the runner.
import { mock } from "node:test";
import { AdapterError, type TutorPrompt, type TurnSink } from "@learnt/bridge";
import { DemoAdapter, DEMO_MODEL } from "../../bridge/src/adapters/demo/index.ts";
import { createHost } from "../../host/src/app.ts";
import { makeSettings } from "../../host/src/config.ts";
import type { StudyProposal } from "@learnt/protocol";

export type HostEvent =
  | { kind: "listening"; origin: string; signIn: string; nativeLaunch: string }
  | { kind: "research-ready"; attempt: number; turnId: string }
  | { kind: "clock-set"; time: number };

export type ResearchResolution = {
  turnId: string;
  outcome: "fail" | "succeed" | "dated" | "concept-match";
};
export type SetClock = { kind: "set-clock"; time: number };

const datedResearch: StudyProposal = {
  summary: "Practice safe retries and pagination for a backend interview. The interview format is unconfirmed.",
  sources: [
    { title: "Pagination reference", url: "https://example.com/pagination", kind: "reference", accessedOn: "2025-03-12" },
    { title: "Safe retry guide", url: "https://example.com/retries", kind: "official",
      publishedOn: "2024-02-29", updatedOn: "2025-03-04", accessedOn: "2025-03-12" },
    { title: "Idempotency example", url: "https://example.com/idempotency", kind: "reference" },
  ],
  activities: [
    { id: "paging", title: "Cursor pagination", description: "Walk through page boundaries.",
      skillId: "backend.pagination", minutes: 25, sourceIndexes: [0] },
    { id: "retries", title: "Safe retries and idempotency", description: "Trace a retry after a lost response.",
      skillId: "backend.idempotency", minutes: 30, sourceIndexes: [1, 2] },
  ],
};

const [dataDir, webDist, port] = process.argv.slice(2);
if (!dataDir || !webDist || port === undefined || !process.send) {
  throw new Error("Run the journey host through the Playwright fixture.");
}

const MARKDOWN_PROMPT = "Can you format the steps for checking my work?";
const PHOTO_CONCEPT_PASSAGE = "Subtract five from both sides to keep the equation balanced.";
const FREEFORM_QUESTION = {
  questionId: "fraction-addition",
  prompt: "Write 1/4 and 2/3 as twelfths, then add them.",
  criteria: { kind: "numeric" as const, value: 11 / 12, tolerance: 0.0001 },
  skill: { id: "fractions.addition", label: "Add fractions with a common denominator" },
};
const VISUAL_PROMPT = "What does the arrow point to in this diagram?";
const RETRY_EXERCISE = {
  questionId: "lost-reply",
  prompt: "Why is it safe to retry a payment after losing the reply?",
  criteria: { kind: "open_text" as const, rubric: "Explain how a stable key prevents a duplicate payment." },
  skill: { id: "safe-retry", label: "Safe retries" },
  solution: "Reuse the original key so the service can return the first outcome.",
};
class JourneyTutor extends DemoAdapter {
  private nextAttempt = 1;
  private research = new Map<string, { params: TutorPrompt; sink: TurnSink }>();
  private failFreeform = true;

  override async send(params: TutorPrompt, sink: TurnSink): Promise<void> {
    if (params.text === "How does clock drift affect the calculated distance?"
      || params.text === "What changes if the satellite moves?") {
      const related = params.text.includes("clock drift");
      const candidates = params.conceptCandidates ?? [];
      const cite = (appearance: number) => sink.tool!({ name: "cite_past_concept", actionId: "past-concept", args: { appearance } });
      if (cite(2).ok || candidates.length !== Number(related)
        || (related && (candidates[0]?.name !== "Clock drift"
          || candidates[0].quote !== "Clock drift makes physical timestamps disagree across machines."))
        || cite(1).ok !== related) {
        throw new Error("Unexpected saved concept citation candidates.");
      }
      sink.completed(related
        ? "Clock drift shifts the measured travel time. Multiplying that timing error by the signal speed gives the distance error."
        : "Use the satellite position at the time it sent the signal.", DEMO_MODEL);
      return;
    }
    const comparison = params.conceptComparison;
    if (comparison?.source === PHOTO_CONCEPT_PASSAGE) {
      const targetQuote = "Divide by two.";
      sink.completed(JSON.stringify(comparison.target.split("\n").includes(targetQuote) ? {
        sourceConcept: "Equation balance", targetConcept: "Isolating a variable", relation: "explains",
        explanation: "Both steps apply the same operation to both sides of the equation.",
        sourceQuote: comparison.source, targetQuote,
      } : null), DEMO_MODEL);
      return;
    }
    if (params.text === PHOTO_CONCEPT_PASSAGE) {
      sink.completed("Subtracting the same amount from both sides keeps them equal.", DEMO_MODEL);
      return;
    }
    if (params.turnId.startsWith("practice_selection_") && params.text.includes("Payment retries")) {
      const { candidates } = JSON.parse(params.text.split("\n").at(-1)!);
      const card = candidates.find((entry: { prompt: string }) => entry.prompt === RETRY_EXERCISE.prompt);
      if (!card) throw new Error("The saved open response was missing from the selection.");
      sink.completed(JSON.stringify([{ cardId: card.cardId, version: card.version }]), DEMO_MODEL);
      return;
    }
    if (params.text === "Prepare dictionary practice" || params.text === "Revise dictionary practice") {
      const revised = params.text.startsWith("Revise");
      const opened = sink.question!({
        questionId: "dictionary-choice",
        prompt: revised ? "Which type represents a fixed, ordered sequence?" : "Which Python type stores key-value pairs?",
        criteria: { kind: "single_choice", options: revised ? ["Dictionary", "List", "Tuple"] : ["List", "Dictionary", "Tuple"],
          key: revised ? [2] : [1] },
        solution: revised ? "A tuple is an ordered sequence." : "A dictionary maps each key to a value.",
        skill: { id: "python-collections", label: "Python collections" },
      });
      if (!opened.ok) throw new Error(opened.message);
      sink.completed(revised ? "The dictionary question was revised." : "The dictionary question is ready.", DEMO_MODEL);
      return;
    }
    if (params.text === "Prepare prime practice" || params.text === "Revise prime practice") {
      const revised = params.text.startsWith("Revise");
      const opened = sink.question!({
        questionId: "prime-choice",
        prompt: revised ? "Which of these numbers are composite?" : "Which of these numbers are prime?",
        criteria: { kind: "multiple_choice", options: ["7", "9", "11", "15"], key: revised ? [1, 3] : [0, 2] },
        solution: revised ? "9 and 15 have factors other than 1 and themselves." : "7 and 11 each have exactly two positive divisors.",
        skill: { id: "prime-numbers", label: "Prime numbers" },
      });
      if (!opened.ok) throw new Error(opened.message);
      sink.completed(revised ? "The prime question was revised." : "The prime question is ready.", DEMO_MODEL);
      return;
    }
    if (params.turnId.startsWith("practice_feedback_")) {
      const attempt = JSON.parse(params.text.split("\n").at(-1)!);
      if (attempt.questionId !== RETRY_EXERCISE.questionId || attempt.questionVersion !== 1
        || attempt.prompt !== RETRY_EXERCISE.prompt || attempt.rubric !== RETRY_EXERCISE.criteria.rubric
        || attempt.explanation !== RETRY_EXERCISE.solution
        || attempt.answer !== "Reuse the same key.\nThe first result may already exist." || attempt.revealOrder !== "after"
        || sink.tool || sink.question || sink.canvas) {
        throw new Error("The tutor received the wrong attempt or frozen context.");
      }
      sink.completed("You kept the original key. Explain how the service can return the saved result when it sees that key again.", DEMO_MODEL);
      return;
    }
    if (params.text === "Prepare payment practice" || params.text === "Revise payment practice") {
      const revised = params.text.startsWith("Revise");
      const opened = sink.question!({ ...RETRY_EXERCISE, ...(revised && {
        prompt: "Which HTTP status should a payment return?", solution: "Use the response contract for the endpoint.",
        criteria: { kind: "open_text" as const, rubric: "Explain the response status." },
      }) });
      if (!opened.ok) throw new Error(opened.message);
      if (!revised) {
        const alternate = sink.question!({ ...RETRY_EXERCISE, questionId: "new-key",
          prompt: "Why might a new payment key cause a duplicate charge?" });
        if (!alternate.ok) throw new Error(alternate.message);
      }
      sink.completed(revised ? "The revised payment exercise is ready." : "The payment exercises are ready.", DEMO_MODEL);
      return;
    }
    if (params.text === "Transcribe this handwritten work." && params.freeformQuestion) {
      const mark = sink.canvas!({
        kind: "object.create", object: { kind: "mark", x: 40, y: 40, width: 20, height: 20 },
      });
      if (mark.ok || mark.code !== "forbidden") throw new Error("The tutor could modify a diagram draft during freeform practice.");
    }
    if (params.text === "Revise the fraction exercise" || params.text === "Revise the fraction exercise again") {
      const prompt = params.text.endsWith("again") ? "Use a common denominator and explain why." : "Use twelfths and show the addition.";
      const opened = sink.question!({ ...FREEFORM_QUESTION, prompt });
      if (!opened.ok) throw new Error(opened.message);
      sink.completed("The next version is ready.", DEMO_MODEL);
      return;
    }
    if (params.text === "Give me a fraction addition question with LaTeX equations.") {
      const prompt = String.raw`Start with $\frac{1}{4}$. Use a common denominator to find the sum.

$$\frac{1}{4}  +  \frac{2}{3}$$`;
      const opened = sink.question!({ ...FREEFORM_QUESTION, prompt });
      if (!opened.ok) throw new Error(opened.message);
      sink.completed("Try converting both fractions to twelfths.", DEMO_MODEL);
      return;
    }
    if (params.text === "Can we practice adding fractions?") {
      for (const prompt of ["What is 1/4 plus 2/3?", FREEFORM_QUESTION.prompt]) {
        const opened = sink.question!({ ...FREEFORM_QUESTION, prompt });
        if (!opened.ok) throw new Error(opened.message);
      }
      sink.completed("Try using twelfths to add the two fractions.", DEMO_MODEL);
      return;
    }
    if (params.text === "Three twelfths and eight twelfths count the same-sized pieces. What is a common denominator?") {
      const reference = params.freeformQuestion;
      if (!reference || reference.questionId !== FREEFORM_QUESTION.questionId || reference.questionVersion !== 2 || params.context?.exercise) {
        throw new Error("Expected conversational practice tied to question version 2.");
      }
      const changed = sink.question!({ ...FREEFORM_QUESTION, prompt: "A replacement question" });
      const opened = sink.tool!({ name: "ask_question", actionId: "freeform-open", args: FREEFORM_QUESTION });
      const skipped = sink.tool!({
        name: "record_evidence", actionId: "freeform-skip",
        args: { questionId: reference.questionId, evidence: { kind: "skip" } },
      });
      if ([changed, opened, skipped].some((result) => result.ok || result.code !== "question_paused")) {
        throw new Error("A freeform reply could change the paused question.");
      }
      const guidance = sink.tool!({
        name: "set_teaching_guidance", actionId: "freeform-guidance",
        args: { scope: "exercise", instruction: "Three twelfths and eight twelfths count the same-sized pieces." },
      });
      if (guidance.ok) throw new Error("A freeform reply could change guidance on the paused exercise.");
      if (this.failFreeform) {
        this.failFreeform = false;
        sink.error(new AdapterError("fixture_timeout", "The practice reply timed out. Try again.", true, "retry").toBody());
        return;
      }
      const observation = sink.tool!({
        name: "record_observation", actionId: "freeform-observation",
        args: {
          topic: "fractions", skill: FREEFORM_QUESTION.skill, status: "independent",
          interpretation: "The learner explained why the fractional pieces need the same size.",
          evidence: [{ kind: "message", id: params.learnerMessageId }],
        },
      });
      if (!observation.ok) throw new Error(observation.message);
      const definition = "A common denominator is a shared unit.";
      const example = "Twelfths let us count both fractions in equal-sized pieces.";
      const glossary = sink.tool!({
        name: "save_glossary_term", actionId: "freeform-glossary",
        args: { term: "Common denominator", definition, example },
      });
      if (!glossary.ok) throw new Error(glossary.message);
      sink.completed(`${definition} ${example}`, DEMO_MODEL);
      return;
    }
    if (params.text === "How can two distance rings locate a receiver?") {
      sink.completed("Each ring shows the possible receiver positions at a measured distance from a satellite.", DEMO_MODEL);
      return;
    }
    if (params.text === VISUAL_PROMPT) {
      const { visualRegionPng, visualRegion } = params.context ?? {};
      const pngSignature = Buffer.from(visualRegionPng ?? []).subarray(0, 8).toString("hex");
      const objects = visualRegion?.objects.map(({ objectId }) => objectId) ?? [];
      if (pngSignature !== "89504e470d0a1a0a" || !["north-ring", "east-ring", "candidate-arrow", "candidate-label", "candidate-mark", "learner-stroke"].every((id) => objects.includes(id))) {
        sink.error(new AdapterError("missing_crop", "The diagram and its annotations did not reach the tutor.", false).toBody());
        return;
      }
      sink.completed("The arrow points to the candidate mark where the two distance rings cross.", DEMO_MODEL);
      return;
    }
    if (params.study?.kind === "research") {
      this.research.set(params.turnId, { params, sink });
      send({ kind: "research-ready", attempt: this.nextAttempt++, turnId: params.turnId });
      return;
    }
    if (params.text === "The exercises feel long. Can we spend 9 minutes on clock drift?") {
      const change = params.studyChange;
      const activity = change?.activities.find(({ id }) => id === "clocks");
      if (!change || activity?.minutes !== 10) throw new Error("Expected the recovered clock drift activity.");
      const result = sink.tool!({
        name: "propose_study_change", actionId: "shorten-clock-drift",
        args: { id: activity.id, minutes: 9, revision: change.revision },
      });
      if (!result.ok) throw new Error(result.message);
      sink.completed("Review the shorter duration for clock drift.", DEMO_MODEL);
      return;
    }
    if (params.text === "What is idempotency?") {
      sink.question?.({
        questionId: "retry-charge-count", prompt: "Two requests use the same idempotency key. How many charges should result?",
        criteria: { kind: "numeric", value: 1, tolerance: 0 }, skill: { id: "safe-retry", label: "Safe retries" },
        solution: "One charge. Reusing the key tells the service these requests are the same operation.",
      });
    }
    if (params.text === "How does a pulley system work?") {
      sink.completed("A pulley changes the direction of a pull. A moving pulley can reduce the force needed to lift a load.", DEMO_MODEL);
      return;
    }
    if (params.text === "What happens when the pulley moves with the load?") {
      const pages = params.context?.attachments?.map(({ page }) => page);
      if (pages?.join(",") !== "1,3") throw new Error("Expected pages 1 and 3 of the worksheet.");
      const read = sink.tool!({ name: "read_photo", actionId: "read-moving-pulley", args: { attachment: 2 } });
      if (!read.ok) throw new Error(read.message);
      if (!(await read.image)?.data) throw new Error("Expected the selected PDF page image.");
      const citation = sink.tool!({ name: "cite_pdf_page", actionId: "cite-moving-pulley", args: { attachment: 2 } });
      if (!citation.ok) throw new Error(citation.message);
      sink.completed("Two rope segments support the moving pulley. In this example, each carries half the load.", DEMO_MODEL);
      return;
    }
    if (params.text === "Can you draw a wider diagram?") {
      const edit = sink.tool!({
        name: "create_object", actionId: "wide-diagram",
        args: {
          requestWiderCanvas: true,
          object: { kind: "rect", x: 45, y: 120, width: 920, height: 180, text: "Pull the rope  →  Fixed pulley redirects the pull  →  Moving pulley lifts the load" },
        },
      });
      if (!edit.ok) throw new Error(edit.message);
      const reply = "Here is the wider diagram. Follow the rope from your hand to the load.";
      sink.completed(reply, DEMO_MODEL);
      return;
    }
    if (params.text === "Give me a short Python quiz") {
      const questions = [
        { id: "boolean", prompt: "A Python tuple can be changed in place.", criteria: { kind: "true_false", key: false } },
        { id: "single", prompt: "Which type stores key-value pairs?", criteria: { kind: "single_choice", options: ["List", "Dictionary", "Tuple"], key: [1] } },
        { id: "multiple", prompt: "Which expressions create a list?", criteria: { kind: "multiple_choice", options: ["[]", "()", "list()"], key: [0, 2] } },
        { id: "text", prompt: "When would you use a tuple?", criteria: { kind: "open_text", rubric: "Explains why a fixed sequence is useful." } },
        { id: "code", prompt: "Write a function that returns the square of a number.", criteria: { kind: "code", rubric: "Returns the input multiplied by itself." } },
      ];
      for (const { id, prompt, criteria } of questions) {
        const result = sink.tool!({ name: "ask_question", actionId: id, args: { questionId: id, prompt, criteria } });
        if (!result.ok) throw new Error(result.message);
      }
      sink.completed("Work through the five Python questions in the classroom.", DEMO_MODEL);
      return;
    }
    if (params.text === "Revise the key-value question") {
      const result = sink.tool!({
        name: "ask_question", actionId: "revise-single",
        args: { questionId: "single", prompt: "Which Python type maps each key to a value?",
          criteria: { kind: "single_choice", options: ["List", "Dictionary", "Tuple"], key: [1] } },
      });
      if (!result.ok) throw new Error(result.message);
      sink.completed("I revised the key-value question.", DEMO_MODEL);
      return;
    }
    if (params.text === MARKDOWN_PROMPT) {
      const reply = "**Check the units** before you submit.\n\n- Compare both sides.\n- Try `check()`.";
      sink.delta(0, reply);
      sink.completed(reply, DEMO_MODEL);
      return;
    }
    if (params.text === "Quiz me on the starting position.") {
      const question = sink.question!({
        questionId: `endgame-${params.lessonId}`,
        prompt: "How many moves does White need to deliver mate from the starting position?",
        criteria: { kind: "numeric", value: 1, tolerance: 0 },
      });
      if (!question.ok) throw new Error(question.message);
      sink.completed("Look for a queen move that leaves the black king with no legal reply.", DEMO_MODEL);
      return;
    }
    super.send(params, sink);
  }

  finishResearch({ turnId, outcome }: ResearchResolution): void {
    const research = this.research.get(turnId);
    if (!research) throw new Error("The requested research turn is no longer waiting.");
    this.research.delete(turnId);
    if (outcome === "fail") {
      research.sink.error(new AdapterError("fixture_timeout", "The research timed out. Try again.", true, "retry").toBody());
    } else if (outcome === "dated") {
      const result = research.sink.tool!({ name: "propose_study_plan", actionId: "dated-proposal", args: { ...datedResearch } });
      if (!result.ok) throw new Error(result.message);
      research.sink.completed("Your plan is ready. Each activity links to its research sources.", DEMO_MODEL);
    } else if (outcome === "concept-match") {
      const { study } = research.params;
      const match = study?.kind === "research" && study.libraryConcepts.find(({ name }) => name === "Clock drift");
      if (!match) throw new Error("The saved clock drift concept was missing from research.");
      const proposal: StudyProposal = {
        summary: "Revisit clock drift in the library and practice sharing a request budget. The interview format is unconfirmed.",
        sources: [
          { title: "Clock synchronization reference", url: "https://example.com/clocks", kind: "reference" },
          { title: "Request limits reference", url: "https://example.com/limits", kind: "reference" },
        ],
        activities: [
          { id: "clocks", title: "Diagnose clock drift", description: "Revisit how clock drift makes timestamps disagree across machines.",
            skillId: "backend.clock-drift", conceptId: match.id, minutes: 15, sourceIndexes: [0] },
          { id: "limits", title: "Rate-limit budgeting", description: "Practice sharing a request budget across workers.",
            skillId: "backend.rate-limits", minutes: 25, sourceIndexes: [1] },
        ],
      };
      const call = { name: "propose_study_plan", args: proposal };
      const invalid = research.sink.tool!({
        ...call, actionId: "unknown-concept",
        args: { ...proposal, activities: [proposal.activities[0], { ...proposal.activities[1], conceptId: "999999" }] },
      });
      if (invalid.ok || invalid.code !== "bad_request") throw new Error("An unknown concept ID was accepted.");
      const saved = research.sink.tool!({ ...call, actionId: "matched-proposal" });
      if (!saved.ok) throw new Error(saved.message);
      research.sink.completed("Your plan is ready. Revisit your clock drift lesson, then practice request budgeting.", DEMO_MODEL);
    } else {
      super.send(research.params, research.sink);
    }
  }
}

function send(event: HostEvent) {
  process.send!(event);
}

const tutor = new JourneyTutor(5);
const host = createHost(makeSettings({ dataDir, webDist, port: Number(port), lan: false }), { adapter: tutor });
const boundPort = await host.listen();
const origin = `http://127.0.0.1:${boundPort}`;
send({ kind: "listening", origin, signIn: `${origin}/auth/bootstrap?token=${host.auth.issueBootstrap()}`, nativeLaunch: host.auth.issueBootstrap("native") });
let clockSet = false;
process.on("message", (message: ResearchResolution | SetClock) => {
  if ("kind" in message) {
    if (clockSet) mock.timers.setTime(message.time);
    else mock.timers.enable({ apis: ["Date"], now: message.time });
    clockSet = true;
    send({ kind: "clock-set", time: message.time });
  } else {
    tutor.finishResearch(message);
  }
});

async function stop() {
  await host.close();
  process.exit(0);
}
process.once("SIGTERM", () => void stop());
process.once("disconnect", () => void stop());
