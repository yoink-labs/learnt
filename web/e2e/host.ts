// Child process for the production host, with an offline tutor controlled by the runner.
import { AdapterError, type TutorPrompt, type TurnSink } from "@learnt/bridge";
import { DemoAdapter, DEMO_MODEL } from "../../bridge/src/adapters/demo/index.ts";
import { createHost } from "../../host/src/app.ts";
import { makeSettings } from "../../host/src/config.ts";
import type { StudyProposal } from "@learnt/protocol";

export type HostEvent =
  | { kind: "listening"; origin: string; signIn: string }
  | { kind: "research-ready"; attempt: number; turnId: string };

export type ResearchResolution = {
  turnId: string;
  outcome: "fail" | "succeed" | "dated";
};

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
const VISUAL_PROMPT = "What does the arrow point to in this diagram?";
class JourneyTutor extends DemoAdapter {
  private nextAttempt = 1;
  private research = new Map<string, { params: TutorPrompt; sink: TurnSink }>();

  override async send(params: TutorPrompt, sink: TurnSink): Promise<void> {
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
send({ kind: "listening", origin, signIn: `${origin}/auth/bootstrap?token=${host.auth.issueBootstrap()}` });
process.on("message", (message: ResearchResolution) => {
  tutor.finishResearch(message);
});

async function stop() {
  await host.close();
  process.exit(0);
}
process.once("SIGTERM", () => void stop());
process.once("disconnect", () => void stop());
