/** learnt launcher: start the host on loopback, mint a bootstrap link and open the browser. */
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { API_PREFIX, createHostApi } from "@learnt/protocol";
import { hasTerminalPractice } from "./terminalPractice.ts";
import { backupLibrary } from "./backup.ts";
import { createHost } from "./app.ts";
import { macLaunchCommand } from "./launchFile.ts";
import { defaultDataDir, makeSettings, PackagedTutorConfigError } from "./config.ts";
import { configureRelay } from "./relaySetup.ts";
import { runTerminal } from "./terminal.ts";
import { connectTerminal, listenForTerminal } from "./terminalLaunch.ts";
import { runPackagedHost } from "./packaged.ts";

const DEV_WEB_PORT = 5173;
const ADAPTERS = ["demo", "daex"];

const USAGE = `Usage: learnt [options]

Run the learnt host on 127.0.0.1 (and, with --lan, for paired phones on the LAN).

  --port <n>          Loopback port (default ${process.env.LEARNT_PORT ?? 8765}, LEARNT_PORT)
  --data-dir <dir>    Library folder (default ${defaultDataDir()}, LEARNT_DATA_DIR)
  --adapter <name>    Tutor adapter: demo or daex (default demo, LEARNT_ADAPTER)
  --backup <new-dir>  Save a library snapshot and referenced assets, then exit
  --no-open           Print the sign-in link instead of opening a browser
  --terminal-access   Let this OS account open a terminal classroom on the running host
  --terminal          Join a host started with --terminal-access, using its port and library folder
  --dev               Also accept the Vite dev server origin (127.0.0.1:${DEV_WEB_PORT}) and point the sign-in link at it
  --web-dist <dir>    Built web UI folder (default web/dist)
  LEARNT_CATALOG_URL  Optional trusted HTTPS catalog JSON URL (HTTP allowed on 127.0.0.1)
  --mac-app <app>     Also open the native Mac client (a built .app) signed in with a single-use launch
                      token in its environment; with --no-open, write the token to a private launch
                      file and print the command that opens the app with that file's path
  --lan               Also listen on this Mac's LAN addresses, for paired phones only (bearer, no
                      browser); off by default (LEARNT_LAN=1). Plain HTTP: use a trusted network or Tailscale
  --relay-origin <url> Connect to the registered HTTPS relay while learnt is running
  --relay-setup <file> Register this Mac using a setup code in a private (0600) file
  --print-pairing     Issue a phone pairing code at startup and print it with its learnt:// link
                      (LEARNT_PRINT_PAIRING=1; for development and simulator tests)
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

/**
 * Start the native Mac client with its single-use launch token in the environment. The app reads it
 * at startup, removes it from its environment and trades it for an in-memory session.
 */
function macExecutable(app: string): string | null {
  const dir = join(app, "Contents", "MacOS");
  let exe: string | undefined;
  try {
    exe = readdirSync(dir).find((f) => !f.startsWith("."));
  } catch {
    exe = undefined;
  }
  if (!exe) {
    console.warn(`  No Mac app at ${app}. Build it with \`make mac\`.`);
    return null;
  }
  return join(dir, exe);
}

function openMacApp(exe: string, hostUrl: string, launchToken: string): void {
  const child = spawn(exe, [], {
    stdio: "ignore",
    detached: true,
    env: { ...process.env, LEARNT_HOST_URL: hostUrl, LEARNT_LAUNCH_TOKEN: launchToken },
  });
  child.on("error", (err) => console.warn(`  Could not open the Mac app: ${err.message}`));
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
        backup: { type: "string" },
        "no-open": { type: "boolean", default: false },
        "terminal-access": { type: "boolean", default: false },
        terminal: { type: "boolean", default: false },
        dev: { type: "boolean", default: false },
        "web-dist": { type: "string" },
        "mac-app": { type: "string" },
        lan: { type: "boolean", default: false },
        "relay-origin": { type: "string" },
        "relay-setup": { type: "string" },
        "print-pairing": { type: "boolean", default: false },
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
    lan: values.lan || process.env.LEARNT_LAN === "1",
    extraHosts: values.dev ? [`127.0.0.1:${DEV_WEB_PORT}`, `localhost:${DEV_WEB_PORT}`] : [],
    ...(values["web-dist"] ? { webDist: resolve(values["web-dist"]) } : {}),
  });

  if (values.terminal) {
    if (values.backup !== undefined || values["terminal-access"] || values["mac-app"] || values.dev) {
      fail("--terminal joins a running host and only needs its port and library folder.");
    }
    try {
      const reconnect = () => connectTerminal(settings.dataDir, port);
      const connection = await reconnect().catch((cause) => {
        if (!hasTerminalPractice(settings.dataDir)) throw cause;
        const baseUrl = `http://127.0.0.1:${port}`;
        return { api: createHostApi({ baseUrl }), headers: { authorization: "" }, eventsUrl: `ws://127.0.0.1:${port}${API_PREFIX}/events` };
      });
      await runTerminal(connection, undefined, undefined, {
        dataDir: settings.dataDir, reconnect,
      });
    } catch (err) {
      console.error("learnt: " + (err instanceof Error ? err.message : String(err)));
      process.exitCode = 1;
    }
    return;
  }

  if (values.backup !== undefined) {
    try {
      if (!values.backup) throw new Error("Choose a new backup directory.");
      const destination = resolve(values.backup);
      await backupLibrary(settings, destination);
      console.log("Library backup saved to " + destination);
    } catch (err) {
      console.error("learnt: backup failed: " + (err instanceof Error ? err.message : String(err)));
      process.exitCode = 1;
    }
    return;
  }

  if (values["relay-setup"] && !values["relay-origin"]) fail("--relay-setup requires --relay-origin.");
  if (values["relay-origin"]) {
    try {
      settings.relay = await configureRelay(settings.dataDir, values["relay-origin"], values["relay-setup"]);
    } catch (err) {
      fail("Could not set up the Mac relay. Check the relay origin, private setup file and registration.");
    }
  }

  const host = createHost(settings);
  const token = host.auth.issueBootstrap();
  const link = `http://127.0.0.1:${values.dev ? DEV_WEB_PORT : port}/auth/bootstrap?token=${token}`;

  let closeTerminal: (() => Promise<void>) | undefined;
  try {
    await host.listen();
    if (values["terminal-access"]) {
      try {
        closeTerminal = await listenForTerminal(settings.dataDir, port, host.auth);
      } catch (err) {
        throw new Error("Could not enable terminal sign-in: " + (err instanceof Error ? err.message : String(err)));
      }
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    console.error(code === "EADDRINUSE" ? `learnt: port ${port} is already in use (is learnt already running?)` : err);
    await host.close();
    process.exit(1);
  }

  console.log(`\n  learnt is running (${adapter} tutor). Library: ${settings.dataDir}`);
  console.log(`  Sign-in link (single use, expires in ${Math.trunc(settings.bootstrapTtl)}s):\n\n    ${link}\n`);
  if (settings.lan) {
    console.log("  Listening on the LAN for paired phones only (plain HTTP; use a trusted network or Tailscale):");
    for (const url of host.urls().slice(0, -1)) console.log(`    ${url}`);
    if (host.urls().length === 1) console.log("    (no LAN address found)");
    console.log("");
  }
  if (values["print-pairing"] || process.env.LEARNT_PRINT_PAIRING === "1") {
    const offer = host.issuePairing();
    console.log(`  Phone pairing code (single use, expires ${offer.expiresAt}): ${offer.code}`);
    console.log(`  Host fingerprint: ${offer.fingerprint}`);
    console.log(`  Pairing link: ${offer.link}\n`);
  }
  if (!values["no-open"]) openBrowser(link);
  const macExe = values["mac-app"] ? macExecutable(resolve(values["mac-app"])) : null;
  if (macExe) {
    const hostUrl = `http://127.0.0.1:${port}`;
    const launch = host.auth.issueBootstrap("native");
    if (values["no-open"]) {
      // Without our own spawn there is no private environment to hand over: write the token to a
      // private launch file and print only its path, so the token never reaches the terminal.
      const command = macLaunchCommand(resolve(values["mac-app"]!), { hostUrl, token: launch }, { ttlSeconds: settings.bootstrapTtl });
      console.log(`  Mac app command (single use, expires in ${Math.trunc(settings.bootstrapTtl)}s):\n\n    ${command}\n`);
    } else {
      openMacApp(macExe, hostUrl, launch);
      console.log("  Opened the Mac app.\n");
    }
  }

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void Promise.all([host.close(), closeTerminal?.()]).then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

const args = process.argv.slice(2);
if (args[0] === "--packaged-host") {
  // Stdout is the private AppKit handoff pipe, reserved for one JSON response.
  console.log = console.info = console.error;
  void runPackagedHost(args[1] ?? "").catch((err: unknown) => {
    const message = err instanceof Error ? err.message : "";
    const error = err instanceof PackagedTutorConfigError ||
      message.startsWith("Could not back up the library") || message.startsWith("Another learnt host")
      ? message : "Could not start the local library. Check library access and reopen learnt.";
    process.stdout.end(JSON.stringify({ error }) + "\n");
    process.stdin.pause();
    process.exitCode = 1;
  });
} else {
  void main(args);
}
