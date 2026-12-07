import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
    ...overrides,
  };
}

export function dbPath(settings: Pick<Settings, "dataDir">): string {
  return join(settings.dataDir, "library.sqlite3");
}
