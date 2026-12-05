import { defineConfig } from "@playwright/test";

const proof = process.env.LEARNT_E2E_PROOF === "1";
const viewport = { width: 1440, height: 960 };

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.journey.ts",
  outputDir: "../../test-results",
  timeout: 45_000,
  use: {
    browserName: "chromium",
    viewport,
    timezoneId: "UTC",
    locale: "en-US",
    actionTimeout: 8_000,
    navigationTimeout: 12_000,
    screenshot: "only-on-failure",
    launchOptions: proof ? { slowMo: 160 } : {},
    video: proof ? { mode: "on", size: viewport } : "off",
  },
});
