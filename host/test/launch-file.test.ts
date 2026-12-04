/** The native launch file: private directory and file, exclusive creation, expiry, and a single-use token. */
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureLaunchDir, launchDir, macLaunchCommand, UnsafeLaunchDir, writeLaunchFile } from "../src/launchFile.ts";
import { rawRequest, startHost, tempDir } from "./harness.ts";

const mode = (p: string) => statSync(p).mode & 0o777;

describe("native launch file", () => {
  it("lives at a fixed per-user location", () => {
    expect(launchDir("/Users/ada")).toBe("/Users/ada/Library/Application Support/learnt/launch");
  });

  it("writes a 0600 file in a 0700 directory, tightening an existing directory", () => {
    const dir = join(tempDir(), "launch");
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    const path = writeLaunchFile({ hostUrl: "http://127.0.0.1:8765", token: "t".repeat(43), lessonId: "lsn_1" }, { dir });
    expect(mode(dir)).toBe(0o700);
    expect(mode(path)).toBe(0o600);
    expect(path.startsWith(`${dir}/native-`)).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ hostUrl: "http://127.0.0.1:8765", token: "t".repeat(43), lessonId: "lsn_1" });
    // Every handoff gets its own new file.
    expect(writeLaunchFile({ hostUrl: "h", token: "x" }, { dir })).not.toBe(path);
  });

  it("refuses a launch directory that is a symlink or a file", () => {
    const root = tempDir();
    const real = join(root, "elsewhere");
    mkdirSync(real);
    const link = join(root, "launch");
    symlinkSync(real, link);
    expect(() => ensureLaunchDir(link)).toThrow(UnsafeLaunchDir);
    expect(() => writeLaunchFile({ hostUrl: "h", token: "t" }, { dir: join(link, "nested") })).toThrow(UnsafeLaunchDir);
    const file = join(root, "file");
    writeFileSync(file, "");
    expect(() => ensureLaunchDir(file)).toThrow();
  });

  it("removes an unopened handoff when the token expires", async () => {
    const dir = join(tempDir(), "launch");
    const path = writeLaunchFile({ hostUrl: "h", token: "x" }, { dir, ttlSeconds: 0.05 });
    expect(existsSync(path)).toBe(true);
    await new Promise((r) => setTimeout(r, 120));
    expect(existsSync(path)).toBe(false);
  });

  it("carries a native token the host accepts exactly once", async () => {
    const host = await startHost(tempDir(), { signedIn: false });
    const dir = join(tempDir(), "launch");
    const path = writeLaunchFile({ hostUrl: host.origin, token: host.host.auth.issueBootstrap("native") }, { dir });
    const { token } = JSON.parse(readFileSync(path, "utf8"));
    const exchange = () =>
      rawRequest(host.port, "POST", "/api/v1/auth/native", { host: `127.0.0.1:${host.port}`, authorization: `Bearer ${token}` });
    expect((await exchange()).status).toBe(200);
    expect((await exchange()).status).toBe(401);
  });

  it("the launcher's command carries only the launch file's path, never the token", () => {
    const dir = join(tempDir(), "launch");
    const token = "secret-token-".padEnd(43, "x");
    const command = macLaunchCommand("/Applications/Ada's Classroom.app", { hostUrl: "http://127.0.0.1:8765", token }, { dir });
    expect(command).not.toContain(token);
    expect(command.startsWith("open -n '/Applications/Ada'\\''s Classroom.app' --args ")).toBe(true);
    const m = /--launch-file '([^']+)'$/.exec(command);
    expect(m, command).not.toBeNull();
    expect(m![1]!.startsWith(`${dir}/native-`)).toBe(true);
    expect(JSON.parse(readFileSync(m![1]!, "utf8")).token).toBe(token);
  });
});
