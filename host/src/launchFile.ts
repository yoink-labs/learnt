/**
 * Native launch handoff through a file, for launchers that can't set the app's environment (for
 * example `open -n learnt.app --args --launch-file <path>`).
 *
 * The launcher writes the single-use launch token to a new file (0600, created exclusively) in a
 * per-user directory (0700, owned by this user, not a symlink) at a fixed location the sandboxed
 * app may read, and passes only the file's path. The app checks the same ownership and permission
 * rules, reads the file, deletes it, then exchanges the token. The file is also removed when the
 * token expires, so an unopened handoff doesn't linger.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Fixed so the app's sandbox entitlement can name it: ~/Library/Application Support/learnt/launch. */
export function launchDir(home: string = homedir()): string {
  return join(home, "Library", "Application Support", "learnt", "launch");
}

export interface LaunchHandoff {
  hostUrl: string;
  token: string;
  lessonId?: string;
}

export class UnsafeLaunchDir extends Error {}

/** Create (or tighten) the launch directory and check it is a private directory of this user. */
export function ensureLaunchDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) throw new UnsafeLaunchDir(`${dir} is not a directory`);
  if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
    throw new UnsafeLaunchDir(`${dir} is not owned by this user`);
  }
  if ((st.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
}

/** Write a handoff file and return its path. Removed after `ttlSeconds` if the app never took it. */
export function writeLaunchFile(handoff: LaunchHandoff, opts: { dir?: string; ttlSeconds?: number } = {}): string {
  const dir = opts.dir ?? launchDir();
  ensureLaunchDir(dir);
  const path = join(dir, `native-${randomBytes(12).toString("hex")}.json`);
  // wx: never follow or reuse an existing path; 0600: only this user can read the token.
  writeFileSync(path, JSON.stringify(handoff), { flag: "wx", mode: 0o600 });
  if (opts.ttlSeconds !== undefined) {
    const timer = setTimeout(() => rmSync(path, { force: true }), Math.max(0, opts.ttlSeconds) * 1000);
    timer.unref?.();
  }
  return path;
}

/**
 * For a launcher that can't spawn the app itself: write the handoff to a launch file and return the
 * command that opens the app with that file's path. The token is never part of the command.
 */
export function macLaunchCommand(app: string, handoff: LaunchHandoff, opts: { dir?: string; ttlSeconds?: number } = {}): string {
  const file = writeLaunchFile(handoff, opts);
  return `open -n "${app}" --args --launch-file "${file}"`;
}
