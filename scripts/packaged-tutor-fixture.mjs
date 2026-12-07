// Preload for packaged startup tests. The installed SDK and machine logins are never opened.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { join } from "node:path";

const fixtureUrl = import.meta.url;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@daex-dev/sdk") return { url: fixtureUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

export async function createDaexChat(options) {
  assert.equal(options.home, join(process.env.LEARNT_DATA_DIR, "daex"));
  assert.equal(options.allowDownload, false);
  assert.equal(options.useMachineLogin, true);
  const available = process.env.LEARNT_FIXTURE_PROVIDER === "ready";
  assert.ok(available || process.env.LEARNT_FIXTURE_PROVIDER === "signed-out");
  return {
    doctor: async () => ({ sdkVersion: "0.8.2", runtime: { version: "1.2.138-beta.45" } }),
    providers: {
      status: async () => ({
        claude: { provider: "claude", displayName: "Claude (test fixture)", installed: true, authenticated: available, available },
      }),
    },
    models: {
      list: async () => [{
        id: "anthropic/fixture", provider: "claude", displayName: "Fixture Tutor",
        isAvailable: available, connected: available, isDefault: true,
      }],
    },
    dispose: async () => {},
  };
}
