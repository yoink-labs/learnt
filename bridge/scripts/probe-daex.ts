/**
 * S01 live probe: connect a real tutor through the DAEX SDK on this Mac.
 *
 *   npm run probe:daex -- [--model <catalog id>] [--log <file>]
 *
 * 1. readiness + capabilities   2. model catalog
 * 3. stream one reply           4. start a second reply and cancel it mid-stream
 * 5. invalid model -> typed, retryable error (catalog check, then runtime path)
 * 6. recover on the same thread by switching to a valid model
 *
 * Env: LEARNT_DAEX_HOME (SDK home), LEARNT_DAEX_RUNTIME (pin a runtime binary).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BridgeError,
  createDaexClient,
  DaexTutorAdapter,
  PINNED_SDK_VERSION,
  type TurnStream,
  type TurnTerminalEvent,
} from "../src/adapters/daex/index.js";

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const appDir = path.join(os.homedir(), "Library", "Application Support", "learnt");
const home = process.env.LEARNT_DAEX_HOME ?? path.join(appDir, "daex");
const cwd = path.join(appDir, "tutor-work");
fs.mkdirSync(cwd, { recursive: true });

const logFile = arg("log");
const t0 = Date.now();
const out = (line = "") => {
  process.stdout.write(line + "\n");
  if (logFile) fs.appendFileSync(logFile, line + "\n");
};
const ms = () => `${String(Date.now() - t0).padStart(6)}ms`;
const step = (n: number, title: string) => out(`\n━━ ${n}. ${title} ${"━".repeat(Math.max(0, 60 - title.length))}`);
const quote = (s: string) => JSON.stringify(s.length > 70 ? s.slice(0, 67) + "…" : s);

async function drain(stream: TurnStream, label: string, onDelta?: (n: number) => void): Promise<TurnTerminalEvent> {
  let n = 0;
  for await (const ev of stream) {
    if (ev.type === "turn.started") out(`${ms()}  [${label}] started turn ${ev.turnId}`);
    else if (ev.type === "turn.delta") {
      n += 1;
      out(`${ms()}  [${label}] delta #${n} ${quote(ev.text)}`);
      onDelta?.(n);
    }
  }
  return stream.outcome;
}

function terminal(label: string, ev: TurnTerminalEvent) {
  if (ev.type === "turn.completed") {
    out(`${ms()}  [${label}] COMPLETED model=${ev.model} usage=${JSON.stringify(ev.usage)}`);
    out(`         final message: ${quote(ev.text.replace(/\s+/g, " "))}`);
  } else if (ev.type === "turn.cancelled") {
    out(`${ms()}  [${label}] CANCELLED turn=${ev.turnId} partial=${ev.partialText.length} chars`);
  } else {
    out(`${ms()}  [${label}] FAILED turn=${ev.turnId}`);
    out(`         error: ${JSON.stringify(ev.error)}`);
  }
}

async function main() {
  if (logFile) fs.writeFileSync(logFile, "");
  out(`learnt S01 DAEX probe · ${new Date().toISOString()} · node ${process.version}`);
  out(`pinned @daex-dev/sdk ${PINNED_SDK_VERSION} · home ${home.replace(os.homedir(), "~")}`);

  const client = await createDaexClient({ home, binaryPath: process.env.LEARNT_DAEX_RUNTIME });
  const adapter = new DaexTutorAdapter(client, { cwd });
  const run = Date.now().toString(36);
  try {
    step(1, "Readiness and capabilities");
    const ready = await adapter.readiness();
    out(`ready=${ready.ready} sdk=${ready.sdkVersion} runtime=${ready.runtime.version} (source=${ready.runtime.source}, supported=${ready.runtime.supported}, tested=${ready.runtime.tested})`);
    out(`provider      installed auth  avail models source  efforts                       mcp`);
    for (const p of ready.providers) {
      out(
        `${p.provider.padEnd(13)} ${String(p.installed).padEnd(9)} ${String(p.authenticated).padEnd(5)} ${String(p.available).padEnd(5)} ${String(p.modelCount).padEnd(6)} ${p.source.padEnd(7)} ${(p.capabilities?.reasoningEfforts.join(",") ?? "-").padEnd(29)} ${p.capabilities?.mcp ?? "-"}`,
      );
    }

    step(2, "Model catalog");
    const catalog = await adapter.catalog();
    const available = catalog.filter((m) => m.available);
    out(`${catalog.length} models, ${available.length} available now`);
    for (const m of available) out(`  ${m.isDefault ? "*" : " "} ${m.id.padEnd(36)} ${m.provider.padEnd(12)} ${m.displayName}`);
    const model =
      arg("model") ??
      available.find((m) => m.id === "anthropic/claude-haiku-5-5")?.id ??
      available.find((m) => m.isDefault)?.id ??
      available[0]?.id;
    if (!model) throw new Error("No available model on this Mac. Sign in to a provider first.");
    out(`probe model: ${model}`);

    step(3, "Stream one reply");
    const a = await adapter.openThread({ key: `probe-stream-${run}`, model, instructions: "You are a concise tutor." });
    out(`opened ${a.key} -> thread ${a.threadId} (${a.displayName ?? a.model})`);
    terminal("stream", await drain(await adapter.send(a.key, "In three short sentences, explain why the sky is blue."), "stream"));

    step(4, "Start a second reply and cancel it mid-stream");
    const b = await adapter.openThread({ key: `probe-cancel-${run}`, model });
    out(`opened ${b.key} -> thread ${b.threadId}`);
    const essay = await adapter.send(b.key, "Write a 1200-word essay on the history of the printing press.");
    let cancelAt: number | null = null;
    const cancelled = await drain(essay, "cancel", (n) => {
      if (n === 4 && cancelAt === null) {
        cancelAt = Date.now();
        out(`${ms()}  [cancel] >>> cancel() after ${n} deltas`);
        void adapter.cancel(b.key);
      }
    });
    terminal("cancel", cancelled);
    if (cancelAt) out(`         cancel -> terminal in ${Date.now() - cancelAt}ms; turn marked ${cancelled.type}`);

    step(5, "Recoverable provider error: invalid model id");
    const bad = "anthropic/claude-nope-9";
    try {
      await adapter.openThread({ key: `probe-error-${run}`, model: bad });
      out("UNEXPECTED: open succeeded");
    } catch (err) {
      if (!(err instanceof BridgeError)) throw err;
      out(`${ms()}  [catalog] BridgeError ${JSON.stringify(err.toJSON())}`);
    }
    out(`         same id past the catalog check, so the runtime/provider rejects it:`);
    const x = await adapter.openThread({ key: `probe-error-${run}`, model: bad, provider: "claude", skipCatalogCheck: true });
    const failed = await drain(await adapter.send(x.key, "Say hello."), "error");
    terminal("error", failed);

    step(6, "Recover: switch the failed thread to a valid model and resend");
    const switched = await adapter.switchModel(x.key, model);
    out(`switched ${x.key} -> ${switched.model}`);
    terminal("recover", await drain(await adapter.send(x.key, "Reply with exactly: recovered"), "recover"));

    out(`\nprobe finished in ${((Date.now() - t0) / 1000).toFixed(1)}s, process still healthy.`);
  } finally {
    await adapter.dispose();
  }
}

main().catch((err) => {
  out(`PROBE FAILED: ${err instanceof BridgeError ? JSON.stringify(err.toJSON()) : (err as Error).stack}`);
  process.exitCode = 1;
});
