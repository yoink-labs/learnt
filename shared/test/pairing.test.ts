/** Pairing rules for device clients (S25), ported from the Swift client's tests. */
import { describe, expect, it } from "vitest";
import { newerDraft, normalizeHostUrl, normalizePairingCode, parsePairingLink, sameFingerprint, CLIENT_ID_PATTERN } from "../src/index.ts";

describe("pairing", () => {
  it("reads a pairing link", () => {
    expect(parsePairingLink("learnt://pair?host=http%3A%2F%2F192.168.1.5%3A8765&code=K7QM-2D9X&fp=3FA2-91C0")).toEqual({
      host: "http://192.168.1.5:8765",
      code: "K7QM-2D9X",
      fingerprint: "3FA2-91C0",
    });
    expect(parsePairingLink("learnt://pair?code=K7QM-2D9X")).toEqual({ host: null, code: "K7QM-2D9X", fingerprint: null });
    expect(parsePairingLink("learnt://pair?host=x")).toBeNull();
    expect(parsePairingLink("https://pair?code=x")).toBeNull();
    expect(parsePairingLink("learnt://pair?code=%E0%A4%A")).toBeNull();
  });

  it("normalizes what the learner types", () => {
    expect(normalizeHostUrl("192.168.1.5:8765/")).toBe("http://192.168.1.5:8765");
    expect(normalizeHostUrl(" http://mac.local:8765 ")).toBe("http://mac.local:8765");
    expect(normalizeHostUrl("HTTP://127.0.0.1:8765")).toBe("http://127.0.0.1:8765");
    expect(normalizeHostUrl("ftp://x")).toBeNull();
    expect(normalizeHostUrl("http://x:1/some/path")).toBeNull();
    expect(normalizeHostUrl("")).toBeNull();
    expect(normalizePairingCode(" k7qm-2d9x ")).toBe("K7QM2D9X");
  });

  it("compares fingerprints without separators or case", () => {
    expect(sameFingerprint("3fa2-91c0", "3FA291C0")).toBe(true);
    expect(sameFingerprint("", "")).toBe(false);
    expect(sameFingerprint("3FA2", "3FA3")).toBe(false);
  });

  it("keeps the newer draft and resends a newer local one", () => {
    expect(newerDraft({ text: "typed offline", at: 1000 }, { draft: "older", draftAt: 10 })).toEqual({ text: "typed offline", at: 1000, resend: true });
    expect(newerDraft({ text: "old", at: 5 }, { draft: "from host", draftAt: 5000 })).toEqual({ text: "from host", at: 5000, resend: false });
    expect(newerDraft({ text: "same", at: 9 }, { draft: "same", draftAt: 1 }).resend).toBe(false);
    expect(newerDraft(null, null)).toEqual({ text: "", at: 0, resend: false });
  });

  it("client IDs the host accepts", () => {
    expect(CLIENT_ID_PATTERN.test("ios_0f3a")).toBe(true);
    expect(CLIENT_ID_PATTERN.test("_bad")).toBe(false);
  });
});
