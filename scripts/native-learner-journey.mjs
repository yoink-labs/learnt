// Drive the prebuilt app on this DAEX lane's private iPhone simulator.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

const root = fileURLToPath(new URL("..", import.meta.url));
const run = promisify(execFile);
const { values } = parseArgs({
  options: { app: { type: "string" }, proof: { type: "boolean" } },
});
const daex = process.env.DAEX_CLI_PATH;
assert.ok(daex && values.app, "From a DAEX lane, run node scripts/native-learner-journey.mjs --app <learnt.app> [--proof]");
const app = resolve(values.app);
const hostBundle = resolve(root, "host/dist/learnt.mjs");
assert.ok(existsSync(resolve(app, "main.jsbundle")), "Build a Release iPhone simulator app first");
assert.ok(existsSync(hostBundle), "Run npm run build -w host first");

const bundleId = "dev.learnt.ios";
const title = "Fractions practice";
const comparison = "Pendulum notes";
const question = "Why do we need a common denominator for fractions?";
const reply = [
  "To add fractions, both parts have to count the same size of piece — so first find a denominator both share, then rewrite each fraction over it and add the numerators.",
  "I've put $\\frac{1}{4} + \\frac{2}{3}$ on the canvas. The question card has two steps: the common denominator, then the sum.",
  "Ask for a hint whenever you want one — I'll note that you used it.",
  "(Demo tutor — deterministic reply, no model was called.)",
].join("\n\n");
const firstQuestion = "Question 1: Finding a common denominator";
const result = "Correct · Attempt 1";
const progress = "Finding a common denominator · Solved on your own";

async function cli(args, timeout = 60_000) {
  const { stdout } = await run(daex, args, { cwd: root, timeout, maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}

const apple = (...args) => cli(["apple", ...args]);
const id = (value) => ["--identifier", value];
const label = (value) => ["--label", value];
function observe(...args) {
  return apple(...args).catch((error) => {
    if (!error.stderr?.includes("did not return a screenshot within 30s")) throw error;
    // CoreSimulator can miss a frame during app transitions. Retry reads only.
    return apple(...args);
  });
}
const wait = (selector, timeout = 10_000) => observe("wait-for-element", ...selector, "--timeout-ms", String(timeout), "--text");
const tap = (selector) => apple("tap-element", ...selector, "--no-record", "--text");
const fill = (selector, value) => apple("fill-element", ...selector, "--value", value, "--no-record", "--text");
const visible = (selector) => observe("assert-visible", ...selector, "--text");
const relaunch = () => apple("relaunch", "--bundle-id", bundleId, "--text");
const terminate = () => apple("terminate", "--bundle-id", bundleId, "--text");

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

const port = await freePort();
const origin = "http://127.0.0.1:" + port;
const runtime = resolve(root, ".daex");
mkdirSync(runtime, { recursive: true });
const library = mkdtempSync(resolve(runtime, "learner-journey-"));
let host;
let recording = false;
let deviceReady = false;
let screen;
let stage = "Prepare fixture and simulator";

async function startHost(pair) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("LEARNT_")));
  const child = spawn(process.execPath, [
    hostBundle, "--adapter", "demo", "--data-dir", library, "--port", String(port), "--no-open",
    ...(pair ? ["--print-pairing"] : []),
  ], { cwd: root, env: { ...env, LEARNT_DEMO_DELAY_MS: "0" }, stdio: ["ignore", "pipe", "inherit"] });
  const closed = once(child, "close");
  host = { child, closed };
  const lines = createInterface({ input: child.stdout });
  let bootstrap;
  let pairingLink;
  const ready = (async () => {
    for await (const line of lines) {
      bootstrap ??= line.trim().match(/^http:\/\/127\.0\.0\.1:\d+\/auth\/bootstrap\?token=\S+$/)?.[0];
      pairingLink ??= /^  Pairing link: (learnt:\/\/pair\?\S+)$/.exec(line)?.[1];
      if (bootstrap && (!pair || pairingLink)) return;
    }
    throw new Error("Host exited before printing its startup information");
  })();
  await Promise.race([ready, delay(15_000, undefined, { ref: false }).then(() => {
    throw new Error("Timed out waiting for the demo host");
  })]);
  const response = await fetch(bootstrap, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
  assert.equal(response.status, 303, "The fixture peer must sign in to the real host");
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie?.startsWith("learnt_session="));
  return { cookie, pairingLink };
}

async function stopHost() {
  if (!host) return;
  const { child, closed } = host;
  host = undefined;
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 8_000).unref();
  try {
    const [exitCode] = await closed;
    assert.equal(exitCode, 0, "The host must close the library before restart");
  } finally {
    clearTimeout(timer);
  }
}

async function api(cookie, path, body) {
  const response = await fetch(origin + "/api/v1" + path, {
    method: body ? "POST" : "GET",
    headers: { cookie, origin, ...(body ? { "content-type": "application/json" } : {}) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(5_000),
  });
  assert.ok(response.ok, path + " returned " + response.status);
  return response.json();
}

async function checkpoint(name) {
  stage = name;
  console.log(name);
  if (recording) await cli(["proof", "step", name, "--text"]);
}

async function scrollTo(selector, direction = "down", chat = true) {
  const x = String(Math.round(screen.pointWidth / 2));
  const top = String(Math.round(screen.pointHeight * 0.34));
  const bottom = String(Math.round(screen.pointHeight * 0.59));
  const [start, end] = direction === "down" ? [bottom, top] : [top, bottom];

  for (let swipe = 0; swipe <= 5; swipe++) {
    const match = await observe("find-element", ...selector, "--json")
      .then(JSON.parse, (error) => {
        if (!error.stdout?.includes('"matchCount"')) throw error;
        return null;
      });
    const frame = match?.match?.element?.frame;
    // React Native exposes clipped descendants in the accessibility tree. Keep
    // their hit point inside the transcript, away from the tabs and composer.
    if (frame && (!chat || (
      frame.y >= screen.pointHeight * 0.23 &&
      frame.y + frame.height <= screen.pointHeight * 0.88
    ))) return;
    if (swipe < 5) await apple("swipe", x, start, x, end, "--no-record", "--text");
  }
  throw new Error("Could not scroll into view: " + selector.join(" "));
}

async function openLesson(lessonId, lessonTitle) {
  const row = id("lesson-" + lessonId);
  await scrollTo(row, "down", false);
  await tap(row);
  await wait(id("composer"));
  await visible(label(lessonTitle));
}

try {
  const status = JSON.parse(await apple("status", "--json"));
  assert.equal(status.laneDevice?.family, "iphone", "Start a private DAEX lane iPhone first");
  assert.equal(status.laneDevice?.origin, "created", "Use a lane-created simulator");
  assert.equal(status.activeDevice?.udid, status.laneDevice.udid, "The lane's phone must be active");
  assert.equal(status.activeDevice?.state, "Booted");
  screen = JSON.parse(await apple("stream-status", "--json"));
  assert.ok(screen.pointWidth && screen.pointHeight, "Start the lane iPhone stream with daex apple start");
  await run("xcrun", ["simctl", "install", status.laneDevice.udid, app], { timeout: 60_000 });
  deviceReady = true;

  const first = await startHost(true);
  const seed = (name) => api(first.cookie, "/lessons", { title: name, commandId: randomUUID() });
  const { lessonId } = await seed(title);
  const { lessonId: otherId } = await seed(comparison);

  await checkpoint("Pair the iPhone");
  await relaunch();
  await apple("open-url", first.pairingLink, "--no-record", "--text").catch(() => {
    throw new Error("The simulator could not open the host-generated pairing link");
  });
  // iOS can ask for consent to open a custom scheme on a fresh install.
  const openPrompt = await visible(label("Open")).then(() => true, () => false);
  if (openPrompt) await tap(label("Open"));
  await wait(id("home-question"), 20_000);

  await checkpoint("Open the fractions lesson and send a question");
  await openLesson(lessonId, title);
  await fill(id("composer"), question);
  await tap(id("send"));
  await wait(label("Tutor"), 15_000);
  await scrollTo(label(question), "up");

  await checkpoint("Answer the fractions exercise");
  await scrollTo(id("typed-answer"));
  const typedAnswer = await fill(id("typed-answer"), "12");
  assert.match(typedAnswer, /^typed\s+verified$/m, "The exercise answer field must contain 12 before submitting");
  await scrollTo(label("Check my answer"));
  await tap(label("Check my answer"));
  await scrollTo(label(result));
  await scrollTo(label(progress), "up");
  await scrollTo(label(result));

  await checkpoint("Leave and restart the host and app");
  await tap(id("back"));
  await wait(id("home-question"));
  await terminate();
  await stopHost();
  const restarted = await startHost(false);
  await relaunch();
  await wait(id("home-question"));

  await checkpoint("Check the second lesson stays empty");
  await openLesson(otherId, comparison);
  await visible(label("Ask anything to begin."));
  await tap(id("back"));
  await wait(id("home-question"));

  if (values.proof) {
    console.log(await apple("record-start", "--overlays", "off", "--label", "Reopened iPhone lesson", "--text"));
    recording = true;
  }

  await checkpoint("Reopen the saved lesson from the list");
  await openLesson(lessonId, title);
  await scrollTo(label(question), "up");
  await scrollTo(label("Tutor"));
  await scrollTo(label(firstQuestion));
  await tap(label(firstQuestion));
  await scrollTo(label(progress));
  await scrollTo(label(result));

  // The UI shows recognizable content. The API also counts off-screen rows.
  const lesson = "/lessons/" + lessonId;
  const snapshot = await api(restarted.cookie, lesson + "/snapshot");
  assert.deepEqual(snapshot.messages.map(({ author }) => author), ["learner", "tutor"]);
  assert.equal(snapshot.messages[0].text, question);
  assert.equal(snapshot.messages[1].text, reply);
  const { questions } = await api(restarted.cookie, lesson + "/questions");
  const attempts = questions.flatMap((entry) => entry.attempts);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].answer, "12");
  assert.equal(attempts[0].result.status, "correct");
  const other = "/lessons/" + otherId;
  assert.deepEqual((await api(restarted.cookie, other + "/snapshot")).messages, []);
  assert.deepEqual((await api(restarted.cookie, other + "/questions")).questions, []);

  console.log("PASS: pairing, tutor transcript, first attempt, and lesson isolation survived both restarts");
  if (values.proof) {
    stage = "File simulator proof";
    console.log(await apple("screenshot", "--text"));
    // DAEX encodes the demonstration after it stops capturing the device.
    console.log(await cli(["apple", "record-stop", "--keep", "--text"], 180_000));
    recording = false;
  }
} catch (error) {
  console.error("Native learner journey failed during: " + stage);
  if (deviceReady) {
    const path = resolve(runtime, "learner-journey-failure.png");
    const capture = await apple("screenshot", "--no-proof", "--out", path, "--text").catch(() => null);
    if (capture) console.error("Simulator screenshot: " + path);
  }
  throw error;
} finally {
  if (recording) await apple("record-stop", "--discard", "--text").catch(console.error);
  if (deviceReady) await terminate().catch(() => {});
  try {
    await stopHost();
  } finally {
    rmSync(library, { recursive: true, force: true });
  }
}
