// Child process for the production host, with an offline tutor controlled by the runner.
import { AdapterError, type TutorPrompt, type TurnSink } from "@learnt/bridge";
import { DemoAdapter, DEMO_MODEL } from "../../bridge/src/adapters/demo/index.ts";
import { createHost } from "../../host/src/app.ts";
import { makeSettings } from "../../host/src/config.ts";

export type HostEvent =
  | { kind: "listening"; origin: string; signIn: string }
  | { kind: "research-ready"; attempt: number; turnId: string };

export type ResearchResolution = {
  turnId: string;
  outcome: "fail" | "succeed";
};

const [dataDir, webDist, port] = process.argv.slice(2);
if (!dataDir || !webDist || port === undefined || !process.send) {
  throw new Error("Run the journey host through the Playwright fixture.");
}

const MARKDOWN_PROMPT = "Can you format the steps for checking my work?";
class JourneyTutor extends DemoAdapter {
  private nextAttempt = 1;
  private research = new Map<string, { params: TutorPrompt; sink: TurnSink }>();

  override send(params: TutorPrompt, sink: TurnSink): void {
    if (params.study?.kind === "research") {
      this.research.set(params.turnId, { params, sink });
      send({ kind: "research-ready", attempt: this.nextAttempt++, turnId: params.turnId });
      return;
    }
    if (params.text === MARKDOWN_PROMPT) {
      const reply = "**Check the units** before you submit.\n\n- Compare both sides.\n- Try `check()`.";
      sink.delta(0, reply);
      sink.completed(reply, DEMO_MODEL);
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
