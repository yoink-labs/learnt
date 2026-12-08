import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { CONNECTION_ROUTES, type ConnectionRoute, type RouteCheck } from "@learnt/protocol";

export function directKind(address: string): "LAN" | "Tailscale" {
  const [first, second] = address.replace(/^::ffff:/, "").split(".").map(Number);
  return first === 100 && second! >= 64 && second! <= 127 ? "Tailscale" : "LAN";
}

/** Transport preferences belong to this host and stay outside portable library backups. */
export class ConnectionRoutes {
  private readonly disabled: Set<ConnectionRoute>;
  private readonly path: string;

  constructor(dataDir: string) {
    this.path = join(dataDir, "connection-routes.json");
    let saved: unknown;
    try {
      saved = JSON.parse(readFileSync(this.path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    this.disabled = new Set(CONNECTION_ROUTES.filter((route) => Array.isArray(saved) && saved.includes(route)));
  }

  enabled(kind: ConnectionRoute): boolean {
    return !this.disabled.has(kind);
  }

  set(kind: ConnectionRoute, enabled: boolean): void {
    const next = CONNECTION_ROUTES.filter((route) => route === kind ? !enabled : this.disabled.has(route));
    const pending = this.path + ".tmp";
    writeFileSync(pending, JSON.stringify(next), { mode: 0o600 });
    renameSync(pending, this.path);
    if (enabled) this.disabled.delete(kind);
    else this.disabled.add(kind);
  }
}

export async function checkDirect(address: string, port: number): Promise<RouteCheck> {
  const start = performance.now();
  return new Promise((resolve) => {
    const socket = createConnection({ host: address, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok
        ? { ok, detail: "The Mac reached its listener. A paired device must be on a network that can reach this address.", latencyMs: Math.round(performance.now() - start) }
        : { ok, detail: "The Mac could not reach its listener on this address." });
    };
    socket.setTimeout(2500, () => done(false));
    socket.once("error", () => done(false));
    socket.once("connect", () => done(true));
  });
}
