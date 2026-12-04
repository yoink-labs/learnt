import { readFile, readdir } from "node:fs/promises";

const directory = new URL("../migrations/", import.meta.url);

export async function migrate(query) {
  await query("CREATE TABLE IF NOT EXISTS relay_schema_migrations (name TEXT PRIMARY KEY)");
  const applied = new Set((await query("SELECT name FROM relay_schema_migrations"))[0].results.map((row) => row.name));
  for (const name of (await readdir(directory)).filter((file) => /^\d+_[a-z_]+\.sql$/.test(file)).sort()) {
    if (applied.has(name)) continue;
    const sql = await readFile(new URL(name, directory), "utf8");
    // The D1 query endpoint executes semicolon-separated statements in a single batch.
    await query(`${sql}\nINSERT INTO relay_schema_migrations (name) VALUES ('${name}');`);
  }
}
