/** learnt launcher: start the host on loopback, mint a bootstrap link and open the browser. */
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createHost } from "./app.ts";
import { defaultDataDir, makeSettings } from "./config.ts";

const DEV_WEB_PORT = 5173;
const ADAPTERS = ["demo", "daex"];

const USAGE = `Usage: learnt [options]

Run the learnt host on 127.0.0.1.

  --port <n>          Loopback port (default ${process.env.LEARNT_PORT ?? 8765}, LEARNT_PORT)
  --data-dir <dir>    Library folder (default ${defaultDataDir()}, LEARNT_DATA_DIR)
  --adapter <name>    Tutor adapter: demo or daex (default demo, LEARNT_ADAPTER)
  --no-open           Print the sign-in link instead of opening a browser
  --dev               Also accept the Vite dev server origin (127.0.0.1:${DEV_WEB_PORT}) and point the sign-in link at it
  --web-dist <dir>    Built web UI folder (default web/dist)
  -h, --help          Show this help`;

function fail(message: string): never {
  console.error(`learnt: ${message}\n\n${USAGE}`);
  process.exit(2);
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  const child = spawn(cmd, args as string[], { stdio: "ignore", detached: true });
  child.on("error", () => console.warn("  Could not open a browser; open the link above yourself."));
  child.unref();
}

async function main(argv: string[]): Promise<void> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        port: { type: "string" },
        "data-dir": { type: "string" },
        adapter: { type: "string" },
        "no-open": { type: "boolean", default: false },
        dev: { type: "boolean", default: false },
        "web-dist": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
    }));
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const port = Number(values.port ?? process.env.LEARNT_PORT ?? 8765);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail(`invalid --port ${values.port}`);
  const adapter = values.adapter ?? process.env.LEARNT_ADAPTER ?? "demo";
  if (!ADAPTERS.includes(adapter)) fail(`invalid --adapter ${adapter} (choose from ${ADAPTERS.join(", ")})`);

  const settings = makeSettings({
    port,
    adapter,
    dataDir: values["data-dir"] ? resolve(values["data-dir"]) : defaultDataDir(),
    extraHosts: values.dev ? [`127.0.0.1:${DEV_WEB_PORT}`, `localhost:${DEV_WEB_PORT}`] : [],
    ...(values["web-dist"] ? { webDist: resolve(values["web-dist"]) } : {}),
  });

  const host = createHost(settings);
  const token = host.auth.issueBootstrap();
  const link = `http://127.0.0.1:${values.dev ? DEV_WEB_PORT : port}/auth/bootstrap?token=${token}`;

  try {
    await host.listen();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    console.error(code === "EADDRINUSE" ? `learnt: port ${port} is already in use (is learnt already running?)` : err);
    await host.close();
    process.exit(1);
  }

  console.log(`\n  learnt is running (${adapter} tutor). Library: ${settings.dataDir}`);
  console.log(`  Sign-in link (single use, expires in ${Math.trunc(settings.bootstrapTtl)}s):\n\n    ${link}\n`);
  if (!values["no-open"]) openBrowser(link);

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void host.close().then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

void main(process.argv.slice(2));
