/**
 * Runtime validation for the wire types in shared/src/host.ts.
 *
 * The host validates what clients send (create lesson, lesson commands,
 * WebSocket frames). Tests also validate what the host emits (events, frames,
 * snapshots, receipts) and the shared fixture, so the types and the running
 * host can't drift apart. Objects are strict: unknown keys are rejected.
 */
import type {
  CancelTurnCommand,
  RetryTurnCommand,
  ClientFrame,
  CreateLessonRequest,
  LessonCommand,
  SendMessageCommand,
} from "@learnt/protocol";

export const SCHEMA_VERSION = 1 as const;

/** Returns an error message, or null when the value is valid. */
export type Check = (value: unknown, path: string) => string | null;

/** Python's whitespace (str.isspace), which differs from JavaScript's \s. */
const PY_SPACE = "\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const PY_STRIP = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, "g");

/** `str.strip()` as the Python host did it, so titles (and their receipt hashes) match libraries it wrote. */
export function pyStrip(text: string): string {
  return text.replace(PY_STRIP, "");
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Length in code points, as the protocol limits are defined. */
const length = (s: string) => [...s].length;

function str(opts: { min?: number; max?: number; nonBlank?: string } = {}): Check {
  return (v, p) => {
    if (typeof v !== "string") return `${p}: expected a string`;
    if (opts.min !== undefined && length(v) < opts.min) return `${p}: must have at least ${opts.min} character(s)`;
    if (opts.max !== undefined && length(v) > opts.max) return `${p}: must have at most ${opts.max} characters`;
    if (opts.nonBlank && !pyStrip(v)) return `${p}: ${opts.nonBlank}`;
    return null;
  };
}

function int(opts: { min?: number } = {}): Check {
  return (v, p) => {
    if (typeof v !== "number" || !Number.isInteger(v)) return `${p}: expected an integer`;
    if (opts.min !== undefined && v < opts.min) return `${p}: must be ≥ ${opts.min}`;
    return null;
  };
}

const bool: Check = (v, p) => (typeof v === "boolean" ? null : `${p}: expected a boolean`);

function lit(...values: unknown[]): Check {
  return (v, p) => (values.includes(v) ? null : `${p}: expected ${values.map((x) => JSON.stringify(x)).join(" or ")}`);
}

function nullable(check: Check): Check {
  return (v, p) => (v === null ? null : check(v, p));
}

function arr(check: Check): Check {
  return (v, p) => {
    if (!Array.isArray(v)) return `${p}: expected an array`;
    for (let i = 0; i < v.length; i++) {
      const err = check(v[i], `${p}[${i}]`);
      if (err) return err;
    }
    return null;
  };
}

function record(): Check {
  return (v, p) => (isObject(v) ? null : `${p}: expected an object`);
}

/** Marks an object field that may be omitted (but not null). */
const OPTIONAL = Symbol("optional");
type MaybeOptional = Check & { [OPTIONAL]?: true };

function optional(check: Check): Check {
  return Object.assign((v: unknown, p: string) => check(v, p), { [OPTIONAL]: true as const });
}

function obj(shape: Record<string, Check>): Check {
  return (v, p) => {
    if (!isObject(v)) return `${p}: expected an object`;
    for (const key of Object.keys(v)) if (!(key in shape)) return `${p}.${key}: unexpected field`;
    for (const [key, check] of Object.entries(shape)) {
      if (!(key in v)) {
        if ((check as MaybeOptional)[OPTIONAL]) continue;
        return `${p}.${key}: required`;
      }
      const err = check(v[key], `${p}.${key}`);
      if (err) return err;
    }
    return null;
  };
}

/** A tagged union: `tag` selects the variant. */
function union(tag: string, variants: Record<string, Check>): Check {
  return (v, p) => {
    if (!isObject(v)) return `${p}: expected an object`;
    const t = v[tag];
    const check = typeof t === "string" ? variants[t] : undefined;
    if (!check) return `${p}.${tag}: expected one of ${Object.keys(variants).join(", ")}`;
    return check(v, p);
  };
}

// ---------------------------------------------------------------- records

const turnStatus = lit("streaming", "completed", "interrupted", "failed");
const author = lit("learner", "tutor");

const lesson = obj({ id: str(), title: str(), createdAt: str(), updatedAt: str(), latestSequence: int() });
export const RECOVERY_ACTIONS = ["retry", "choose_model", "sign_in", "install", "wait_for_turn", "none"] as const;

const errorBody = obj({
  code: str(),
  message: str(),
  recoverable: bool,
  recovery: optional(lit(...RECOVERY_ACTIONS)),
});

const turn = obj({
  id: str(),
  lessonId: str(),
  status: turnStatus,
  learnerMessageId: str(),
  adapter: str(),
  model: nullable(str()),
  createdAt: str(),
  completedAt: nullable(str()),
  reason: optional(str()),
  error: optional(errorBody),
});
const message = obj({ id: str(), lessonId: str(), turnId: str(), author, text: str(), createdAt: str() });

export const lessonSnapshot = obj({
  schemaVersion: lit(SCHEMA_VERSION),
  lesson,
  latestSequence: int(),
  turns: arr(turn),
  messages: arr(message),
});

// ---------------------------------------------------------------- commands

const commandId = str({ min: 1, max: 128 });

export const sendMessageCommand = obj({
  commandId,
  kind: lit("message.send"),
  text: str({ min: 1, max: 20_000, nonBlank: "Message text must not be blank" }),
});

export const cancelTurnCommand = obj({ commandId, kind: lit("turn.cancel"), turnId: str() });

export const retryTurnCommand = obj({ commandId, kind: lit("turn.retry"), turnId: str() });

export const lessonCommand = union("kind", {
  "message.send": sendMessageCommand,
  "turn.cancel": cancelTurnCommand,
  "turn.retry": retryTurnCommand,
});

export const createLessonRequest = obj({
  commandId,
  title: str({ min: 1, max: 200, nonBlank: "Lesson title must not be blank" }),
});

export const commandReceipt = obj({ commandId: str(), lessonId: str(), sequence: int(), result: record() });

// ---------------------------------------------------------------- events

function event(type: string, result: Check): Check {
  return obj({
    schemaVersion: lit(SCHEMA_VERSION),
    sequence: int({ min: 1 }),
    type: lit(type),
    lessonId: str(),
    commandId: nullable(str()),
    result,
  });
}

export const lessonEvent = union("type", {
  "lesson.created": event("lesson.created", obj({ lesson })),
  "message.committed": event("message.committed", obj({ message })),
  "turn.started": event("turn.started", obj({ turn })),
  "turn.completed": event("turn.completed", obj({ turn, message })),
  "turn.interrupted": event("turn.interrupted", obj({ turn, reason: str() })),
  "turn.failed": event("turn.failed", obj({ turn, error: errorBody })),
});

// ---------------------------------------------------------------- websocket frames

export const clientFrame = union("kind", {
  subscribe: obj({ kind: lit("subscribe"), lessonId: str(), afterSequence: int({ min: 0 }) }),
  unsubscribe: obj({ kind: lit("unsubscribe"), lessonId: str() }),
});

export const serverFrame = union("kind", {
  event: obj({ kind: lit("event"), event: lessonEvent }),
  delta: obj({ kind: lit("delta"), lessonId: str(), turnId: str(), index: int(), text: str() }),
  subscribed: obj({ kind: lit("subscribed"), lessonId: str(), latestSequence: int() }),
  reset: obj({ kind: lit("reset"), lessonId: str(), reason: str() }),
  error: obj({ kind: lit("error"), code: str(), message: str() }),
});

// ---------------------------------------------------------------- parse helpers

export class InvalidPayload extends Error {}

function parse<T>(check: Check, value: unknown, name: string): T {
  const err = check(value, name);
  if (err) throw new InvalidPayload(err);
  return value as T;
}

export const parseCreateLesson = (v: unknown) => parse<CreateLessonRequest>(createLessonRequest, v, "body");
export const parseLessonCommand = (v: unknown) => parse<LessonCommand>(lessonCommand, v, "body");
export const parseClientFrame = (v: unknown) => parse<ClientFrame>(clientFrame, v, "frame");

export type { CancelTurnCommand, RetryTurnCommand, SendMessageCommand };
