import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RouteNotice, ModelRouting } from "../components/ModelRouting.tsx";

const active = { id: "haiku", label: "Claude Haiku", provider: "claude" };
const next = { id: "sonnet", label: "Claude Sonnet", provider: "claude" };
const consultant = { id: "opus", label: "Claude Opus", provider: "claude" };

it("attributes the private consultation while keeping the active tutor", () => {
  const html = renderToStaticMarkup(<RouteNotice route={{ configVersion: "config", active, consultant, switches: [] }} />);
  expect(html).toContain("Consulted for this question");
  expect(html).toContain("Claude Opus advised. Claude Haiku is your tutor.");
});

it("states the usage-limit reason and both tutors and omits a notice for ordinary turns", () => {
  const html = renderToStaticMarkup(<RouteNotice route={{
    configVersion: "config", active: next, switches: [{ from: active, to: next, reason: "usage_limit" }],
  }} />);
  expect(html).toContain("Switched after usage limit");
  expect(html).toContain("Claude Haiku → Claude Sonnet");
  expect(renderToStaticMarkup(<RouteNotice route={{ configVersion: "config", active, switches: [] }} />)).toBe("");
});

it("renders the saved tutor order and model-specific effort controls", () => {
  const html = renderToStaticMarkup(<ModelRouting tutor={{
    adapter: "daex", readiness: { adapter: "daex", ready: true, provider: "claude", detail: null },
    models: [
      { ...active, demo: false, classroom: true, efforts: ["low"] },
      { ...next, demo: false, classroom: true, efforts: ["medium"] },
    ],
    routing: {
      tutors: [{ modelId: "haiku", effort: "low" }, { modelId: "sonnet", effort: "medium" }],
      consultant: null, auto: true, fallbackOnProviderFailure: false,
    },
  }} onSave={async () => {}} onClose={() => {}} />);
  expect(html).toContain("Default tutor");
  expect(html).toContain("Fallback 1");
  expect(html).toContain('value="low" selected=""');
  expect(html).toContain('aria-label="Move Claude Sonnet up"');
});
