import type { ObjectReference } from "./discussion.ts";

export const CODE_TESTS_MAX = 12_000;
export const CODE_PREDICTION_MAX = 2_000;
export const CODE_TIMEOUT_MS = 5_000;

export type CodeRunStatus = "running" | "passed" | "failed" | "timed_out" | "cancelled" | "interrupted";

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

export interface StartCodeRun {
  commandId: string;
  revision: ObjectReference;
  tests: string;
  prediction?: string;
}
