/**
 * Composer, command-intent and turn-status rules for the classroom chat, shared by web and the
 * native Mac client. Pure (no React, no DOM), so they are unit-tested.
 */
import type { Turn } from "./host.ts";
import type { RecoveryAction } from "./tutor.ts";
import { newCommandId } from "./client.ts";

/**
 * One command ID per learner intent ("send this text", "stop turn X", "retry
 * turn X"). A double-click, a resend after a network error or a second click
 * before the host answered reuses the ID, so the host applies the intent once.
 * Forget the key once the host has answered.
 */
export class CommandIds {
  private ids = new Map<string, string>();

  constructor(private readonly make: () => string = newCommandId) {}

  for(key: string): string {
    let id = this.ids.get(key);
    if (!id) this.ids.set(key, (id = this.make()));
    return id;
  }

  forget(key: string): void {
    this.ids.delete(key);
  }
}

/**
 * Runs each learner intent at most once at a time under a stable command ID. A rejection
 * (HTTP status ≠ 0) is final, so the next attempt is a new intent with a new ID. A network failure
 * may have reached the host, so the next attempt reuses the ID and the host applies it once.
 */
export class Intents {
  private inFlight = new Set<string>();

  constructor(readonly ids: CommandIds = new CommandIds()) {}

  busy(key: string): boolean {
    return this.inFlight.has(key);
  }

  /** Returns false (without running) when the same intent is already in flight. */
  async once(key: string, run: (commandId: string) => Promise<unknown>): Promise<boolean> {
    if (this.inFlight.has(key)) return false;
    this.inFlight.add(key);
    try {
      await run(this.ids.for(key));
      this.ids.forget(key);
      return true;
    } catch (err) {
      if ((err as { status?: number }).status !== 0) this.ids.forget(key);
      throw err;
    } finally {
      this.inFlight.delete(key);
    }
  }
}

/** A failed command, in words for the learner. */
export function errorText(err: unknown): string {
  const e = err as { code?: string; message?: string };
  if (e.code === "network") return "Couldn't reach learnt. Nothing was lost.";
  return e.message || "Something went wrong.";
}

/**
 * While the tutor replies, the composer blocks sending (no queue): the learner
 * can keep writing, and Stop is the way to send sooner. The host enforces the
 * same rule (turn_in_progress), and a queued message would answer a reply the
 * learner has not read yet.
 */
export type ComposerMode = "ready" | "sending" | "replying";

export function composerMode(opts: { sending: boolean; streaming: boolean }): ComposerMode {
  if (opts.sending) return "sending";
  if (opts.streaming) return "replying";
  return "ready";
}

export function composerHint(mode: ComposerMode, connection: "connecting" | "live" | "reconnecting"): string {
  if (connection === "reconnecting") return "Reconnecting to learnt… your draft is kept.";
  switch (mode) {
    case "sending":
      return "Sending…";
    case "replying":
      return "Tutor is replying. Keep writing; Stop to send sooner.";
    default:
      return "Enter to send · Shift+Enter for a new line";
  }
}

/** Enter sends; Shift+Enter (and Enter while an IME is composing) inserts a newline. */
export function isSendKey(e: { key: string; shiftKey: boolean; isComposing?: boolean; keyCode?: number }): boolean {
  return e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229;
}

const RECOVERY_HINT: Record<RecoveryAction, string | null> = {
  retry: "Try again.",
  choose_model: "This model can't answer right now (for example, a usage limit). Choose another tutor in the classroom or retry later.",
  sign_in: "The provider needs you to sign in again on this Mac, then retry.",
  install: "The tutor runtime isn't installed on this Mac. Install it, then retry.",
  wait_for_turn: "Another reply is still finishing. Try again in a moment.",
  none: null,
};

export interface TurnNotice {
  tone: "stopped" | "interrupted" | "failed";
  title: string;
  detail: string | null;
  recovery: RecoveryAction | null;
}

/** What an interrupted or failed turn shows under the learner's (always kept) message. */
export function turnNotice(turn: Turn): TurnNotice {
  if (turn.status === "failed") {
    const recovery = turn.error?.recovery ?? (turn.error?.recoverable === false ? "none" : "retry");
    const message = turn.error?.message?.trim();
    return {
      tone: "failed",
      title: message ? `The tutor couldn't reply: ${message}` : "The tutor couldn't reply.",
      detail: RECOVERY_HINT[recovery],
      recovery,
    };
  }
  if (turn.reason === "cancelled") {
    return { tone: "stopped", title: "You stopped this reply.", detail: "The partial reply was discarded.", recovery: "retry" };
  }
  if (turn.reason === "host_restart") {
    return {
      tone: "interrupted",
      title: "Interrupted: learnt restarted before the tutor finished.",
      detail: null,
      recovery: "retry",
    };
  }
  return { tone: "interrupted", title: "Interrupted before the tutor finished.", detail: null, recovery: "retry" };
}

/** "Claude Sonnet 5.5 · claude" style label for the header before (and during) live turns. */
export function tutorLabel(info: { demo: boolean; model?: { label: string } | null; provider?: string | null } | null): string {
  if (!info) return "Tutor";
  if (info.demo) return "Demo tutor";
  return info.model?.label ?? info.provider ?? "Tutor";
}
