import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import chessTool from "./catalog/chess-tool.json" with { type: "json" };
import type { CapabilityManifest, EngineDependency, PackagePermission } from "@learnt/protocol";

export interface CapabilityTool {
  permissions: readonly PackagePermission[];
  run?(position: string): unknown | Promise<unknown>;
  engine?: EngineDependency;
}

export interface ResolvedEngine {
  root: string;
  entry: string;
}

// Node exposes WebAssembly at runtime. The host typecheck has no DOM lib.
const { WebAssembly: wasm } = globalThis as unknown as { WebAssembly: { validate(bytes: Uint8Array): boolean } };

export const hostTools: ReadonlyMap<string, CapabilityTool> = new Map<string, CapabilityTool>([
  ["chess", { permissions: ["read_activity", "run_engine"], engine: { ...chessTool.engine, kind: "npm-wasm" } }],
  ["grid-distance", {
    permissions: ["read_activity"],
    run(position: string) {
      const pair = /^(-?\d+),(-?\d+);(-?\d+),(-?\d+)$/.exec(position);
      if (!pair) throw new Error("Expected two integer coordinate pairs.");
      const [ax, ay, bx, by] = pair.slice(1).map(Number) as [number, number, number, number];
      if (![ax, ay, bx, by].every(Number.isSafeInteger)) throw new Error("Coordinates are out of range.");
      return Math.hypot(bx - ax, by - ay);
    },
  }],
]);

function npmRoots(): string[] {
  const roots: string[] = [];
  let dir = dirname(fileURLToPath(import.meta.url));
  while (true) {
    roots.push(join(dir, "node_modules"));
    const parent = dirname(dir);
    if (parent === dir) return roots;
    dir = parent;
  }
}

/** Resolve a package provisioned with the host. Reading an engine entry never loads JS or runs npm scripts. */
export function resolveEngine(engine: EngineDependency, roots = npmRoots()): ResolvedEngine {
  const label = `${engine.package}@${engine.version}`;
  let root: string | undefined;
  for (const modules of roots) {
    try {
      root = realpathSync(join(modules, engine.package));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Cannot access npm dependency ${label}.`);
    }
  }
  if (!root) throw new Error(`The host is missing npm dependency ${label}.`);

  let metadata: { name?: string; version?: string };
  try {
    metadata = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  } catch {
    throw new Error(`Cannot read package metadata for ${label}.`);
  }
  if (metadata?.name !== engine.package || metadata?.version !== engine.version) {
    throw new Error(`The host needs ${label} but found version ${metadata?.version ?? "unknown"}.`);
  }

  try {
    const entry = realpathSync(join(root, engine.entry));
    const path = relative(root, entry);
    const file = statSync(entry);
    if (!path || path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path) || !file.isFile() || !file.size) {
      throw new Error("Invalid package entry");
    }
    accessSync(entry, constants.R_OK);
    if (engine.kind === "npm-wasm" && !wasm.validate(readFileSync(entry))) {
      throw new Error("Invalid WASM");
    }
    return { root, entry };
  } catch {
    throw new Error(`The entry "${engine.entry}" in ${label} is missing or invalid.`);
  }
}

export interface ResolvedCapability {
  manifest: CapabilityManifest;
  tool: CapabilityTool;
  engine: ResolvedEngine | null;
}

export function resolveRuntime(manifest: CapabilityManifest, tools = hostTools, engineResolver = resolveEngine): ResolvedCapability {
  const tool = tools.get(manifest.tool);
  if (!tool || tool.permissions.length !== manifest.permissions.length ||
    !tool.permissions.every((permission) => manifest.permissions.includes(permission))) {
    throw new Error(`${manifest.title} needs a compatible tool registered by the host.`);
  }
  if (tool.engine && (manifest.engine?.kind !== tool.engine.kind || manifest.engine.package !== tool.engine.package
    || manifest.engine.version !== tool.engine.version || manifest.engine.entry !== tool.engine.entry)) {
    throw new Error(`${manifest.title} needs the engine version registered by the host.`);
  }
  return { manifest, tool, engine: manifest.engine ? engineResolver(manifest.engine) : null };
}
