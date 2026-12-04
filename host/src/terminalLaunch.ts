import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join, relative } from "node:path";
import { API_PREFIX, createHostApi } from "@learnt/protocol";
import type { AuthManager, NativeSession } from "./auth.ts";
import { ensureLaunchDir, UnsafeLaunchDir } from "./launchFile.ts";

function ensureFallbackSocketDir(): string {
  const uid = process.getuid?.();
  if (uid === undefined) throw new UnsafeLaunchDir("Cannot determine OS user for terminal socket directory.");
  const tmp = "/tmp";
  const tmpStat = statSync(tmp);
  if (!tmpStat.isDirectory() || ((tmpStat.mode & 0o1000) === 0 && (tmpStat.uid !== uid || (tmpStat.mode & 0o022) !== 0))) {
    throw new UnsafeLaunchDir(`${tmp} is not a trusted socket parent directory`);
  }
  const dir = join(tmp, `learnt-${uid}`);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid) {
    throw new UnsafeLaunchDir(`${dir} is not owned by this user`);
  }
  if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
  return dir;
}

function socketPath(dataDir: string, port: number): string {
  const dir = join(dataDir, "terminal");
  ensureLaunchDir(dir);
  const absolute = join(dir, `${port}.sock`);
  // Darwin limits Unix socket addresses to 103 bytes, including when the library is in a worktree.
  const local = relative(process.cwd(), absolute);
  const path = Buffer.byteLength(local) < Buffer.byteLength(absolute) ? local : absolute;
  const maxBytes = process.platform === "darwin" ? 103 : 107;
  if (Buffer.byteLength(path) <= maxBytes) return path;
  const fallbackDir = ensureFallbackSocketDir();
  const key = createHash("sha256").update(`${realpathSync(dir)}:${port}`).digest("hex").slice(0, 16);
  return join(fallbackDir, `${key}.sock`);
}

function unlinkStaleSocket(path: string): void {
  try {
    const st = lstatSync(path);
    if (st.isSocket()) unlinkSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

/** The private directory restricts launch tokens to the OS account that owns the host. */
export async function listenForTerminal(dataDir: string, port: number, auth: AuthManager): Promise<() => Promise<void>> {
  const path = socketPath(dataDir, port);
  unlinkStaleSocket(path);
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.end(auth.issueBootstrap("native"));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      try {
        chmodSync(path, 0o600);
        resolve();
      } catch (err) {
        server.close(() => reject(err));
      }
    });
  });
  return () => new Promise<void>((resolve) => server.close(() => resolve()));
}

async function launchToken(dataDir: string, port: number): Promise<string> {
  const socket = createConnection(socketPath(dataDir, port));
  socket.setTimeout(3000, () => socket.destroy(new Error("Terminal sign-in timed out.")));
  let token = "";
  for await (const chunk of socket.setEncoding("ascii")) {
    token += chunk;
    if (token.length > 43) throw new Error("Invalid terminal sign-in response.");
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("Invalid terminal sign-in response.");
  return token;
}

export async function connectTerminal(dataDir: string, port: number) {
  const baseUrl = `http://127.0.0.1:${port}`;
  let launch: string;
  try {
    launch = await launchToken(dataDir, port);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ECONNREFUSED") {
      throw new Error("Start the host with --terminal-access and use its --data-dir and --port.");
    }
    throw err;
  }
  const request: typeof fetch = (input, init) => fetch(input, {
    ...init, redirect: "error", signal: AbortSignal.timeout(10000),
  });
  const response = await request(`${baseUrl}${API_PREFIX}/auth/native`, {
    method: "POST", headers: { authorization: `Bearer ${launch}` },
  });
  if (!response.ok) throw new Error("Terminal sign-in expired. Reopen the terminal classroom.");
  const { token } = await response.json() as NativeSession;
  const headers = { authorization: `Bearer ${token}` };
  return { api: createHostApi({ baseUrl, headers: () => headers, fetch: request }), headers, eventsUrl: `ws://127.0.0.1:${port}${API_PREFIX}/events` };
}
