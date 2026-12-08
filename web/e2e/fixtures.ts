import { spawn, type ChildProcess } from "node:child_process";
import { on, once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base } from "@playwright/test";
import { build } from "esbuild";
import type { HostEvent, ResearchResolution, SetClock } from "./host.ts";

const webRoot = fileURLToPath(new URL("../", import.meta.url));

interface Endpoints {
  origin: string;
  signIn: string;
  nativeLaunch: string;
}

interface JourneyHost extends Endpoints {
  dataDir: string;
  stop(): Promise<void>;
  restart(): Promise<Endpoints>;
  startFreshLibrary(): Promise<Endpoints>;
  removeLessonWhileStopped(id: string): void;
  finishResearch(attempt: number, outcome: ResearchResolution["outcome"]): Promise<void>;
  setClock(date: Date): Promise<void>;
}

export const test = base.extend<{ host: JourneyHost; catalogUrl: string }>({
  catalogUrl: "",
  host: async ({ catalogUrl }, use, testInfo) => {
    await mkdir(testInfo.outputDir, { recursive: true });
    const libraries: string[] = [];
    async function freshDirectory() {
      const directory = await mkdtemp(join(testInfo.outputDir, "library-"));
      libraries.push(directory);
      return directory;
    }
    let dataDir = await freshDirectory();
    const entry = testInfo.outputPath("journey-host.mjs");
    const codeWorker = testInfo.outputPath("codeWorker.mjs");
    let child: ChildProcess | undefined;
    const researchTurns = new Map<number, string>();
    async function stop() {
      const running = child;
      if (!running || running.exitCode !== null || running.signalCode !== null) return;
      const exited = once(running, "exit");
      running.kill();
      const fallback = setTimeout(() => running.kill("SIGKILL"), 4000);
      try {
        await exited;
      } finally {
        clearTimeout(fallback);
      }
    }
    async function start(port: string): Promise<Endpoints> {
      researchTurns.clear();
      const launched = spawn(process.execPath, [entry, dataDir, join(webRoot, "dist"), port], {
        env: { TZ: "UTC", LEARNT_CATALOG_URL: catalogUrl },
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
      child = launched;
      return new Promise((resolve, reject) => {
        launched.on("message", (message: HostEvent) => {
          if (message.kind === "listening") resolve(message);
          if (message.kind === "research-ready") researchTurns.set(message.attempt, message.turnId);
        });
        launched.once("error", reject);
        launched.once("exit", (code, signal) => reject(new Error(`Journey host exited (${code ?? signal})`)));
      });
    }
    try {
      await build({
        entryPoints: {
          "journey-host": join(webRoot, "e2e", "host.ts"),
          codeWorker: join(webRoot, "..", "host", "src", "codeWorker.ts"),
        },
        outdir: testInfo.outputDir,
        outExtension: { ".js": ".mjs" },
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node26",
        loader: { ".sql": "text" },
        banner: { js: 'import { createRequire as journeyRequire } from "node:module"; const require = journeyRequire(import.meta.url);' },
        external: ["@daex-dev/sdk", "sharp", "quickjs-emscripten"],
      });
      const endpoints = await start("0");
      await use({
        ...endpoints,
        get dataDir() { return dataDir; },
        stop,
        removeLessonWhileStopped(id) {
          if (child && child.exitCode === null && child.signalCode === null) throw new Error("Stop the fixture host before editing its database.");
          const db = new DatabaseSync(join(dataDir, "library.sqlite3"));
          try {
            db.prepare("DELETE FROM lessons WHERE id = ?").run(id);
          } finally {
            db.close();
          }
        },
        async restart() {
          await stop();
          return start(new URL(endpoints.origin).port);
        },
        async startFreshLibrary() {
          await stop();
          dataDir = await freshDirectory();
          return start(new URL(endpoints.origin).port);
        },
        async setClock(date) {
          const running = child;
          if (!running?.connected) throw new Error("Journey host is offline.");
          const time = date.getTime();
          const messages = on(running, "message", { signal: AbortSignal.timeout(5000), close: ["exit"] });
          try {
            await new Promise<void>((resolve, reject) => {
              running.send({ kind: "set-clock", time } satisfies SetClock, (error) => error ? reject(error) : resolve());
            });
            for await (const [message] of messages as AsyncIterable<[HostEvent]>) {
              if (message.kind === "clock-set" && message.time === time) return;
            }
            throw new Error("Journey host exited before setting the clock.");
          } finally {
            await messages.return?.();
          }
        },
        async finishResearch(attempt, outcome) {
          const running = child;
          if (!running?.connected) throw new Error("Journey host is offline.");
          if (!researchTurns.has(attempt)) {
            const messages = on(running, "message", { signal: AbortSignal.timeout(5000), close: ["exit"] });
            try {
              for await (const _ of messages) {
                if (researchTurns.has(attempt)) break;
              }
            } catch (error) {
              throw new Error(`Research attempt ${attempt} did not reach the tutor.`, { cause: error });
            }
          }
          const turnId = researchTurns.get(attempt);
          if (!turnId) throw new Error(`The host exited before research attempt ${attempt} reached the tutor.`);
          researchTurns.delete(attempt);
          await new Promise<void>((resolve, reject) => {
            running.send({ turnId, outcome } satisfies ResearchResolution, (error) => error ? reject(error) : resolve());
          });
        },
      });
    } finally {
      await stop();
      await Promise.all(libraries.map((directory) => rm(directory, { recursive: true, force: true })));
      await rm(entry, { force: true });
      await rm(codeWorker, { force: true });
    }
  },
});
