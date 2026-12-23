import type { HostDiagnostics } from "./client.ts";

export type ConnectionRoute = "LAN" | "Tailscale" | "Relay";

export interface RouteStatus {
  kind: ConnectionRoute;
  configured: boolean;
  enabled: boolean;
  detail: string;
  addresses: string[];
  latencyMs?: number;
}

export interface RouteCheck {
  ok: boolean;
  detail: string;
  latencyMs?: number;
}

export const CONNECTION_ROUTES = ["LAN", "Tailscale", "Relay"] as const;

export function pairingTime(expiresAt: string, now: number): string {
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function hostDiagnosticLabels(status: HostDiagnostics) {
  return {
    host: "Reachable",
    database: status.database.readable ? "Readable" : "Unable to read",
    provider: !status.provider.ready ? "Unavailable" : status.provider.demo ? "Ready in demo mode" : "Ready",
  };
}
