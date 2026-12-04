/**
 * Tutor adapter types shared by the host and the adapters in bridge/src/adapters.
 *
 * Adapters run in-process inside the host (see bridge/src/adapters/types.ts);
 * there is no separate bridge process or wire protocol between them.
 */

export interface CatalogModel {
  id: string;
  provider: string;
  label: string;
  efforts: string[];
  demo: boolean;
  /** The adapter can open an isolated classroom tool session for this model. */
  classroom?: boolean;
}

export interface ModelChoice {
  modelId: string;
  effort: string | null;
}

export interface TutorRouting {
  /** Default tutor first, followed by eligible successors in order. */
  tutors: ModelChoice[];
  /** Separate advice model used for a difficult question in Auto mode. */
  consultant: ModelChoice | null;
  additionalConsultants?: ModelChoice[];
  auto: boolean;
  fallbackOnProviderFailure: boolean;
  fallbackOnUsageLimit?: boolean;
  fallbackOnUnavailable?: boolean;
  fallbackOnTimeout?: boolean;
  fallbackOnContextOverflow?: boolean;
  backgroundModel?: string | null;
}

export interface RoutedModel {
  id: string;
  label: string;
  provider: string;
}

export type HandoffReason = "usage_limit" | "provider_failure" | "model_unavailable" | "timeout" | "context_overflow";

export interface TutorRoute {
  configVersion: string;
  active: RoutedModel;
  selectedBy?: "default" | "continuation";
  switches: { from: RoutedModel; to: RoutedModel; reason: HandoffReason }[];
  consultant?: RoutedModel;
  consultedAttemptId?: string;
}

export function handoffLabel(reason: HandoffReason): string {
  switch (reason) {
    case "usage_limit": return "Switched after usage limit";
    case "provider_failure": return "Switched after provider failure";
    case "timeout": return "Switched after the tutor timed out";
    case "context_overflow": return "Switched because the model ran out of context";
    case "model_unavailable": return "Switched because the model was unavailable";
  }
}

export interface ProviderStatus {
  id: string;
  label: string;
  installed: boolean;
  authenticated: boolean;
  available: boolean;
  loginCommand: string | null;
}

export interface Readiness {
  ready: boolean;
  providers?: ProviderStatus[];
  adapter: string;
  provider: string | null;
  /** Human-readable reason when not ready (signed out, missing SDK, …). */
  detail: string | null;
  /** The model new turns will use, so clients can show it before the first live turn. Optional: older adapters omit it. */
  model?: { id: string; label: string } | null;
}

export interface HistoryEntry {
  selection?: import("./discussion.ts").SelectionAttachment;
  author: "learner" | "tutor";
  text: string;
}

/**
 * What the learner can do about an error. Optional: older senders omit it.
 *  - retry: send the same message again (possibly after a short wait)
 *  - choose_model: pick another model, then resend
 *  - sign_in: the provider's credentials need attention
 *  - install: the provider CLI or DAEX runtime is missing
 *  - wait_for_turn: a turn is still running on this thread
 *  - none: nothing the learner can do
 */
export type RecoveryAction = "retry" | "choose_model" | "sign_in" | "install" | "wait_for_turn" | "none";

/** A tutor failure as recorded on a failed turn. */
export interface BridgeErrorBody {
  code: string;
  message: string;
  /** Resending, after `recovery`, can succeed; the adapter stays usable. */
  recoverable: boolean;
  recovery?: RecoveryAction;
  /** Provider reset timestamp when available. */
  resetAt?: string;
}
