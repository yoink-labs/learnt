import { constants } from "node:fs";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { RELAY_DEVICE, REMOTE_KEY, relayJson, relayOrigin, type RelayDevice } from "@learnt/protocol";
import { relayKey } from "./remoteCrypto.ts";

async function readPrivateFile(path: string): Promise<string> {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await fd.stat();
    if (!info.isFile() || info.size > 4096 || (info.mode & 0o077) || info.uid !== process.getuid?.()) {
      throw new Error("Relay files must be owned by this user and private (0600).");
    }
    return await fd.readFile("utf8");
  } finally {
    await fd.close();
  }
}

export async function configureRelay(dataDir: string, url: string, setupFile?: string): Promise<RelayDevice> {
  const origin = relayOrigin(url);
  const filename = join(dataDir, "relay-device.json");
  if (!setupFile) {
    const profile = JSON.parse(await readPrivateFile(filename)) as Partial<RelayDevice>;
    if (profile.origin !== origin || !RELAY_DEVICE.test(profile.id ?? "") || !REMOTE_KEY.test(profile.privateKey ?? "")) {
      throw new Error("The saved Mac relay registration does not match this origin.");
    }
    return profile as RelayDevice;
  }
  const code = (await readPrivateFile(setupFile)).trim();
  if (!REMOTE_KEY.test(code)) throw new Error("Enter the Mac setup code from the relay account page.");
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const { publicKey, privateKey } = relayKey();
  const { id } = await relayJson<{ id: string }>(origin, "/api/native/enroll", {
    role: "host", name: hostname().slice(0, 60), code, publicKey,
  });
  if (!RELAY_DEVICE.test(id)) throw new Error("Invalid Mac relay registration");
  const profile = { origin, id, privateKey };
  const temporary = `${filename}.${crypto.randomUUID()}`;
  try {
    await writeFile(temporary, JSON.stringify(profile), { flag: "wx", mode: 0o600 });
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
  return profile;
}
