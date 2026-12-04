/** S25-lite web: the Devices dialog's content and its countdown. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { DevicesInfo, PairingOffer } from "@learnt/protocol";
import { DevicesPanel } from "../components/Devices.tsx";
import { countdown } from "../devices.ts";

const NOW = Date.parse("2026-12-04T10:00:00Z");
const info: DevicesInfo = {
  devices: [{ id: "dev_1", name: "Harris’s iPhone", createdAt: "2026-12-01T09:00:00Z", lastSeenAt: "2026-12-04T09:58:00Z" }],
  pairing: null,
  fingerprint: "3FA2-91C0-0000-1111-2222",
  lan: { enabled: true, urls: ["http://192.168.1.20:8765", "http://127.0.0.1:8765"] },
};
const offer: PairingOffer = {
  code: "7KQ2-M9XD",
  expiresAt: "2026-12-04T10:04:05Z",
  fingerprint: info.fingerprint,
  hostName: "studio-mac",
  urls: info.lan.urls,
  link: "learnt://pair?host=http%3A%2F%2F192.168.1.20%3A8765&code=7KQ2-M9XD&fp=3FA2-91C0-0000-1111-2222",
};
const noop = () => {};
const render = (props: Partial<Parameters<typeof DevicesPanel>[0]>) =>
  renderToStaticMarkup(
    <DevicesPanel info={info} offer={null} now={NOW} busy={false} error={null} onPair={noop} onCancelPairing={noop} onRevoke={noop} {...props} />,
  );

describe("Devices", () => {
  it("counts down to expiry", () => {
    expect(countdown("2026-12-04T10:04:05Z", NOW)).toBe("4:05");
    expect(countdown("2026-12-04T10:00:00.400Z", NOW)).toBe("0:01");
    expect(countdown("2026-12-04T09:00:00Z", NOW)).toBe("0:00");
  });

  it("lists paired devices with a labelled Revoke button", () => {
    const html = render({});
    expect(html).toContain("Harris’s iPhone");
    expect(html).toContain("Last seen 2 min ago");
    expect(html).toContain('aria-label="Revoke Harris’s iPhone"');
    expect(html).toContain("Pair a phone");
    expect(render({ info: { ...info, devices: [] } })).toContain("No paired devices.");
  });

  it("shows the code, fingerprint, addresses, link and countdown while pairing", () => {
    const html = render({ offer });
    expect(html).toContain(">7KQ2-M9XD<");
    expect(html).toContain("3FA2-91C0-0000-1111-2222");
    expect(html).toContain("http://192.168.1.20:8765");
    expect(html).toContain("learnt://pair?host=http%3A%2F%2F192.168.1.20%3A8765&amp;code=7KQ2-M9XD");
    expect(html).toContain("expires in 4:05");
    expect(html).toContain(">Cancel<");
    expect(render({ offer, now: Date.parse(offer.expiresAt) + 1 })).toContain("This code has expired");
  });
});
