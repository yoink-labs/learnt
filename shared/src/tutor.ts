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
}

export interface Readiness {
  ready: boolean;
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
}
