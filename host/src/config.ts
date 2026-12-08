import type { RelayDevice } from "@learnt/protocol";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AdapterName } from "@learnt/bridge";

/** Repository root: two levels above both host/src/*.ts and the bundled host/dist/learnt.mjs. */
export const REPO_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "..");

export function defaultDataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.LEARNT_DATA_DIR) return resolve(env.LEARNT_DATA_DIR.replace(/^~(?=$|\/)/, homedir()));
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "learnt");
  return join(env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "learnt");
}

export interface Settings {
  dataDir: string;
  port: number;
  adapter: string;
  /** Installed DAEX executable for a standalone launch with a minimal PATH. */
  daexRuntime?: string;
  /** Trusted catalog release document set by the host operator. */
  catalogUrl?: string;
  /** Extra Host values (host:port) allowed in addition to the loopback origin, e.g. the Vite dev server. */
  extraHosts: string[];
  /** Built web UI folder, or null to serve no UI. */
  webDist: string | null;
  /** Seconds. */
  bootstrapTtl: number;
  /** Seconds. */
  sessionTtl: number;
  /** Also listen on the LAN (0.0.0.0), for paired devices only. Off by default: loopback only. */
  lan: boolean;
  /** Seconds a phone pairing code stays valid. */
  pairingTtl: number;
  relay: RelayDevice | null;
}

export function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    dataDir: defaultDataDir(),
    port: 8765,
    adapter: "demo",
    ...(process.env.LEARNT_CATALOG_URL && { catalogUrl: process.env.LEARNT_CATALOG_URL }),
    extraHosts: [],
    webDist: join(REPO_ROOT, "web", "dist"),
    bootstrapTtl: 120,
    sessionTtl: 30 * 24 * 3600,
    lan: false,
    pairingTtl: 300,
    relay: null,
    ...overrides,
  };
}

export function dbPath(settings: Pick<Settings, "dataDir">): string {
  return join(settings.dataDir, "library.sqlite3");
}

export class PackagedTutorConfigError extends Error {
  constructor() {
    super('Check tutor.json in the library folder. Set "adapter" to "demo" or "daex", or remove the file to use Demo. Then reopen learnt.');
  }
}

function packagedAdapter(dataDir: string): AdapterName {
  let config: unknown;
  try {
    config = JSON.parse(readFileSync(join(dataDir, "tutor.json"), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return "demo";
    throw new PackagedTutorConfigError();
  }
  if (config && typeof config === "object" && "adapter" in config) {
    if (config.adapter === "demo" || config.adapter === "daex") return config.adapter;
  }
  throw new PackagedTutorConfigError();
}

export function packagedSettings(dataDir: string, webDist: string): Settings {
  const adapter = packagedAdapter(dataDir);
  // Use the installed app's CLI without inheriting a developer shell's PATH.
  const daexRuntime = adapter === "daex" && process.platform === "darwin"
    ? ["DAEX.app", "ADE.app"]
        .map((app) => join("/Applications", app, "Contents/Resources/ade-cli/bin/daex"))
        .find((path) => existsSync(path))
    : undefined;
  return makeSettings({ dataDir, port: 0, webDist, adapter, daexRuntime });
}
