// Run with the Node binary inside an extracted learnt.app.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const bundle = resolve(dirname(process.execPath), "../Resources/learnt.mjs");
assert.ok(existsSync(join(dirname(bundle), "codeWorker.mjs")), "The app ships its saved-code worker");
const require = createRequire(bundle);
for (const dependency of ["sharp", "@daex-dev/sdk", "stockfish.wasm", "quickjs-emscripten"]) {
  assert.ok(require.resolve(dependency).startsWith(join(dirname(bundle), "node_modules") + sep),
    `${dependency} must resolve inside the installed app`);
}
const sharp = require("sharp");
const root = mkdtempSync(join(resolve(process.argv[2] ?? "."), "mac-package-smoke-"));
const library = join(root, "Library");
const children = new Set();
const version1 = "1".repeat(64);
const version2 = "2".repeat(64);

function launch(release, dataDir = library) {
  const child = spawn(process.execPath, [bundle, "--packaged-host", release], {
    cwd: root,
    env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: root, LEARNT_DATA_DIR: dataDir },
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.add(child);
  const closed = once(child, "close", { signal: AbortSignal.timeout(60000) });
  void closed.then(() => children.delete(child), () => {});
  const reader = createInterface({ input: child.stdout });
  const ready = Promise.race([
    once(reader, "line", { signal: AbortSignal.timeout(45000) }).then(([line]) => JSON.parse(line)),
    closed.then(() => { throw new Error("Packaged host exited before sending its handoff"); }),
  ]);
  async function quit() {
    child.stdin.end();
    const [code, signal] = await closed;
    assert.equal(signal, null);
    assert.equal(code, 0);
  }
  return { child, ready, quit, closed };
}

async function session(reply) {
  assert.match(reply.hostUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
  const exchange = () => fetch(reply.hostUrl + "/api/v1/auth/native", {
    method: "POST", headers: { authorization: "Bearer " + reply.token }, signal: AbortSignal.timeout(5000),
  });
  const signIn = await exchange();
  assert.equal(signIn.status, 200);
  const { token } = await signIn.json();
  assert.equal((await exchange()).status, 401);
  return (path, options = {}) => fetch(reply.hostUrl + path, {
    ...options, headers: { authorization: "Bearer " + token, ...options.headers },
    signal: AbortSignal.timeout(5000),
  });
}

async function post(request, path, body) {
  const response = await request(path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.ok(response.status === 200 || response.status === 201, `${path}: ${response.status}`);
  return response.json();
}

async function checkSavedCode(request, lessonId) {
  const lesson = "/api/v1/lessons/" + lessonId;
  const { result: { draft: initial } } = await post(request, lesson + "/commands", {
    kind: "coaching.start", commandId: randomUUID(), mode: "code", objective: "Add two numbers", allowPause: false,
  });
  await post(request, lesson + "/commands", {
    kind: "coaching.watch", commandId: randomUUID(), watching: false, allowPause: false,
  });
  const { result: { draft } } = await post(request, lesson + "/commands", {
    kind: "coaching.edit", commandId: randomUUID(), expectedRevision: initial.revision,
    text: "function add(a, b) { return a + b; } console.log(add(2, 3));",
  });
  const path = lesson + "/code-runs";
  const { id } = await post(request, path, {
    commandId: randomUUID(), revision: { objectId: draft.id, revision: draft.revision },
    tests: 'test("adds two numbers", () => assert.equal(add(2, 3), 5));',
  });
  const deadline = Date.now() + 10000;
  do {
    const response = await request(path);
    assert.equal(response.status, 200);
    const { runs } = await response.json();
    const run = runs.find((attempt) => attempt.id === id);
    assert.ok(run);
    if (run.status !== "running") {
      assert.equal(run.status, "passed", JSON.stringify(run.updates));
      assert.deepEqual(run.updates, [
        { type: "output", stream: "stdout", text: "5" },
        { type: "test", result: { name: "adds two numbers", passed: true } },
      ]);
      return;
    }
    await delay(50);
  } while (Date.now() < deadline);
  throw new Error("The packaged code worker did not finish the saved test.");
}

try {
  const first = launch(version1);
  const second = launch(version1);
  const [one, two] = await Promise.all([first.ready, second.ready]);
  assert.equal(one.hostUrl, two.hostUrl);
  assert.notEqual(one.token, two.token);
  const request = await session(one);
  const other = await session(two);
  assert.equal((await request("/api/v1/health")).status, 200);
  assert.equal((await other("/api/v1/tutor")).status, 200);

  const { lessonId } = await post(request, "/api/v1/lessons", { title: "Package smoke", commandId: randomUUID() });
  await checkSavedCode(request, lessonId);
  const embedded = await request("/auth/embedded?lesson=" + lessonId, { redirect: "manual" });
  assert.equal(embedded.status, 303);
  const cookie = embedded.headers.get("set-cookie").split(";")[0];
  const web = await request("/", { headers: { cookie } });
  assert.equal(web.status, 200);
  const script = (await web.text()).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(script, "Packaged web index references its built JS");
  assert.equal((await request(script, { headers: { cookie } })).status, 200);

  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#edd9be" } }).png().toBuffer();
  const upload = await request("/api/v1/assets", { method: "POST", headers: { "content-type": "image/png" }, body: png });
  assert.equal(upload.status, 200);
  const { hash } = await upload.json();
  assert.equal(hash, createHash("sha256").update(png).digest("hex"));
  const commands = "/api/v1/lessons/" + lessonId + "/commands";
  await post(request, commands, {
    kind: "object.create", commandId: randomUUID(), objectId: "photo",
    object: { kind: "image", x: 0, y: 0, width: 80, height: 80, assetHash: hash },
  });
  await post(request, commands, {
    kind: "object.delete", commandId: randomUUID(), objectId: "photo", expectedRevision: 1,
  });

  // The owner may be either process. EOF releases the lease even when the owner stays
  // alive to serve its peer, so wait for its stdout rather than its process at this point.
  const released = once(first.child.stdout, "end", { signal: AbortSignal.timeout(10000) });
  first.child.stdin.end();
  await released;
  assert.equal((await other("/api/v1/health")).status, 200);
  await second.quit();
  assert.deepEqual(await first.closed, [0, null]);
  await assert.rejects(fetch(one.hostUrl, { signal: AbortSignal.timeout(1000) }));
  assert.equal(existsSync(join(library, "packaged/host.sock")), false);

  const asset = join(library, "assets", hash);
  const snapshots = join(library, "upgrade-backups");
  rmSync(asset);
  const failed = launch(version2);
  assert.match((await failed.ready).error, /back up the library/);
  assert.deepEqual(await failed.closed, [1, null]);
  assert.deepEqual(readdirSync(snapshots), []);
  assert.equal(readFileSync(join(library, "packaged/host-release"), "utf8"), version1);
  writeFileSync(asset, png);

  const upgrade = launch(version2);
  assert.equal((await upgrade.ready).release, version2);
  await upgrade.quit();
  const [snapshot] = readdirSync(snapshots);
  assert.equal(readdirSync(snapshots).length, 1);
  const restore = launch(version2, join(snapshots, snapshot));
  const restored = await session(await restore.ready);
  const revisions = await restored("/api/v1/lessons/" + lessonId + "/objects/photo/revisions");
  assert.equal(revisions.status, 200);
  assert.ok((await revisions.json()).revisions.some((revision) => revision.state.assetHash === hash));
  const restoredAsset = await restored("/api/v1/assets/" + hash);
  assert.equal(restoredAsset.status, 200);
  assert.deepEqual(Buffer.from(await restoredAsset.arrayBuffer()), png);
  await restore.quit();

  const reopen = launch(version2);
  assert.equal((await reopen.ready).release, version2);
  await reopen.quit();
  assert.deepEqual(readdirSync(snapshots), [snapshot]);
  console.log("Packaged Node, web assets, saved-code worker, one host, historical photo backup and restore, and clean shutdown verified.");
} finally {
  for (const child of children) child.kill("SIGKILL");
  await Promise.allSettled([...children].map((child) => once(child, "close")));
  rmSync(root, { recursive: true, force: true });
}
