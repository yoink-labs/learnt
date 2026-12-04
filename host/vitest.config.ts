import { defineConfig } from "vitest/config";

// Migrations are imported as text, like esbuild's `--loader:.sql=text` does for the bundle.
export default defineConfig({
  plugins: [
    {
      name: "sql-as-text",
      transform: (code, id) =>
        id.endsWith(".sql") ? { code: `export default ${JSON.stringify(code)};`, map: null } : null,
    },
  ],
  test: { testTimeout: 10_000 },
});
