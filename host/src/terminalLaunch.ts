import { createConnection, createServer } from "node:net";
import { join, relative } from "node:path";
import { API_PREFIX, createHostApi } from "@learnt/protocol";
import type { AuthManager, NativeSession } from "./auth.ts";
import { ensureLaunchDir } from "./launchFile.ts";

function socketPath(dataDir: string, port: number): string {
  const dir = join(dataDir, "terminal");
  ensureLaunchDir(dir);
  const absolute = join(dir, `${port}.sock`);
  // Darwin limits Unix socket addresses to 103 bytes, including when the library is in a worktree.
  const local = relative(process.cwd(), absolute);
  const path = Buffer.byteLength(local) < Buffer.byteLength(absolute) ? local : absolute;
  const maxBytes = process.platform === "darwin" ? 103 : 107;
  if (Buffer.byteLength(path) > maxBytes) {
    throw new Error("The terminal socket path is too long. Run learnt from a directory closer to the library.");
  }
  return path;
}

/** The private directory restricts launch tokens to the OS account that owns the host. */
export async function listenForTerminal(dataDir: string, port: number, auth: AuthManager): Promise<() => Promise<void>> {
  const path = socketPath(dataDir, port);
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.write(auth.issueBootstrap("native"));
    socket.destroySoon();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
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
