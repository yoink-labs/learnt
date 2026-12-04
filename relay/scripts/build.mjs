import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

export async function buildRelay() {
  const browser = await build({
    absWorkingDir: root, entryPoints: ["src/browser.ts"], bundle: true, minify: true,
    format: "esm", target: "es2022", write: false,
  });
  await build({
    absWorkingDir: root, entryPoints: ["src/worker.ts"], outfile: "dist/worker.mjs",
    bundle: true, minify: true, format: "esm", target: "es2022", external: ["cloudflare:workers"],
    plugins: [{
      name: "account-script",
      setup(plugin) {
        plugin.onResolve({ filter: /^\.\/browser-script\.generated$/ }, () => ({ path: "account", namespace: "embedded" }));
        plugin.onLoad({ filter: /^account$/, namespace: "embedded" }, () => ({
          contents: `export const browserScript = ${JSON.stringify(browser.outputFiles[0].text)};`,
        }));
      },
    }],
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await buildRelay();
