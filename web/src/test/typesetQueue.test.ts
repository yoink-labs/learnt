import { expect, it, vi } from "vitest";
import { queueTypeset } from "../math/typesetQueue.ts";

it("terminates overdue work and renders the next equation on a fresh worker", () => {
  vi.useFakeTimers();
  const workers: FakeWorker[] = [];
  class FakeWorker {
    constructor() { workers.push(this); }
    postMessage = vi.fn();
    terminate = vi.fn();
    onmessage!: (event: { data: unknown }) => void;
  }
  vi.stubGlobal("Worker", FakeWorker);
  try {
    const slow = vi.fn();
    const next = vi.fn();
    queueTypeset({ latex: "a", display: false, done: slow });
    queueTypeset({ latex: "b", display: false, done: next });
    workers[0]!.onmessage({ data: { started: true } });
    vi.advanceTimersByTime(251);
    expect(workers[0]!.terminate).toHaveBeenCalledOnce();
    expect(slow).toHaveBeenCalledWith(null);
    expect(workers[1]!.postMessage).toHaveBeenCalledWith({ latex: "b", display: false });
    workers[1]!.onmessage({ data: "<math/>" });
    expect(next).toHaveBeenCalledWith("<math/>");
    vi.runAllTimers();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
