/**
 * S01 live probe: drive the bridge's real `daex` adapter on this Mac.
 *
 *   npm run probe:daex -w bridge -- [--model <catalog id>] [--log <file>]
 *
 * Steps 1-5 go through the same `TutorAdapter` + `TurnSink` path the host
 * uses in-process, so the printed sink calls are what the host receives.
 * 1. readiness + provider capabilities   2. model catalog
 * 3. stream one reply                    4. start a second reply, cancel it mid-stream
 * 5. invalid model id -> typed, recoverable protocol error (catalog check)
 * 6. the same id past the catalog check: the provider fails the turn -> typed turn error
 * 7. recover on that thread by switching to a valid model
 *
 * Env: LEARNT_DATA_DIR / LEARNT_DAEX_HOME, LEARNT_DAEX_RUNTIME (pin a runtime binary).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BridgeErrorBody } from "@learnt/protocol";
import { AdapterError } from "../src/adapters/types.ts";
import {
  createDaexClient,
  DaexAdapter,
  PINNED_SDK_VERSION,
  sanitizeText,
  toProtocolError,
  type TurnStream,
  type TurnTerminalEvent,
} from "../src/adapters/daex/index.ts";

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const dataDir = process.env.LEARNT_DATA_DIR || path.join(os.homedir(), "Library", "Application Support", "learnt");
const home = process.env.LEARNT_DAEX_HOME || path.join(dataDir, "daex");
const logFile = arg("log");
const t0 = Date.now();
const out = (line = "") => {
  line = sanitizeText(line);
  process.stdout.write(line + "\n");
  if (logFile) fs.appendFileSync(logFile, line + "\n");
};
const ms = () => `${String(Date.now() - t0).padStart(6)}ms`;
const step = (n: number, title: string) => out(`\n━━ ${n}. ${title} ${"━".repeat(Math.max(0, 60 - title.length))}`);
const quote = (s: string) => JSON.stringify(s.length > 70 ? s.slice(0, 67) + "…" : s);
const tilde = (p: string) => p.replace(os.homedir(), "~");

type Outcome =
  | { kind: "completed"; text: string; model: string }
  | { kind: "cancelled" }
  | { kind: "error"; error: BridgeErrorBody };

/** Send through the adapter with a printing sink; resolve on the terminal sink call. */
function sendTurn(
  adapter: DaexAdapter,
  threadId: string,
  turnId: string,
  text: string,
  label: string,
  onDelta?: (index: number) => void,
): Promise<Outcome> {
  return new Promise((resolve) => {
    adapter.send({ threadId, turnId, text }, {
      delta: (index, chunk) => {
        out(`${ms()}  [${label}] sink.delta(${index}, ${quote(chunk)})`);
        onDelta?.(index);
      },
      completed: (full, model) => {
        out(`${ms()}  [${label}] sink.completed(model=${model}, ${full.length} chars)`);
        out(`         final message: ${quote(full.replace(/\s+/g, " "))}`);
        resolve({ kind: "completed", text: full, model });
      },
      cancelled: () => {
        out(`${ms()}  [${label}] sink.cancelled()`);
        resolve({ kind: "cancelled" });
      },
      error: (error) => {
        out(`${ms()}  [${label}] sink.error(${JSON.stringify(error)})`);
        resolve({ kind: "error", error });
      },
    });
  });
}

async function drain(stream: TurnStream, label: string): Promise<TurnTerminalEvent> {
  let n = 0;
  for await (const ev of stream) if (ev.type === "turn.delta") out(`${ms()}  [${label}] delta #${n++} ${quote(ev.text)}`);
  return stream.outcome;
}

async function main() {
  if (logFile) fs.writeFileSync(logFile, "");
  out(`learnt S01 DAEX probe · ${new Date().toISOString()} · node ${process.version}`);
  out(`pinned @daex-dev/sdk ${PINNED_SDK_VERSION} · SDK home ${tilde(home)}`);

  const model = arg("model") ?? "anthropic/claude-haiku-5-5";
  const adapter = new DaexAdapter({
    connect: () => createDaexClient({ home, binaryPath: process.env.LEARNT_DAEX_RUNTIME || undefined }),
    cwd: path.join(dataDir, "tutor-work"),
    defaultModel: model,
  });
  const session = await adapter.session;
  const run = Date.now().toString(36);
  try {
    step(1, "Readiness and capabilities");
    out(`adapter.readiness() -> ${JSON.stringify(await adapter.readiness())}`);
    const detail = await session.readiness();
    out(`sdk=${detail.sdkVersion} runtime=${detail.runtime.version} (source=${detail.runtime.source}, supported=${detail.runtime.supported}, tested=${detail.runtime.tested})`);
    out(`provider      installed auth  avail models source  efforts                       mcp`);
    for (const p of detail.providers) {
      out(
        `${p.provider.padEnd(13)} ${String(p.installed).padEnd(9)} ${String(p.authenticated).padEnd(5)} ${String(p.available).padEnd(5)} ${String(p.modelCount).padEnd(6)} ${p.source.padEnd(7)} ${(p.capabilities?.reasoningEfforts.join(",") ?? "-").padEnd(29)} ${p.capabilities?.mcp ?? "-"}`,
      );
    }

    step(2, "Model catalog");
    const catalog = await adapter.catalog();
    out(`adapter.catalog() -> ${catalog.length} available models`);
    for (const m of catalog.slice(0, 9)) out(`    ${m.id.padEnd(36)} ${m.provider.padEnd(12)} ${m.label}`);
    if (catalog.length > 9) out(`    … ${catalog.length - 9} more (${[...new Set(catalog.slice(9).map((m) => m.provider))].join(", ")})`);

    step(3, "Stream one reply");
    const a = await adapter.openThread({ lessonId: `probe-stream-${run}`, model: null, history: [] });
    out(`adapter.openThread(model=null) -> ${JSON.stringify(a)}`);
    let deltas = 0;
    const streamed = await sendTurn(adapter, a.threadId, "turn-stream", "In three short sentences, explain why the sky is blue.", "stream", () => { deltas++; });

    assert(deltas > 0 && streamed.kind === "completed" && streamed.text.length > 0, "Expected a streamed tutor reply");

    step(4, "Start a second reply and cancel it mid-stream");
    const b = await adapter.openThread({ lessonId: `probe-cancel-${run}`, model: null, history: [] });
    let cancelAt = 0;
    const cancelled = await sendTurn(adapter, b.threadId, "turn-cancel", "Write a 1200-word essay on the history of the printing press.", "cancel", (i) => {
      if (i === 0 && !cancelAt) {
        cancelAt = Date.now();
        out(`${ms()}  [cancel] >>> adapter.cancel() -> ${adapter.cancel({ threadId: b.threadId, turnId: "turn-cancel" })}`);
      }
    });
    assert(cancelAt && cancelled.kind === "cancelled", "Expected a mid-stream cancellation");
    out(`         cancel -> terminal in ${Date.now() - cancelAt}ms; turn ended ${cancelled.kind}`);

    step(5, "Invalid model id: recoverable protocol error");
    const bad = "anthropic/claude-nope-9";
    try {
      await adapter.openThread({ lessonId: `probe-error-${run}`, model: bad, history: [] });
      assert.fail("Invalid model opened successfully");
    } catch (err) {
      if (!(err instanceof AdapterError)) throw err;
      assert(err.code === "model_unavailable" && err.recoverable);
      out(`${ms()}  [catalog] adapter.openThread threw AdapterError -> response.error ${JSON.stringify(err.toBody())}`);
    }

    step(6, "Same id past the catalog check: provider fails the turn");
    const key = `probe-provider-error-${run}`;
    await session.openThread({ key, model: bad, provider: "claude", skipCatalogCheck: true });
    const failed = await drain(await session.send(key, "Say hello."), "error");
    out(`${ms()}  [error] terminal ${failed.type}`);
    assert(failed.type === "turn.failed" && failed.error.retryable && failed.error.code === "model_unavailable");
    out(`         turn.error body: ${JSON.stringify(toProtocolError(failed.error))}`);

    step(7, "Recover: switch that thread to a valid model and resend");
    out(`switched -> ${(await session.switchModel(key, model)).model}`);
    const recovered = await drain(await session.send(key, "Reply with exactly: recovered"), "recover");
    assert(recovered.type === "turn.completed" && recovered.text.length > 0, "Recovery turn failed");
    out(`${ms()}  [recover] terminal ${recovered.type}${recovered.type === "turn.completed" ? ` ${quote(recovered.text)}` : ""}`);

    out(`\nprobe finished in ${((Date.now() - t0) / 1000).toFixed(1)}s, process still healthy.`);
  } finally {
    await session.dispose();
  }
}

main().catch((err) => {
  out(`PROBE FAILED: ${err instanceof AdapterError ? JSON.stringify(err.toBody()) : (err as Error).stack}`);
  process.exitCode = 1;
});
