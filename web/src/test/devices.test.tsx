// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_APPEARANCE, HttpError, pairingTime, type PairingOffer } from "@learnt/protocol";
import { api } from "../api.ts";
import { DevicesConnection } from "../settings/DevicesConnection.tsx";
import { Settings } from "../settings/Settings.tsx";
import { DEFAULT_SHORTCUTS } from "../settings/appearance.ts";
import { PairingDialog } from "../components/Devices.tsx";

describe("Pairing dialog", () => {
  it("counts down to expiry with a full second for a partially elapsed second", () => {
    const now = Date.parse("2026-12-04T10:00:00Z");
    expect(pairingTime("2026-12-04T10:04:05Z", now)).toBe("4:05");
    expect(pairingTime("2026-12-04T10:00:00.400Z", now)).toBe("0:01");
    expect(pairingTime("2026-12-04T09:00:00Z", now)).toBe("0:00");
  });

  it("shows the code, fingerprint, addresses and QR before expiry", () => {
    const offer: PairingOffer = {
      code: "7KQ2-M9XD", expiresAt: new Date(Date.now() + 300_000).toISOString(),
      fingerprint: "3FA2-91C0-0000-1111-2222", hostName: "studio-mac",
      urls: ["http://192.168.1.20:8765"], link: "learnt://pair?code=7KQ2-M9XD", qr: ["1"],
    };
    const render = (value: PairingOffer) => renderToStaticMarkup(
      <PairingDialog offer={value} busy={false} onClose={() => {}} onRenew={() => {}} />);
    expect(render(offer)).toContain(">7KQ2-M9XD<");
    expect(render(offer)).toContain("3FA2-91C0-0000-1111-2222");
    expect(render(offer)).toContain("http://192.168.1.20:8765");
    expect(render(offer)).toContain('aria-label="Pairing QR code"');
    const expired = render({ ...offer, expiresAt: new Date(0).toISOString() });
    expect(expired).toContain("This code has expired");
    expect(expired).not.toContain("7KQ2-M9XD");
    expect(expired).not.toContain("Pairing QR code");
  });
});

it("reports database and provider readiness even when device controls are locked", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const diagnostics = vi.spyOn(api, "diagnostics").mockResolvedValueOnce({
    host: { reachable: true }, database: { readable: false }, provider: { ready: false, demo: false },
  }).mockRejectedValueOnce(new HttpError(500, "internal", "Database fault"))
    .mockRejectedValueOnce(new HttpError(404, "not_found", "Not found"));
  const settings = vi.spyOn(api, "settings").mockRejectedValue(new HttpError(500, "internal", "Settings failed"));
  const devices = vi.spyOn(api, "devices");
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Settings section="devices"
      appearance={{ ...DEFAULT_APPEARANCE, shortcuts: DEFAULT_SHORTCUTS }}
      changeAppearance={() => {}} signOut={() => {}} />));
    expect(settings).toHaveBeenCalled();
    expect(container.textContent).toContain("Host settings are read-only.");
    expect(container.textContent).not.toMatch(/Host unreachable|is unreachable/);
    expect(container.textContent).toContain("Host · Reachable");
    expect(container.textContent).toContain("Library database · Unable to read");
    expect(container.textContent).toContain("Tutor provider · Unavailable");
    expect(devices).not.toHaveBeenCalled();
    const refresh = [...container.querySelectorAll("button")].find((button) => button.textContent === "Refresh readiness")!;
    for (const message of ["Host readiness is unavailable.", "This host does not provide diagnostics."]) {
      await act(async () => refresh.click());
      expect(container.textContent).toContain(message);
      expect(container.textContent).not.toMatch(/Host · Reachable|Library database ·|Tutor provider ·|Database fault/);
      expect(devices).not.toHaveBeenCalled();
    }
  } finally {
    await act(async () => root.unmount());
    settings.mockRestore();
    diagnostics.mockRestore();
    devices.mockRestore();
    vi.unstubAllGlobals();
  }
});

it("keeps pairing available after a diagnostics-only failure and locks it when Settings locks", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const diagnostics = vi.spyOn(api, "diagnostics").mockRejectedValue(new HttpError(500, "internal", "Database fault"));
  const devices = vi.spyOn(api, "devices").mockResolvedValue({
    devices: [], pairing: null, fingerprint: "DEMO", lan: { enabled: false, urls: [] },
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(<DevicesConnection locked={false} />));
    const pairing = [...container.querySelectorAll("button")].find((button) => button.textContent === "Pair a device")!;
    expect(pairing.disabled).toBe(false);
    expect(container.textContent).toContain("Host readiness is unavailable.");
    await act(async () => root.render(<DevicesConnection locked />));
    expect(pairing.disabled).toBe(true);
    diagnostics.mockResolvedValue({
      host: { reachable: true }, database: { readable: true }, provider: { ready: true, demo: true },
    });
    await act(async () => root.render(<DevicesConnection locked={false} />));
    expect(pairing.disabled).toBe(false);
    expect(container.textContent).toContain("Library database · Readable");
  } finally {
    await act(async () => root.unmount());
    diagnostics.mockRestore();
    devices.mockRestore();
    vi.unstubAllGlobals();
  }
});
