import { parentPort, workerData } from "node:worker_threads";
import { getQuickJS } from "quickjs-emscripten";
import type { CodeRunUpdate } from "@learnt/protocol";

const port = parentPort!;
const { source, tests, deadline, interrupted } = workerData as {
  source: string; tests: string; deadline: number; interrupted: Int32Array;
};
const MAX_RECORDS = 100;
const MAX_OUTPUT_BYTES = 32 * 1024;
let records = 0;
let bytes = 0;
let truncated = false;
let failed = false;
let testCount = 0;
let testing = false;

function publish(update: Exclude<CodeRunUpdate, { type: "truncated" }>, size: number) {
  if (records < MAX_RECORDS && bytes + size <= MAX_OUTPUT_BYTES) {
    records++;
    bytes += size;
    port.postMessage(update);
  } else if (!truncated) {
    truncated = true;
    port.postMessage({ type: "truncated" } satisfies CodeRunUpdate);
  }
}

// These functions live inside QuickJS. Only bounded strings and a boolean cross into the worker.
const setup = `
((write, report) => {
  delete globalThis.__learntWrite;
  delete globalThis.__learntTest;
  const stringify = String;
  const objectIs = Object.is;
  const slice = Function.call.bind(String.prototype.slice);
  const join = Function.call.bind(Array.prototype.join);
  const error = Error;
  const describe = (value) => slice(stringify(value), 0, 4096);
  const print = (stream, args) => {
    const parts = [];
    for (let i = 0; i < args.length && i < 16; i++) parts[i] = describe(args[i]);
    write(stream, slice(join(parts, " "), 0, 8192));
  };
  const console = Object.freeze({
    log: (...args) => print("stdout", args),
    error: (...args) => print("stderr", args),
    warn: (...args) => print("stderr", args),
  });
  const assert = Object.freeze(Object.assign((condition, message = "Assertion failed") => {
    if (!condition) throw new error(message);
  }, {
    equal(actual, expected) {
      if (!objectIs(actual, expected)) throw new error("Expected " + describe(expected) + ", received " + describe(actual));
    },
  }));
  const test = (name, check) => {
    const label = describe(name);
    try {
      const result = check();
      if (result != null && typeof result.then === "function") throw new error("Tests must be synchronous");
      report(label, true, "");
    } catch (failure) {
      report(label, false, describe(failure));
    }
  };
  Object.defineProperties(globalThis, {
    console: { value: console },
    assert: { value: assert },
    test: { value: test },
  });
})(__learntWrite, __learntTest);
`;

const quickjs = await getQuickJS();
using runtime = quickjs.newRuntime();
runtime.setMemoryLimit(16 * 1024 * 1024);
runtime.setMaxStackSize(512 * 1024);
runtime.setInterruptHandler(() => Atomics.load(interrupted, 0) !== 0 || Date.now() >= deadline);
using vm = runtime.newContext();
using write = vm.newFunction("write", (channel, message) => {
  const stream = vm.getString(channel) === "stderr" ? "stderr" : "stdout";
  const text = vm.getString(message);
  publish({ type: "output", stream, text }, Buffer.byteLength(text));
});
using report = vm.newFunction("report", (label, ok, error) => {
  if (!testing) return;
  const name = vm.getString(label);
  const passed = vm.eq(ok, vm.true);
  const detail = vm.getString(error);
  testCount++;
  failed ||= !passed;
  publish({ type: "test", result: { name, passed, ...(detail && { detail }) } }, Buffer.byteLength(name) + Buffer.byteLength(detail));
});
vm.setProp(vm.global, "__learntWrite", write);
vm.setProp(vm.global, "__learntTest", report);

function evaluate(text: string, filename: string): boolean {
  const result = vm.evalCode(text, filename, { type: "global" });
  if (!result.error) {
    result.value.dispose();
    return true;
  }
  using error = result.error;
  if (Atomics.load(interrupted, 0) !== 0 || Date.now() >= deadline) return false;
  const display = vm.getString(error).slice(0, 8192);
  const message = `${filename}: ${display || "Execution failed"}`;
  publish({ type: "output", stream: "stderr", text: message }, Buffer.byteLength(message));
  return false;
}

if (!evaluate(setup, "learnt.js")) throw new Error("Unable to initialize code sandbox");
const sourcePassed = evaluate(source, "solution.js");
testing = true;
const testsPassed = sourcePassed && (!tests.trim() || evaluate(tests, "tests.js"));
if (testsPassed && tests.trim() && testCount === 0) {
  const text = "tests.js: Register at least one test with test(name, callback).";
  publish({ type: "output", stream: "stderr", text }, Buffer.byteLength(text));
  failed = true;
}
port.postMessage({ type: "finished", passed: testsPassed && !failed });
