import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  chooseDefaultTutor, consultantChoices, DEFAULT_APPEARANCE, DEFAULT_PROMPT_ID, DEFAULT_PROMPT_TEXT, moveFallback,
  withConsultants, type SettingsSnapshot, type TutorRouting,
} from "@learnt/protocol";
import { parseRoute } from "../router.ts";
import { applyAppearance, DEFAULT_SHORTCUTS, readAppearance, shortcutFromKey } from "../settings/appearance.ts";
import { findSections } from "../settings/sections.ts";
import { Models } from "../settings/Models.tsx";
import { Prompts } from "../settings/Prompts.tsx";

const haiku = { modelId: "haiku", effort: "low" };
const sonnet = { modelId: "sonnet", effort: "high" };
const opus = { modelId: "opus", effort: "medium" };
const routing: TutorRouting = { tutors: [haiku, sonnet, opus], consultant: null, auto: false, fallbackOnProviderFailure: true };
const prompt = { version: 0, title: "Classroom tutor", text: DEFAULT_PROMPT_TEXT, setBy: "default", savedAt: null } as const;
const missing: SettingsSnapshot = {
  schemaVersion: 1, sequence: 0, host: "Mac host",
  profile: { displayName: "", timezone: "UTC", description: "", availability: [0, 0, 0, 0, 0, 0, 0] },
  profileSetBy: { displayName: "default", timezone: "default", description: "default", availability: "default" },
  tutor: { adapter: "daex", readiness: { ready: false, adapter: "daex", provider: null, detail: "Sign in on the host." }, models: [] },
  routingSetBy: "default", routes: [], prompts: [{ id: DEFAULT_PROMPT_ID, current: prompt, history: [prompt] }],
  defaultPromptId: DEFAULT_PROMPT_ID, defaultPromptSetBy: "default", focuses: [], lessons: [], focusInstructions: {},
  account: { client: "web", webSessions: 1, macSessions: 0 },
};
const noSave = async () => { throw new Error("Read only"); };

describe("Settings navigation and controls", () => {
  it("routes to Settings and matches searches for settings within each section", () => {
    expect(parseRoute("#/settings")).toEqual({ name: "settings", section: "models" });
    expect(parseRoute("#/settings/prompts")).toEqual({ name: "settings", section: "prompts" });
    expect(parseRoute("#/settings/out-of-scope")).toEqual({ name: "settings", section: "models" });
    expect(parseRoute("#/settings/devices")).toEqual({ name: "settings", section: "devices" });
    expect(parseRoute("#/settings/library")).toEqual({ name: "settings", section: "library" });
    expect(findSections("fingerprint")).toContain("devices");
    expect(findSections("unreferenced")).toContain("library");
    expect(findSections("reasoning effort")).toEqual(["models"]);
    expect(findSections("  VENISON  ")).toEqual([]);
    expect(findSections("reduced motion")).toEqual(["appearance"]);
    expect(findSections("timeZONE")).toEqual(["profile"]);
    expect(findSections("prompt history")).toEqual(["prompts"]);
  });

  it("changes the primary tutor, reorders successors, and retains model-specific effort", () => {
    const promoted = chooseDefaultTutor(routing, "opus");
    expect(promoted.tutors).toEqual([opus, haiku, sonnet]);
    expect(moveFallback(promoted, 2, 1).tutors).toEqual([opus, sonnet, haiku]);
    expect(moveFallback(promoted, 1, 0)).toBe(promoted);
    expect(routing.tutors).toEqual([haiku, sonnet, opus]);
    expect(consultantChoices(withConsultants(promoted, [haiku, sonnet]))).toEqual([haiku, sonnet]);
  });

  it("shows one setup action when no provider is available", () => {
    const markup = renderToStaticMarkup(<Models snapshot={missing} save={noSave} offline={false} retry={() => {}} />);
    expect(markup).toContain("No model provider signed in");
    expect(markup).toContain("Sign in on the host.");
    expect(markup.match(/<button/g)).toHaveLength(1);
  });

  it("keeps saved fallback settings and route reasons visible with a missing catalog", () => {
    const snapshot: SettingsSnapshot = { ...missing, routingSetBy: "learner",
      tutor: { ...missing.tutor, routing }, routes: [{
        turnId: "turn", lessonId: "lesson", title: "Fractions", createdAt: "2026-01-01T00:00:00.000Z",
        route: { configVersion: "routing", active: { id: "opus", label: "Opus", provider: "claude" },
          switches: [{ from: { id: "haiku", label: "Haiku", provider: "claude" },
            to: { id: "opus", label: "Opus", provider: "claude" }, reason: "usage_limit" }] },
      }] };
    const markup = renderToStaticMarkup(<fieldset disabled><Models snapshot={snapshot} save={noSave} offline retry={() => {}} /></fieldset>);
    expect(markup).toContain('<fieldset disabled=""');
    expect(markup).toContain("Fallback order");
    expect(markup).toContain("Switched after usage limit");
    expect(markup).toContain("Set by you");
    expect(markup).not.toContain('draggable="true"');
  });

  it("keeps prompt history and exports accessible while host-owned edits are locked", () => {
    const markup = renderToStaticMarkup(<Prompts snapshot={missing} save={noSave} offline saving={false} />);
    expect(markup).toContain('aria-label="Prompt instructions"');
    expect(markup).toContain('readonly=""');
    expect(markup).toContain('aria-label="Default library prompt" disabled=""');
    expect(markup).toContain('aria-label="Prompt version history"><option');
    expect(markup).toContain('>Export selected prompt</button>');
  });
});

describe("device appearance", () => {
  it("loads only valid local preferences and retains default values for older clients", () => {
    const saved = readAppearance({ getItem: () => '{"theme":"dark","textSize":"large","annotation":"plum","reducedMotion":true,"mathKeyboard":false,"split":60,"shortcuts":{"equation":"Mod+Shift+M"}}' });
    expect(saved).toMatchObject({ theme: "dark", textSize: "large", annotation: "plum", reducedMotion: true,
      mathKeyboard: false, split: 60, shortcuts: { ...DEFAULT_SHORTCUTS, equation: "Mod+Shift+M" } });
    expect(readAppearance({ getItem: () => '{"theme":"invalid","split":75,"annotation":"unknown"}' }))
      .toEqual({ ...DEFAULT_APPEARANCE, shortcuts: DEFAULT_SHORTCUTS });
    expect(readAppearance({ getItem: () => null }).theme).toBe("system");
  });

  it("applies the selected theme, text size, motion and annotation ink immediately", () => {
    const values = new Map<string, string>();
    const root = { dataset: {}, style: { setProperty: (key: string, value: string) => values.set(key, value) } };
    const prefs = { ...DEFAULT_APPEARANCE, annotation: "teal" as const, textSize: "large" as const,
      reducedMotion: true, shortcuts: DEFAULT_SHORTCUTS };
    applyAppearance(prefs, root as unknown as HTMLElement, true);
    expect(root.dataset).toEqual({ theme: "dark", reducedMotion: "true" });
    expect(values.get("--text-scale")).toBe("1.2");
    expect(values.get("--tutor-ink")).toBe("#66d2c2");
    applyAppearance({ ...prefs, theme: "light" }, root as unknown as HTMLElement, true);
    expect(root.dataset).toMatchObject({ theme: "light" });
    expect(values.get("--tutor-ink")).toBe("#0f766e");
  });

  it("captures the same shortcut on Command and Control keyboards and rejects plain typing", () => {
    const event = { key: "m", metaKey: false, ctrlKey: false, altKey: false, shiftKey: true };
    expect(shortcutFromKey(event)).toBeNull();
    expect(shortcutFromKey({ ...event, metaKey: true })).toBe("Mod+Shift+M");
    expect(shortcutFromKey({ ...event, ctrlKey: true })).toBe("Mod+Shift+M");
    expect(shortcutFromKey({ ...event, key: "Escape", ctrlKey: true })).toBeNull();
  });
});
