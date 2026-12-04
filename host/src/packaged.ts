/** Standalone Mac host and private discovery. Stdin tracks the lifetime of this app instance. */
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createHostWithPreparation, type Host } from "./app.ts";
import { backupLibrary } from "./backup.ts";
import { dbPath, defaultDataDir, makeSettings } from "./config.ts";
import { LibraryInUse } from "./db.ts";
import { ensureLaunchDir } from "./launchFile.ts";

const resources = dirname(fileURLToPath(import.meta.url));
const errorCode = (err: unknown) => (err as NodeJS.ErrnoException).code;

async function prepareUpgrade(dataDir: string, receipt: string, release: string): Promise<void> {
  try {
    if (readFileSync(receipt, "utf8") === release) return;
  } catch (err) {
    if (errorCode(err) !== "ENOENT") throw err;
  }
  const folder = join(dataDir, "upgrade-backups");
  const name = `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}`;
  const staging = join(folder, `.partial-${name}`);
  try {
    if (!statSync(dbPath({ dataDir }), { throwIfNoEntry: false })) return;
    ensureLaunchDir(folder);
    await backupLibrary({ dataDir }, staging);
    renameSync(staging, join(folder, name));
  } catch {
    rmSync(staging, { force: true, recursive: true });
    throw new Error("Could not back up the library before updating. Check available storage and library access, then reopen learnt.");
  }
}

function recordRelease(path: string, release: string): void {
  const staging = `${path}.${randomUUID()}`;
  try {
    writeFileSync(staging, release, { flag: "wx", mode: 0o600 });
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
}

/** Join only the host for this library, via the owner-only socket. Each connection leases the host. */
async function joinRunningHost(path: string): Promise<Socket | undefined> {
  try {
    return await new Promise<Socket>((resolve, reject) => {
      const peer = createConnection({ path, allowHalfOpen: true });
      peer.once("error", reject);
      peer.once("connect", () => {
        peer.off("error", reject);
        resolve(peer);
      });
    });
  } catch (err) {
    if (errorCode(err) !== "ENOENT" && errorCode(err) !== "ECONNREFUSED") throw err;
  }
}

function followHost(peer: Socket): void {
  peer.on("error", () => peer.destroy());
  peer.on("close", () => {
    process.stdin.pause();
    process.stdout.end();
  });
  process.stdin.once("end", () => peer.end());
  if (process.stdin.readableEnded) peer.end();
  peer.pipe(process.stdout);
}

async function bind(path: string, accept: (socket: Socket) => void): Promise<Server> {
  // Only the process holding the library writer lock can replace a stale socket.
  try {
    if (!lstatSync(path).isSocket()) throw new Error("The host discovery path is occupied.");
    unlinkSync(path);
  } catch (err) {
    if (errorCode(err) !== "ENOENT") throw err;
  }
  const discovery = createServer({ allowHalfOpen: true }, accept);
  await new Promise<void>((resolve, reject) => {
    discovery.once("error", reject);
    discovery.listen(path, () => {
      discovery.off("error", reject);
      resolve();
    });
  });
  return discovery;
}

async function ownHost(host: Host, path: string, receipt: string, release: string): Promise<void> {
  const peers = new Set<Socket>();
  let owner = !process.stdin.readableEnded;
  let stopping: Promise<void> | undefined;
  let discovery: Server | undefined;
  const stop = () => stopping ??= (async () => {
    discovery?.close();
    await host.close();
  })();
  const stopIfUnused = async () => {
    if (!owner && peers.size === 0) await stop();
  };
  try {
    const port = await host.listen();
    const handoff = () => JSON.stringify({
      hostUrl: `http://127.0.0.1:${port}`,
      token: host.auth.issueBootstrap("native"),
      release,
    }) + "\n";
    discovery = await bind(path, (peer) => {
      peers.add(peer);
      peer.on("error", () => peer.destroy());
      peer.on("end", () => {
        peers.delete(peer);
        void stopIfUnused().finally(() => peer.end()).catch(reportShutdownError);
      });
      peer.on("close", () => {
        peers.delete(peer);
        void stopIfUnused().catch(reportShutdownError);
      });
      peer.write(handoff());
    });
    recordRelease(receipt, release);
    const releaseOwner = () => {
      owner = false;
      void stopIfUnused().finally(() => process.stdout.end()).catch(reportShutdownError);
    };
    process.stdin.once("end", releaseOwner);
    for (const signal of ["SIGTERM", "SIGINT"] as const) {
      process.once(signal, () => {
        for (const peer of peers) peer.destroy();
        releaseOwner();
      });
    }
    if (process.stdin.readableEnded) releaseOwner();
    else process.stdout.write(handoff());
  } catch (err) {
    for (const peer of peers) peer.destroy();
    await stop();
    throw err;
  }
}

function reportShutdownError(): void {
  console.error("learnt: could not close the packaged host cleanly");
  process.exitCode = 1;
}

export async function runPackagedHost(release: string): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(release)) throw new Error("The packaged host version is invalid.");
  process.umask(0o077);
  process.stdin.resume();
  const dataDir = defaultDataDir();
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const privateDir = join(dataDir, "packaged");
  ensureLaunchDir(privateDir);
  // A relative Unix socket path also fits macOS's 103-byte limit for deeply nested libraries.
  process.chdir(dataDir);
  const path = "./packaged/host.sock";
  const receipt = join(privateDir, "host-release");
  const settings = makeSettings({ dataDir, port: 0, webDist: join(resources, "web") });
  // Another app may be backing up, migrating or closing. Recheck both the socket and the lock.
  for (let attempt = 0; !process.stdin.readableEnded; attempt++) {
    const peer = await joinRunningHost(path);
    if (peer) return followHost(peer);
    let host: Host;
    try {
      host = await createHostWithPreparation(settings, () => prepareUpgrade(dataDir, receipt, release));
    } catch (err) {
      if (!(err instanceof LibraryInUse)) throw err;
      if (attempt >= 120) throw new Error("Another learnt host is using this library. Close it and reopen learnt.");
      await delay(250);
      continue;
    }
    return ownHost(host, path, receipt, release);
  }
}
