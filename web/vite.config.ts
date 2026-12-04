import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const HOST = process.env.LEARNT_HOST_URL ?? "http://127.0.0.1:8765";

// In dev, the Vite server proxies the API, event socket and bootstrap link to the
// host (started with --dev so it accepts this origin). In prod the host serves web/dist itself.
export default defineConfig({
  plugins: [react()],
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
