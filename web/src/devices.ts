/** Paired phones (S25-lite): the Devices dialog's host calls and display helpers. */
import { API_PREFIX, HttpError, type ApiError, type DevicesInfo, type PairingOffer } from "@learnt/protocol";

async function call<T>(path: string, method = "GET"): Promise<T> {
  let res: Response;
  try {
    // Same origin: the browser sends the session cookie, and its Origin on POST and DELETE.
    res = await fetch(`${API_PREFIX}${path}`, { method, credentials: "same-origin", headers: { "content-type": "application/json" } });
  } catch {
    throw new HttpError(0, "network", "Can't reach the learnt host.");
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiError | null;
    throw new HttpError(res.status, body?.error?.code ?? "http_error", body?.error?.message ?? res.statusText);
  }
  return (await res.json()) as T;
}

export const devicesApi = {
  list: () => call<DevicesInfo>("/devices"),
  createPairing: () => call<PairingOffer>("/devices/pairing", "POST"),
  cancelPairing: () => call<{ pairing: null }>("/devices/pairing", "DELETE"),
  revoke: (id: string) => call<{ id: string; revokedAt: string }>(`/devices/${encodeURIComponent(id)}`, "DELETE"),
};

/** "4:05" until expiry, "0:00" once expired. */
export function countdown(expiresAt: string, now = Date.now()): string {
  const s = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "4 Dec 2026" in the learner's locale. */
export function pairedDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}
