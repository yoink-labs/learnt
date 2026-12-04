import { readFile } from "node:fs/promises";
import { configuration, workerMetadata } from "./config.mjs";
import { migrate } from "./migrate.mjs";

const config = configuration(process.argv[2]);
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!/^[a-f0-9]{32}$/.test(accountId ?? "") || !token) {
  throw new Error("Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN in the environment");
}

async function request(path, method = "GET", body) {
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  if (body && !(body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(body);
  }
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}${path}`, { method, headers, body });
  const result = await response.json();
  if (!response.ok || !result.success) {
    const codes = (result.errors ?? []).map(({ code }) => code);
    throw new Error(`Cloudflare ${method} ${path} failed (HTTP ${response.status}, codes ${codes.join(", ")})`);
  }
  return result.result;
}

const database = `/d1/database/${config.databaseId}`;
if ((await request(database)).name !== config.database) throw new Error("D1 database name does not match the target");
const { subdomain } = await request("/workers/subdomain");
if (config.origin !== `https://${config.worker}.${subdomain}.workers.dev`) throw new Error("Workers subdomain does not match the target");

await migrate(async (sql) => {
  const results = await request(`${database}/query`, "POST", { sql });
  if (results.some((result) => !result.success)) throw new Error("D1 migration statement failed");
  return results;
});

const script = `/workers/scripts/${config.worker}`;
const existing = (await request("/workers/scripts")).find(({ id }) => id === config.worker);
const upload = new FormData();
upload.append("metadata", new Blob([JSON.stringify(workerMetadata(config, existing?.migration_tag))], { type: "application/json" }));
const code = await readFile(new URL("../dist/worker.mjs", import.meta.url));
upload.append("worker.mjs", new Blob([code], { type: "application/javascript+module" }), "worker.mjs");
await request(script, "PUT", upload);
await request(`${script}/subdomain`, "POST", { enabled: true, previews_enabled: false });
const health = await fetch(`${config.origin}/health`, { signal: AbortSignal.timeout(15_000) });
if (!health.ok) throw new Error(`Worker deployed but health check returned HTTP ${health.status}`);
console.log(`Relay deployed at ${config.origin}`);
