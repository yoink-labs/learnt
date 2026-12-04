import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const HOST = process.env.LEARNT_HOST_URL ?? "http://127.0.0.1:8765";

// In dev, the Vite server proxies the API, event socket and bootstrap link to the
// host (started with --dev so it accepts this origin). In prod the host serves web/dist itself.
export default defineConfig({
  plugins: [react(), {
    name: "practice-shell",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const names = Object.keys(bundle).filter((name) => !name.endsWith(".map") && name !== "index.html").sort();
      const version = createHash("sha256").update(names.join("\n")).digest("hex").slice(0, 16);
      const worker = readFileSync(new URL("./practice-worker.js", import.meta.url), "utf8")
        .replace('"__PRACTICE_CACHE__"', JSON.stringify(`learnt-shell-${version}`))
        .replace('"__PRACTICE_FILES__"', JSON.stringify(["/", ...names.map((name) => `/${name}`)]));
      this.emitFile({ type: "asset", fileName: "practice-worker.js", source: worker });
    },
  }],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: HOST, ws: true },
      "/auth": { target: HOST },
    },
  },
  build: { outDir: "dist", sourcemap: true },
});
