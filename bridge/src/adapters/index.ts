import type { TutorAdapter } from "./types.ts";
import { DemoAdapter } from "./demo/index.ts";

export type { TutorAdapter, TurnSink } from "./types.ts";
export { AdapterError } from "./types.ts";

export const ADAPTERS = ["demo", "daex"] as const;
export type AdapterName = (typeof ADAPTERS)[number];

/**
 * Adapter registry.
 *
 * ===========================================================================
 *  S01 SEAM: the real DAEX SDK adapter lives in ./daex/ and implements
 *  TutorAdapter (./types.ts): catalog, readiness, thread open/send with
 *  streaming deltas, cancel, and recoverable provider errors. Wire it in
 *  the "daex" case below. Until then, `--adapter daex` fails to start and
 *  the host reports the tutor as unavailable.
 * ===========================================================================
 */
export function makeAdapter(name: string, env: NodeJS.ProcessEnv = process.env): TutorAdapter {
  switch (name) {
    case "demo":
      return new DemoAdapter(Number(env.LEARNT_DEMO_DELAY_MS ?? 45));
    case "daex":
      throw new Error("The DAEX SDK adapter is not wired in yet (story S01). Use --adapter demo.");
    default:
      throw new Error(`Unknown adapter "${name}" (expected ${ADAPTERS.join(" or ")})`);
  }
}
