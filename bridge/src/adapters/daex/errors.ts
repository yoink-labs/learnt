import { homedir } from "node:os";
import type { BridgeErrorBody } from "@learnt/protocol";
import type { RecoveryAction, TutorErrorCode, TutorErrorPayload } from "./contract.ts";

/** Strip user home paths and obvious credential/token shapes before logging or returning to the host. */
export function sanitizeText(text: string): string {
  let out = text;
  const home = homedir();
  if (home && home.length > 1) {
    out = out.replaceAll(home, (match, offset: number) =>
      /[\w.-]/.test(text[offset + match.length] ?? "") ? match : "~",
    );
  }
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, "$1[REDACTED]");
  out = out.replace(/\b(?:sk-(?:ant-|proj-)?|gh[po]_|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]");
  out = out.replace(
    /(?<![\w-])(["']?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization)["']?\s*[:=][ \t]*)(?:(["'])(?:\\.|(?!\2)[^\\\n])*\2|(?:Bearer|Basic)[ \t]+[^\s"',;]+|[^\s"',;]+)/gi,
    "$1$2[REDACTED]$2",
  );
  return out;
}

/** A typed, JSON-serializable bridge error. Never thrown for a turn that started. */
export class TutorError extends Error {
  readonly payload: TutorErrorPayload;

  constructor(payload: TutorErrorPayload) {
    super(payload.message);
    this.name = "TutorError";
    this.payload = payload;
  }

  get code(): TutorErrorCode {
    return this.payload.code;
  }

  get retryable(): boolean {
    return this.payload.retryable;
  }

  toJSON(): TutorErrorPayload {
    return this.payload;
  }
}

type Context = { provider?: string | null; model?: string | null };

const POLICY: Record<TutorErrorCode, { retryable: boolean; recovery: RecoveryAction }> = {
  model_unavailable: { retryable: true, recovery: "choose_model" },
  provider_auth: { retryable: true, recovery: "sign_in" },
  provider_missing: { retryable: false, recovery: "install" },
  rate_limited: { retryable: true, recovery: "retry" },
  budget_exceeded: { retryable: false, recovery: "choose_model" },
  network: { retryable: true, recovery: "retry" },
  provider_busy: { retryable: true, recovery: "retry" },
  context_overflow: { retryable: true, recovery: "choose_model" },
  provider_error: { retryable: true, recovery: "retry" },
  turn_in_flight: { retryable: true, recovery: "wait_for_turn" },
  runtime_unavailable: { retryable: false, recovery: "install" },
  runtime_disconnected: { retryable: true, recovery: "retry" },
  invalid_request: { retryable: false, recovery: "none" },
  disposed: { retryable: false, recovery: "none" },
};

export function bridgeError(
  code: TutorErrorCode,
  message: string,
  ctx: Context & { upstream?: string | null } = {},
): TutorError {
  return new TutorError({
    code,
    message: sanitizeText(message),
    ...POLICY[code],
    provider: ctx.provider ?? null,
    model: ctx.model ?? null,
    upstream: ctx.upstream ?? null,
  });
}

/** DAEX SDK `DaexError.code` → bridge code. */
const SDK_CODES: Record<string, TutorErrorCode> = {
  binary_not_found: "runtime_unavailable",
  runtime_unavailable: "runtime_unavailable",
  download_failed: "runtime_unavailable",
  checksum_mismatch: "runtime_unavailable",
  spawn_failed: "runtime_unavailable",
  runtime_incompatible: "runtime_unavailable",
  connect_failed: "runtime_disconnected",
  handshake_failed: "runtime_disconnected",
  transport_closed: "runtime_disconnected",
  rpc_timeout: "runtime_disconnected",
  turn_in_flight: "turn_in_flight",
  invalid_option: "invalid_request",
  thread_not_found: "invalid_request",
  unsupported: "invalid_request",
  approval_not_found: "invalid_request",
  unauthorized: "invalid_request",
  disposed: "disposed",
  sign_in_failed: "provider_auth",
  rate_limited: "rate_limited",
  budget_exceeded: "budget_exceeded",
  protocol_error: "provider_error",
  invalid_output: "provider_error",
  context_length_exceeded: "context_overflow",
};

/** Map anything thrown by the SDK to a `TutorError`. Idempotent. */
export function fromSdkError(err: unknown, ctx: Context = {}): TutorError {
  if (err instanceof TutorError) return err;
  const code = typeof (err as { code?: unknown })?.code === "string" ? (err as { code: string }).code : null;
  const message = err instanceof Error ? err.message : String(err);
  const mapped = (code && SDK_CODES[code]) || classifyMessage(message) || "provider_error";
  return bridgeError(mapped, message, { ...ctx, upstream: code });
}

/** Runtime `error` event `errorInfo.category` → bridge code. */
const CATEGORY_CODES: Record<string, TutorErrorCode> = {
  auth: "provider_auth",
  agent_cli_auth: "provider_auth",
  agent_cli_missing: "provider_missing",
  rate_limit: "rate_limited",
  budget: "budget_exceeded",
  network: "network",
  busy: "provider_busy",
  context_length_exceeded: "context_overflow",
};

/** Map a runtime `{ type: "error" }` chat event. */
export function fromRuntimeErrorEvent(event: Record<string, unknown>, ctx: Context = {}): TutorError {
  const message = typeof event.message === "string" ? event.message : "The provider reported an error.";
  const info = event.errorInfo;
  const category =
    info && typeof info === "object" && typeof (info as { category?: unknown }).category === "string"
      ? (info as { category: string }).category
      : null;
  const code = (category && CATEGORY_CODES[category]) || classifyMessage(message) || "provider_error";
  const error = bridgeError(code, message, { ...ctx, upstream: category ?? "error_event" });
  const resetAt = (info as { resetAt?: unknown } | null)?.resetAt;
  if (typeof resetAt === "string" && Number.isFinite(Date.parse(resetAt))) error.payload.resetAt = resetAt;
  return error;
}

/**
 * Some provider failures arrive only as transcript text plus a failed turn
 * (an unknown model on Claude does this). Recognise the common shapes.
 */
export function classifyMessage(message: string): TutorErrorCode | null {
  if (/context_length_exceeded|context (?:window|length|limit).{0,65}(?:exceeded|too long|full)|prompt is too long/i.test(message)) return "context_overflow";
  if (/\bmodel\b[\s\S]{0,80}?\b(not exist|not found|not available|unavailable|no access|not have access|unknown|invalid)/i.test(message)) {
    return "model_unavailable";
  }
  if (/rate.?limit|usage limit|hit your [^\n]{0,30}limit|too many requests|\b429\b/i.test(message)) return "rate_limited";
  if (/not (logged|signed) in|unauthori[sz]ed|authenticat|\b401\b|invalid api key/i.test(message)) return "provider_auth";
  if (/overloaded|\b529\b|\b503\b/i.test(message)) return "provider_busy";
  if (/ECONNRESET|ENOTFOUND|ETIMEDOUT|network/i.test(message)) return "network";
  return null;
}

/** The protocol's wire shape (`@learnt/protocol` BridgeErrorBody). */
export function toProtocolError(payload: TutorErrorPayload): BridgeErrorBody {
  return {
    code: payload.code, message: payload.message, recoverable: payload.retryable, recovery: payload.recovery,
    ...(payload.resetAt ? { resetAt: payload.resetAt } : {}),
  };
}
