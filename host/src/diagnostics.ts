import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

type FailureCategory =
  | "authentication" | "authorization" | "invalid_request" | "not_found"
  | "conflict" | "rate_limited" | "unavailable" | "internal"
  | "invalid_frame" | "event_transport" | "database_unreadable" | "provider_unavailable"
  | "tutor_turn" | "learner_context" | "tutor_output"
  | "coaching_review" | "tutor_cleanup";

export interface RequestLog {
  requestId: string;
  failure(category: FailureCategory, status?: number): void;
}

const activeRequest = new AsyncLocalStorage<RequestLog>();
export const requestIdHeader = "x-request-id";

export function withRequestLog(transport: "http" | "events", handle: (request: RequestLog) => void): void {
  const requestId = randomUUID();
  const metadata = { requestId, transport };
  const request: RequestLog = {
    requestId,
    failure: (category, status) => reportFailure(category, status, metadata),
  };
  activeRequest.run(request, handle, request);
}

export function currentRequestId(): string | undefined {
  return activeRequest.getStore()?.requestId;
}

/** Log only host-generated metadata. Request data and exception objects never reach the sink. */
export function logFailure(category: FailureCategory, status?: number): void {
  const request = activeRequest.getStore();
  if (request) request.failure(category, status);
  else reportFailure(category, status);
}

function reportFailure(category: FailureCategory, status?: number, metadata?: { requestId: string; transport: string }): void {
  console.warn("[learnt] failure", { ...metadata, category, ...(status === undefined ? {} : { status }) });
}

export function statusFailure(status: number): FailureCategory {
  switch (status) {
    case 401: return "authentication";
    case 403: return "authorization";
    case 404: return "not_found";
    case 409: return "conflict";
    case 429: return "rate_limited";
    case 502:
    case 503:
    case 504: return "unavailable";
    default: return status >= 500 ? "internal" : "invalid_request";
  }
}
