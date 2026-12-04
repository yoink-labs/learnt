// Render one equation at a time. Terminating the worker also interrupts synchronous KaTeX work.
type Job = { latex: string; display: boolean; done: (markup: string | null) => void };
const pending = new Set<Job>();
let worker: Worker | undefined;
let active: Job | undefined;
let timer: ReturnType<typeof setTimeout>;

function stopWorker() {
  worker?.terminate();
  worker = undefined;
  clearTimeout(timer);
}

function finish(markup: string | null) {
  clearTimeout(timer);
  active?.done(markup);
  active = undefined;
  next();
}

function next() {
  if (active) return;
  const job = pending.values().next().value;
  if (!job) {
    timer = setTimeout(stopWorker, 5000);
    return;
  }
  clearTimeout(timer);
  pending.delete(job);
  active = job;
  try {
    worker ??= new Worker(new URL("./typeset.worker.ts", import.meta.url), { type: "module" });
    const current = worker;
    const fail = () => {
      if (worker !== current || active !== job) return;
      stopWorker();
      finish(null);
    };
    worker.onmessage = ({ data }) => {
      if (worker !== current || active !== job) return;
      if (data?.started) {
        clearTimeout(timer);
        timer = setTimeout(fail, 250);
      } else {
        finish(data);
      }
    };
    worker.onerror = fail;
    timer = setTimeout(fail, 30_000);
    worker.postMessage({ latex: job.latex, display: job.display });
  } catch {
    stopWorker();
    finish(null);
  }
}

export function queueTypeset(job: Job) {
  pending.add(job);
  next();
  return () => {
    pending.delete(job);
    if (active === job) {
      stopWorker();
      active = undefined;
      next();
    }
  };
}
