import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base } from "@playwright/test";
import { build } from "esbuild";

const webRoot = fileURLToPath(new URL("../", import.meta.url));

interface Endpoints {
  origin: string;
  signIn: string;
}

interface JourneyHost extends Endpoints {
  restart(): Promise<Endpoints>;
  finishResearch(outcome: "fail" | "succeed"): void;
}

export const test = base.extend<{ host: JourneyHost }>({
  host: async ({}, use, testInfo) => {
    await mkdir(testInfo.outputDir, { recursive: true });
    const dataDir = await mkdtemp(join(testInfo.outputDir, "library-"));
    const entry = testInfo.outputPath("journey-host.mjs");
    let child: ChildProcess | undefined;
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
      const launched = spawn(process.execPath, [entry, dataDir, join(webRoot, "dist"), port], {
        env: { TZ: "UTC" },
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
      child = launched;
      return new Promise((resolve, reject) => {
        launched.once("message", (message) => resolve(message as Endpoints));
        launched.once("error", reject);
        launched.once("exit", (code, signal) => reject(new Error(`Journey host exited (${code ?? signal})`)));
      });
    }
    try {
      await build({
        entryPoints: [join(webRoot, "e2e", "host.ts")],
        outfile: entry,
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
        async restart() {
          await stop();
          return start(new URL(endpoints.origin).port);
        },
        finishResearch(outcome) {
        if (!child?.connected) throw new Error("Journey host is offline.");
        child.send(outcome);
        },
      });
    } finally {
      await stop();
      await rm(dataDir, { recursive: true, force: true });
      await rm(entry, { force: true });
    }
  },
});
