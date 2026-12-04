import type { TutorAdapter } from "./types.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { DemoAdapter } from "./demo/index.ts";
import { DaexAdapter, createDaexClient, sanitizeText } from "./daex/index.ts";

export type { TutorAdapter, TurnSink } from "./types.ts";
export { AdapterError } from "./types.ts";

export const ADAPTERS = ["demo", "daex"] as const;
export type AdapterName = (typeof ADAPTERS)[number];

/**
 * Adapter registry.
 *  - demo: deterministic, offline.
 *  - daex: the learner's own provider sign-ins through the DAEX SDK (S01).
 *    Env: LEARNT_DATA_DIR (set by the host), LEARNT_DAEX_HOME (SDK state,
 *    default <data dir>/daex), LEARNT_DAEX_MODEL (default model),
 *    LEARNT_DAEX_RUNTIME (pin a runtime binary).
 */
export function makeAdapter(name: string, env: NodeJS.ProcessEnv = process.env): TutorAdapter {
  switch (name) {
    case "demo":
      return new DemoAdapter(Number(env.LEARNT_DEMO_DELAY_MS ?? 45));
    case "daex": {
      const dataDir = env.LEARNT_DATA_DIR || join(homedir(), "Library", "Application Support", "learnt");
      // stdout carries the protocol; every SDK and runtime log line goes to stderr.
      const log = (line: string) => process.stderr.write(`[daex] ${sanitizeText(line)}\n`);
      return new DaexAdapter({
        connect: () =>
          createDaexClient({
            home: env.LEARNT_DAEX_HOME || join(dataDir, "daex"),
            binaryPath: env.LEARNT_DAEX_RUNTIME || undefined,
            logger: log,
          }),
        cwd: join(dataDir, "tutor-work"),
        defaultModel: env.LEARNT_DAEX_MODEL || null,
        log,
      });
    }
    default:
      throw new Error(`Unknown adapter "${name}" (expected ${ADAPTERS.join(" or ")})`);
  }
}
