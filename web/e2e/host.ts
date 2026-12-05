// Child process for the production host, with an offline tutor controlled by the runner.
import { AdapterError, type TutorPrompt, type TurnSink } from "@learnt/bridge";
import { DemoAdapter, DEMO_MODEL } from "../../bridge/src/adapters/demo/index.ts";
import { createHost } from "../../host/src/app.ts";
import { makeSettings } from "../../host/src/config.ts";

const [dataDir, webDist, port] = process.argv.slice(2);
if (!dataDir || !webDist || port === undefined || !process.send) {
  throw new Error("Run the journey host through the Playwright fixture.");
}

const MARKDOWN_PROMPT = "Can you format the steps for checking my work?";
class JourneyTutor extends DemoAdapter {
  research: { params: TutorPrompt; sink: TurnSink } | undefined;

  override send(params: TutorPrompt, sink: TurnSink): void {
    if (params.study?.kind === "research") {
      this.research = { params, sink };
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

  finishResearch(outcome: "fail" | "succeed"): void {
    const research = this.research;
    if (!research) throw new Error("No research turn is waiting.");
    this.research = undefined;
    if (outcome === "fail") {
      research.sink.error(new AdapterError("fixture_timeout", "The research timed out. Try again.", true, "retry").toBody());
    } else {
      super.send(research.params, research.sink);
    }
  }
}

const tutor = new JourneyTutor(5);
const host = createHost(makeSettings({ dataDir, webDist, port: Number(port), lan: false }), { adapter: tutor });
const boundPort = await host.listen();
const origin = `http://127.0.0.1:${boundPort}`;
process.send({ origin, signIn: `${origin}/auth/bootstrap?token=${host.auth.issueBootstrap()}` });
process.on("message", (outcome) => {
  if (outcome === "fail" || outcome === "succeed") tutor.finishResearch(outcome);
});

async function stop() {
  await host.close();
  process.exit(0);
}
process.once("SIGTERM", () => void stop());
process.once("disconnect", () => void stop());
