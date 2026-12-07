import type { ObjectReference } from "./discussion.ts";

export const CODE_TESTS_MAX = 12_000;
export const CODE_PREDICTION_MAX = 2_000;
export const CODE_TIMEOUT_MS = 5_000;

export type CodeRunStatus = "running" | "passed" | "failed" | "timed_out" | "cancelled" | "interrupted";

export const codeRunStatusText: Record<CodeRunStatus, string> = {
  running: "Running", passed: "Passed", failed: "Failed",
  timed_out: "Timed out", cancelled: "Cancelled", interrupted: "Interrupted",
};

export interface CodeTestResult {
  name: string;
  passed: boolean;
  detail?: string;
}

export type CodeRunUpdate =
  | { type: "output"; stream: "stdout" | "stderr"; text: string }
  | { type: "test"; result: CodeTestResult }
  | { type: "truncated" };

export interface CodeRun {
  id: string;
  revision: ObjectReference;
  source: string;
  tests: string;
  prediction: string | null;
  status: CodeRunStatus;
  updates: CodeRunUpdate[];
  startedAt: string;
  finishedAt: string | null;
}

export interface CodeRunHistory {
  runs: CodeRun[];
  before: number | null;
}

export function codeRunPreview(run: CodeRun): string {
  const timestamp = run.startedAt.replace("T", " ").replace(/Z$/, " UTC");
  return `Code run · Revision ${run.revision.revision} · ${codeRunStatusText[run.status]} · ${timestamp}`;
}

export interface StartCodeRun {
  commandId: string;
  revision: ObjectReference;
  tests: string;
  prediction?: string;
}
