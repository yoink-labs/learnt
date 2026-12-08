import {
  FOCUS_BUNDLE_PROMPT_LIMIT, STUDY_ACTIVITY_MAX_MINUTES, STUDY_SHARE_MAX_BYTES, STUDY_SOURCE_KINDS,
  type FocusBundleSelection, type StudyCommand, type StudyProposal, type StudyShare,
} from "@learnt/protocol";
import { ASSESSMENT_OUTCOMES, MAX_ASSET_CAPTION, MAX_ATTACHMENT_PAGES } from "@learnt/protocol";
import { GLOSSARY_EXCERPT_LENGTH, GLOSSARY_TERM_LENGTH, GLOSSARY_TERMS_PER_REPLY, type GlossaryTerm } from "@learnt/protocol";
import { fixedStudyDates, studyActivityOrder } from "./scheduleStudy.ts";
/**
 * Runtime validation for the wire types in shared/src/host.ts.
 *
 * The host validates what clients send (create lesson, lesson commands,
 * WebSocket frames). Tests also validate what the host emits (events, frames,
 * snapshots, receipts) and the shared fixture, so the types and the running
 * host can't drift apart. Objects are strict: unknown keys are rejected.
 */
import {
  LABEL_MAX,
  NOTEBOOK_BLOCK_LIMIT,
  NOTEBOOK_DIAGRAM_OBJECT_LIMIT,
  NOTEBOOK_PAGE_LIMIT,
  NOTEBOOK_PASSAGE_LIMIT,
  NOTEBOOK_TITLE_LIMIT,
  OBJECT_KINDS,
  CHESS_MAX_PLIES,
  CHESS_MAX_VARIATIONS,
  tokenizeMath,
  POINTS_MAX,
  SIZE_MAX,
  WORLD_LIMIT,
  ZOOM_MAX,
  ZOOM_MIN,
  type NotebookPosition,
  type SaveViewStateRequest,
  type TutorRouting,
  type WorkAnchor,
  type SettingsCommand,
} from "@learnt/protocol";
import type {
  CancelTurnCommand,
  ComposeNotebookCommand,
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

export function str(opts: { min?: number; max?: number; nonBlank?: string } = {}): Check {
  return (v, p) => {
    if (typeof v !== "string") return `${p}: expected a string`;
    if (opts.min !== undefined && length(v) < opts.min) return `${p}: must have at least ${opts.min} character(s)`;
    if (opts.max !== undefined && length(v) > opts.max) return `${p}: must have at most ${opts.max} characters`;
    if (opts.nonBlank && !pyStrip(v)) return `${p}: ${opts.nonBlank}`;
    return null;
  };
}

export function int(opts: { min?: number; max?: number } = {}): Check {
  return (v, p) => {
    if (typeof v !== "number" || !Number.isSafeInteger(v)) return `${p}: expected an integer`;
    if (opts.min !== undefined && v < opts.min) return `${p}: must be ≥ ${opts.min}`;
    if (opts.max !== undefined && v > opts.max) return `${p}: must be ≤ ${opts.max}`;
    return null;
  };
}

/** A finite number within [min, max] (and > gt when given). */
function num(opts: { min?: number; max?: number; gt?: number } = {}): Check {
  return (v, p) => {
    if (typeof v !== "number" || !Number.isFinite(v)) return `${p}: expected a finite number`;
    if (opts.gt !== undefined && !(v > opts.gt)) return `${p}: must be > ${opts.gt}`;
    if (opts.min !== undefined && v < opts.min) return `${p}: must be ≥ ${opts.min}`;
    if (opts.max !== undefined && v > opts.max) return `${p}: must be ≤ ${opts.max}`;
    return null;
  };
}

export function pattern(re: RegExp, what: string): Check {
  return (v, p) => (typeof v === "string" && re.test(v) ? null : `${p}: expected ${what}`);
}

/** At least one key present (a patch that changes nothing is rejected). */
function nonEmpty(check: Check): Check {
  return (v, p) => check(v, p) ?? (Object.keys(v as object).length ? null : `${p}: must change at least one field`);
}

export const bool: Check = (v, p) => (typeof v === "boolean" ? null : `${p}: expected a boolean`);

export function lit(...values: unknown[]): Check {
  return (v, p) => (values.includes(v) ? null : `${p}: expected ${values.map((x) => JSON.stringify(x)).join(" or ")}`);
}

export function nullable(check: Check): Check {
  return (v, p) => (v === null ? null : check(v, p));
}

export function arr(check: Check, opts: { min?: number; max?: number } = {}): Check {
  return (v, p) => {
    if (!Array.isArray(v)) return `${p}: expected an array`;
    if (opts.min !== undefined && v.length < opts.min) return `${p}: expected at least ${opts.min} entries`;
    if (opts.max !== undefined && v.length > opts.max) return `${p}: expected at most ${opts.max} entries`;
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

export function optional(check: Check): Check {
  return Object.assign((v: unknown, p: string) => check(v, p), { [OPTIONAL]: true as const });
}

export function obj(shape: Record<string, Check>): Check {
  return (v, p) => {
    if (!isObject(v)) return `${p}: expected an object`;
    for (const key of Object.keys(v)) if (!Object.hasOwn(shape, key)) return `${p}.${key}: unexpected field`;
    for (const [key, check] of Object.entries(shape)) {
      if (!Object.hasOwn(v, key)) {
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
export function union(tag: string, variants: Record<string, Check>): Check {
  return (v, p) => {
    if (!isObject(v)) return `${p}: expected an object`;
    const t = v[tag];
    const check = typeof t === "string" && Object.hasOwn(variants, t) ? variants[t] : undefined;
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
  resetAt: optional(str()),
});

const routedModel = obj({ id: str(), label: str(), provider: str() });
const tutorRoute = obj({
  configVersion: str(),
  selectedBy: optional(lit("default", "continuation")),
  consultedAttemptId: optional(str()),
  active: routedModel,
  consultant: optional(routedModel),
  switches: arr(obj({ from: routedModel, to: routedModel, reason: lit("usage_limit", "provider_failure", "model_unavailable", "timeout", "context_overflow") })),
});
const modelChoice = obj({ modelId: str({ min: 1, max: 200 }), effort: nullable(str({ min: 1, max: 100 })) });
export const tutorRouting = obj({
  tutors: (v, p) => Array.isArray(v) && v.length <= 20 ? arr(modelChoice)(v, p) : `${p}: expected up to 20 models`,
  consultant: nullable(modelChoice),
  additionalConsultants: optional((v, p) => Array.isArray(v) && v.length <= 19 ? arr(modelChoice)(v, p) : `${p}: expected up to 19 additional consultants`),
  auto: bool,
  fallbackOnProviderFailure: bool,
  fallbackOnUsageLimit: optional(bool),
  fallbackOnUnavailable: optional(bool),
  fallbackOnTimeout: optional(bool),
  fallbackOnContextOverflow: optional(bool),
  backgroundModel: optional(nullable(str({ min: 1, max: 200 }))),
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
  route: optional(tutorRoute),
});
const attachmentSource = {
  name: str({ min: 1, max: 240, nonBlank: "Choose a name for the attachment" }),
  source: lit("web", "phone", "mac", "unknown"),
  page: optional(int({ min: 1, max: MAX_ATTACHMENT_PAGES })),
};
const attachmentList: Check = (v, p) =>
  Array.isArray(v) && v.length > 0 && v.length <= MAX_ATTACHMENT_PAGES
    ? arr(obj({ ...attachmentSource, hash: pattern(/^[a-f0-9]{64}$/, "a SHA-256 hash") }))(v, p)
    : `${p}: expected 1 to ${MAX_ATTACHMENT_PAGES} attachments`;

const questionVersionRef = obj({ questionId: str({ min: 1, max: 128 }), questionVersion: int({ min: 1 }) });
const glossaryTerm = obj({
  term: str({ max: GLOSSARY_TERM_LENGTH, nonBlank: "enter a term" }),
  definition: str({ max: GLOSSARY_EXCERPT_LENGTH, nonBlank: "enter a definition" }),
  example: str({ max: GLOSSARY_EXCERPT_LENGTH, nonBlank: "enter an example" }),
});
export function parseGlossaryTerm(value: unknown): GlossaryTerm {
  return parse(glossaryTerm, value, "glossary term");
}

/** Stable object IDs: host-made `obj_…`, or a client/tutor choice like `ring-a`. */
export const objectIdCheck = pattern(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, "an object ID (letters, digits, _ . : -; up to 128)");

export const conceptSource = union("kind", {
  message: obj({ kind: lit("message"), lessonId: objectIdCheck, messageId: objectIdCheck,
    range: optional(obj({ start: int({ min: 0 }), end: int({ min: 1 }) })) }),
  object: obj({ kind: lit("object"), lessonId: objectIdCheck, objectId: objectIdCheck, revision: int({ min: 1 }) }),
  notebook: obj({ kind: lit("notebook"), lessonId: objectIdCheck, pageId: objectIdCheck,
    blockId: objectIdCheck, revision: int({ min: 1 }) }),
  photo: obj({ kind: lit("photo"), lessonId: objectIdCheck, objectId: objectIdCheck }),
});

const message = obj({
  id: str(), lessonId: str(), turnId: str(), author, text: str(), attachments: optional(attachmentList),
  purpose: optional(lit("math_answer")), createdAt: str(), selection: optional((v, p) => selectionAttachment(v, p)),
  glossary: optional(arr(glossaryTerm, { max: GLOSSARY_TERMS_PER_REPLY })),
  freeformQuestion: optional(questionVersionRef),
  relatedLesson: optional(obj({ lessonId: str(), lessonTitle: str(), messageId: str() })),
  conceptCitation: optional(obj({ name: str(), lessonTitle: str(), quote: str(), source: conceptSource })),
  pdfCitations: optional(arr(obj({
    name: attachmentSource.name,
    hash: pattern(/^[a-f0-9]{64}$/, "a SHA-256 hash"),
    page: int({ min: 1, max: MAX_ATTACHMENT_PAGES }),
  }))),
});

export const lessonSnapshot = obj({
  schemaVersion: lit(SCHEMA_VERSION),
  lesson,
  latestSequence: int(),
  turns: arr(turn),
  messages: arr(message),
  // Lazy: canvasObject is declared with the canvas validators below.
  objects: (v, p) => arr(canvasObject)(v, p),
  notebook: optional((v, p) => arr(notebookPage)(v, p)),
  coaching: optional((v, p) => coachingState(v, p)),
  diagnostic: optional(obj({ goalId: str(), finishedAt: nullable(str()) })),
});

// ---------------------------------------------------------------- commands

const commandId = str({ min: 1, max: 128 });

/** A client's own ID for per-client view state: drafts and reading position here, canvas view state in S07 (same rule). */
export const CLIENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export const clientId: Check = (v, p) => (typeof v === "string" && CLIENT_ID.test(v) ? null : `${p}: expected a client ID (letters, digits, _ -; up to 128)`);

export const MAX_MESSAGE = 20_000;
const sendMessageShape = obj({
  commandId,
  kind: lit("message.send"),
  text: str({ max: MAX_MESSAGE }),
  attachments: optional(attachmentList),
  photoAnswer: optional(obj({ questionId: objectIdCheck, questionVersion: int({ min: 1 }) })),
  freeformQuestion: optional(questionVersionRef),
  purpose: optional(lit("math_answer")),
  // Optional, outside the payload hash: the sending client's saved draft is cleared on commit.
  clientId: optional(clientId),
  draftAt: optional(int({ min: 0 })),
  coachingNoteId: optional(str({ min: 1, max: 128 })),
  selection: optional((v, p) => selectionReference(v, p)),
});

export const sendMessageCommand: Check = (v, p) => {
  const error = sendMessageShape(v, p);
  if (error) return error;
  const message = v as SendMessageCommand;
  if (message.freeformQuestion && (message.purpose || message.photoAnswer || message.coachingNoteId)) {
    return `${p}.freeformQuestion: freeform practice requires a conversational message`;
  }
  if (message.selection?.kind === "code_run" && (message.coachingNoteId || message.photoAnswer || message.purpose)) {
    return `${p}.selection: discuss a code run in a chat message`;
  }
  if (message.photoAnswer && (!message.attachments?.length || message.purpose || message.coachingNoteId)) {
    return `${p}.photoAnswer: a photo answer requires attachments and its own message`;
  }
  return pyStrip(message.text) || (!message.coachingNoteId && message.attachments?.length) ? null : `${p}.text: Message text must not be blank`;
};

export const cancelTurnCommand = obj({ commandId, kind: lit("turn.cancel"), turnId: str() });

export const retryTurnCommand = obj({ commandId, kind: lit("turn.retry"), turnId: str() });

// ---------------------------------------------------------------- canvas objects

/** Client IDs key view state: one per browser profile or app install. */
export const clientIdCheck = clientId;

const objectKind = lit(...OBJECT_KINDS);
const coord = num({ min: -WORLD_LIMIT, max: WORLD_LIMIT });
const size = num({ gt: 0, max: SIZE_MAX });
const label = str({ max: LABEL_MAX });
const revisionNo = int({ min: 1 });
const objectReference = { objectId: objectIdCheck, revision: revisionNo };
const passageReference = { messageId: objectIdCheck, start: int({ min: 0 }), end: int({ min: 1 }) };
const selectionShape = (extra: Record<string, Check>) => union("kind", {
  object: obj({ kind: lit("object"), ...objectReference, intent: optional(lit("transcribe")), ...extra }),
  passage: obj({ kind: lit("passage"), ...passageReference, ...extra }),
  code_run: obj({ kind: lit("code_run"), runId: objectIdCheck, ...extra }),
});
const selectionReference = selectionShape({});
const selectionAttachment = selectionShape({ preview: str({ max: 180 }) });
const gestureId = optional(str({ min: 1, max: 128 }));

const pathPoint = obj({ x: coord, y: coord });
const points: Check = (v, p) => {
  const err = arr(pathPoint)(v, p);
  if (err) return err;
  const n = (v as unknown[]).length;
  return n < 2 ? `${p}: must have at least 2 points` : n > POINTS_MAX ? `${p}: must have at most ${POINTS_MAX} points` : null;
};
const ref = nullable(objectIdCheck);
// Which kinds may use which optional props is checked by the host (canvas.ts), which also knows the referenced objects.
const optionalProps = { text: optional(label), points: optional(points), anchorId: optional(ref), fromId: optional(ref), toId: optional(ref) };

const assetHash = optional(pattern(/^[a-f0-9]{64}$/, "a SHA-256 hash"));
const transcription = optional(obj({
  photoRevision: revisionNo, line: int({ min: 1 }), uncertainty: optional(str({ max: 200 })), format: optional(lit("text")),
}));
const fen = str({ min: 1, max: 120 });
const chessMove = pattern(/^[a-h][1-8][a-h][1-8][qrbn]?$(?![\s\S])/, "a chess move in UCI notation");
const chessNavigate = optional(union("kind", {
  undo: obj({ kind: lit("undo") }),
  variation: obj({ kind: lit("variation"), index: int({ min: 0, max: CHESS_MAX_VARIATIONS - 1 }) }),
}));
const chessCitation = str({ min: 1, max: 240, nonBlank: "Enter the book, game or study reference" });
const chessSource = optional(union("format", {
  standard: obj({ format: lit("standard") }),
  fen: obj({ format: lit("fen"), value: fen, citation: chessCitation }),
  pgn: obj({ format: lit("pgn"), value: str({ min: 1, max: 16000 }), citation: chessCitation }),
}));
const chessPosition = optional(obj({
  startingFen: fen, fen, source: obj({ format: lit("standard", "fen", "pgn"), citation: chessCitation }),
  moves: arr(chessMove, { max: CHESS_MAX_PLIES }),
  lastMove: nullable(str({ max: 16 })), outcome: nullable(str({ max: 100 })),
  variations: optional(arr(obj({ moves: arr(chessMove, { min: 1, max: CHESS_MAX_PLIES }), lastMove: str({ min: 1, max: 16 }) }), { max: CHESS_MAX_VARIATIONS })),
}));
const chessAnalysisRequest = obj({ objectId: objectIdCheck, revision: revisionNo });
export const parseChessAnalysisRequest = (body: unknown) =>
  parse<{ objectId: string; revision: number }>(chessAnalysisRequest, body, "body");

const objectBody = obj({ kind: objectKind, x: coord, y: coord, width: size, height: size, ...optionalProps, assetHash, transcription });
const objectPatch = nonEmpty(
  obj({ x: optional(coord), y: optional(coord), width: optional(size), height: optional(size), ...optionalProps,
    chessMove: optional(nullable(chessMove)), chessNavigate }),
);

export const objectCommands = {
  "object.create": obj({ commandId, kind: lit("object.create"),
  importSource: optional(obj(attachmentSource)), chessSource, objectId: optional(objectIdCheck), object: objectBody, gestureId }),
  "object.update": obj({ commandId, kind: lit("object.update"), objectId: objectIdCheck, expectedRevision: revisionNo, patch: objectPatch, gestureId }),
  "object.label": obj({ commandId, kind: lit("object.label"), objectId: objectIdCheck, expectedRevision: revisionNo, text: label, gestureId }),
  "object.delete": obj({ commandId, kind: lit("object.delete"), objectId: objectIdCheck, expectedRevision: revisionNo, gestureId }),
  "object.restore": obj({ commandId, kind: lit("object.restore"), objectId: objectIdCheck, expectedRevision: revisionNo, gestureId }),
} satisfies Record<string, Check>;

export const historyCommands = {
  "canvas.undo": obj({ commandId, kind: lit("canvas.undo"), expectedGestureId: optional(str({ min: 1, max: 160 })) }),
  "canvas.undo_tutor": obj({
    commandId, kind: lit("canvas.undo_tutor"), gestureId: str({ min: 1, max: 160 }),
    previewToken: pattern(/^[a-f0-9]{64}$/, "expected a preview token"),
  }),
  "canvas.confirm_undo": obj({
    commandId, kind: lit("canvas.confirm_undo"), gestureId: str({ min: 1, max: 160 }),
    previewToken: pattern(/^[a-f0-9]{64}$/, "expected a preview token"),
  }),
  "canvas.redo": obj({ commandId, kind: lit("canvas.redo"), expectedGestureId: optional(str({ min: 1, max: 160 })) }),
} satisfies Record<string, Check>;

export const canvasObject = obj({
  id: str(),
  lessonId: str(),
  kind: objectKind,
  x: coord,
  y: coord,
  width: size,
  height: size,
  text: str(),
  sourceMessageId: optional(objectIdCheck),
  assetHash,
  transcription,
  chess: chessPosition,
  points: optional(points),
  anchorId: optional(nullable(str())),
  fromId: optional(nullable(str())),
  toId: optional(nullable(str())),
  revision: revisionNo,
  deleted: bool,
  author,
  createdBy: author,
  createdAt: str(),
  updatedAt: str(),
});

const revisionMeta = obj({
  revision: revisionNo,
  parentRevision: nullable(revisionNo),
  author,
  turnId: nullable(str()),
  gestureId: nullable(str()),
  historyAction: optional(lit("undo", "redo")),
  targetGestureId: optional(str()),
});

export const historyStep = obj({
  gestureId: str(),
  author,
  turnId: nullable(str()),
  action: lit("edit", "undo", "redo"),
  targetGestureId: nullable(str()),
  firstSequence: int({ min: 1 }),
  sequence: int({ min: 1 }),
  objectIds: arr(str()),
  summary: str(),
  createdAt: str(),
});

export const canvasHistory = obj({
  lessonId: str(),
  latestSequence: int(),
  steps: arr(historyStep),
  undo: nullable(historyStep),
  redo: nullable(historyStep),
});

const viewport = obj({ x: coord, y: coord, zoom: num({ min: ZOOM_MIN, max: ZOOM_MAX }) });
const split = nullable(num({ gt: 0, max: 0.999 }));

export const saveViewStateRequest = obj({
  viewport, selectedObjectId: nullable(objectIdCheck), selectedQuestionId: optional(nullable(objectIdCheck)), split,
});
export const viewState = obj({
  clientId: str(),
  lessonId: str(),
  viewport,
  selectedObjectId: nullable(str()),
  selectedQuestionId: optional(nullable(str())),
  split,
  updatedAt: str(),
});

export const staleRevisionError = obj({
  error: obj({ code: lit("stale_revision", "object_deleted", "object_not_deleted"), message: str(), current: canvasObject }),
});

// ---------------------------------------------------------------- questions and attempts (S10)

export const QUESTION_PROMPT_MAX = 4_000;
export const MARKS_MAX = 50;
const questionIdCheck = objectIdCheck;
const point = obj({ x: num(), y: num() });

const questionOptions = (v: unknown, p: string) => {
  const error = arr(str({ min: 1, max: 400, nonBlank: "A choice must not be blank" }), { min: 2, max: 12 })(v, p);
  return error ?? (new Set((v as string[]).map((option) => option.trim())).size === (v as string[]).length ? null : `${p}: choices must be distinct`);
};
export const choiceIndices = arr(int({ min: 0, max: 11 }), { min: 1, max: 12 });
const answerDraftInput: Check = (v, p) => isObject(v) && "choices" in v
  ? obj({ choices: arr(int({ min: 0, max: 11 }), { max: 12 }) })(v, p)
  : obj({ answer: str({ max: 16_000 }) })(v, p);
export const answerDraftRequest = obj({
  version: int({ min: 1 }),
  lastAttempt: int({ min: 0 }),
  input: answerDraftInput,
});
const rubric = str({ min: 1, max: QUESTION_PROMPT_MAX, nonBlank: "An evaluation rubric must not be blank" });
const ringCriteria = obj({
    kind: lit("ring_intersection"),
    ringIds: (v, p) => {
      const err = arr(objectIdCheck)(v, p);
      if (err) return err;
      const n = (v as unknown[]).length;
      return n < 2 || n > 12 ? `${p}: expected 2 to 12 rings` : new Set(v as string[]).size !== n ? `${p}: rings must be distinct` : null;
    },
    tolerance: num({ gt: 0, max: 10_000 }),
});
const choiceCriteria = (kind: "single_choice" | "multiple_choice"): Check => (v, p) => {
  const error = obj({ kind: lit(kind), options: questionOptions, key: choiceIndices })(v, p);
  if (error) return error;
  const { options, key } = v as { options: string[]; key: number[] };
  if (kind === "single_choice" && key.length !== 1) return `${p}.key: expected one correct choice`;
  return new Set(key).size !== key.length || key.some((index) => index >= options.length)
    ? `${p}.key: expected distinct indices into options` : null;
};

export const answerCriteria = union("kind", {
  ring_intersection: ringCriteria,
  numeric: obj({
    kind: lit("numeric"),
    value: num({ min: -1e12, max: 1e12 }),
    tolerance: num({ min: 0, max: 1e9 }),
    unit: optional(str({ min: 1, max: 40, nonBlank: "The unit must not be blank" })),
  }),
  true_false: obj({ kind: lit("true_false"), key: bool }),
  single_choice: choiceCriteria("single_choice"),
  multiple_choice: choiceCriteria("multiple_choice"),
  open_text: obj({ kind: lit("open_text"), rubric }),
  code: obj({ kind: lit("code"), rubric }),
});

const questionPresentation = union("kind", {
  ring_intersection: ringCriteria,
  numeric: obj({ kind: lit("numeric"), tolerance: num({ min: 0 }), unit: optional(str()), value: optional(num()) }),
  true_false: obj({ kind: lit("true_false") }),
  single_choice: obj({ kind: lit("single_choice"), options: questionOptions }),
  multiple_choice: obj({ kind: lit("multiple_choice"), options: questionOptions }),
  open_text: obj({ kind: lit("open_text") }),
  code: obj({ kind: lit("code") }),
});

/** A topic key: lowercase letters, digits and hyphens ("gps", "fractions"). */
export const topicCheck = pattern(/^[a-z0-9][a-z0-9-]{0,63}$/, "a topic (lowercase letters, digits and -; up to 64)");
export const STEP_MAX = 300;
const stepText = str({ min: 1, max: STEP_MAX, nonBlank: "The step must not be blank" });

const revisionMap: Check = (v, p) => {
  if (!isObject(v)) return `${p}: expected an object`;
  for (const [k, r] of Object.entries(v)) {
    const err = revisionNo(r, `${p}.${k}`);
    if (err) return err;
  }
  return null;
};

export const EVIDENCE_TEXT_MAX = 4_000;
export const HINTS_MAX = 8;
const skillStatus = lit("unknown", "difficulty", "with_help", "independent");
const questionSkill = obj({ id: objectIdCheck, label: str({ min: 1, max: 200, nonBlank: "Skill label must not be blank" }) });
const evidenceText = str({ min: 1, max: EVIDENCE_TEXT_MAX, nonBlank: "Say something first" });

export const evidenceInput = union("kind", {
  clarification: obj({ kind: lit("clarification"), text: evidenceText }),
  thought: obj({ kind: lit("thought"), text: evidenceText }),
  hint: obj({ kind: lit("hint") }),
  reveal: obj({ kind: lit("reveal") }),
  skip: obj({ kind: lit("skip"), reason: optional(str({ max: EVIDENCE_TEXT_MAX })) }),
  correction: obj({ kind: lit("correction"), attemptId: objectIdCheck, text: evidenceText, interpretation: skillStatus }),
});

export const questionCommands = {
  "question.open": obj({
    commandId,
    kind: lit("question.open"),
    questionId: questionIdCheck,
    prompt: str({ min: 1, max: QUESTION_PROMPT_MAX, nonBlank: "Question prompt must not be blank" }),
    criteria: answerCriteria,
    skill: optional(questionSkill),
    hints: optional((v, p) => {
      const err = arr(str({ min: 1, max: QUESTION_PROMPT_MAX, nonBlank: "A hint must not be blank" }))(v, p);
      return err ?? ((v as unknown[]).length > HINTS_MAX ? `${p}: at most ${HINTS_MAX} hints` : null);
    }),
    solution: optional(str({ min: 1, max: QUESTION_PROMPT_MAX, nonBlank: "The solution must not be blank" })),
    topic: optional(topicCheck),
    target: optional(obj({ observationId: objectIdCheck, step: stepText, freshFor: optional(objectIdCheck) })),
    followUpTo: optional(obj({ kind: lit("attempt", "evidence"), id: objectIdCheck })),
    practiceOf: optional(objectIdCheck),
  }),
  "question.record": obj({
    commandId,
    kind: lit("question.record"),
    questionId: questionIdCheck,
    questionVersion: optional(int({ min: 1 })),
    evidence: evidenceInput,
  }),
  "question.submit": obj({
    commandId,
    kind: lit("question.submit"),
    questionId: questionIdCheck,
    questionVersion: int({ min: 1 }),
    expectedRevisions: optional(revisionMap),
    answer: optional(str({ max: 16_000 })),
    choices: optional(choiceIndices),
    markIds: optional((v, p) => {
      const err = arr(objectIdCheck)(v, p);
      if (err) return err;
      const n = (v as unknown[]).length;
      return n > MARKS_MAX ? `${p}: at most ${MARKS_MAX} marks` : new Set(v as string[]).size !== n ? `${p}: marks must be distinct` : null;
    }),
  }),
} satisfies Record<string, Check>;

export const question = obj({
  id: str(),
  lessonId: str(),
  version: int({ min: 1 }),
  kind: lit("diagram_selection", "numeric", "true_false", "single_choice", "multiple_choice", "open_text", "code"),
  prompt: str(),
  criteria: questionPresentation,
  canReveal: optional(bool),
  author,
  turnId: nullable(str()),
  createdAt: str(),
  skill: obj({ id: str(), label: str() }),
  hintCount: int({ min: 0 }),
  topic: nullable(str()),
  target: nullable(obj({ observationId: str(), step: str(), freshFor: nullable(str()) })),
  practiceOf: optional(nullable(str())),
});

const answerStatus = lit("correct", "partial", "incorrect");

export const attempt = obj({
  id: str(),
  lessonId: str(),
  questionId: str(),
  questionVersion: int({ min: 1 }),
  number: int({ min: 1 }),
  selected: arr(obj({ objectId: str(), revision: revisionNo, x: num(), y: num() })),
  canvasSequence: int({ min: 0 }),
  objectRevisions: revisionMap,
  assistance: arr(
    union("kind", {
      feedback: obj({ kind: lit("feedback"), attemptId: str(), status: answerStatus }),
      hint: obj({ kind: lit("hint"), evidenceId: str(), level: int({ min: 1 }) }),
      reveal: obj({ kind: lit("reveal"), evidenceId: str() }),
      clarification: obj({ kind: lit("clarification"), evidenceId: str() }),
      coaching: obj({ kind: lit("coaching"), noteId: str() }),
    }),
  ),
  result: (v, p) =>
    isObject(v) && v.kind === "photo"
      ? obj({ kind: lit("photo"), status: lit("ungraded"), correct: lit(false),
          feedback: str(), messageId: str(), attachments: attachmentList })(v, p)
    : isObject(v) && v.kind === "numeric"
      ? obj({ kind: lit("numeric"), status: lit("correct", "incorrect"), correct: bool, given: str(), value: num(), feedback: str() })(v, p)
    : isObject(v) && v.kind === "choice"
      ? obj({ kind: lit("choice"), status: lit("correct", "incorrect"), correct: bool, choices: choiceIndices, labels: arr(str()), feedback: str() })(v, p)
    : isObject(v) && (v.kind === "open_text" || v.kind === "code")
      ? obj({ kind: lit("open_text", "code"), status: lit("ungraded"), correct: lit(false), feedback: str() })(v, p)
      : obj({
          status: answerStatus,
          correct: bool,
          expected: arr(point),
          found: int({ min: 0 }),
          extra: int({ min: 0 }),
          marks: arr(bool),
          tolerance: num({ gt: 0 }),
          feedback: str(),
        })(v, p),
  submittedAt: str(),
  offline: optional(obj({ downloadId: objectIdCheck, revealOrder: lit("never", "before", "after"), feedback: optional(str()) })),
  answer: nullable(str()),
  revisionOf: nullable(str()),
  sequence: int({ min: 1 }),
});

const evidenceBase = {
  id: str(),
  lessonId: str(),
  questionId: str(),
  questionVersion: int({ min: 1 }),
  author,
  turnId: nullable(str()),
  messageId: nullable(str()),
  sequence: int({ min: 1 }),
  createdAt: str(),
};

export const evidence = union("kind", {
  clarification: obj({ ...evidenceBase, kind: lit("clarification"), text: str() }),
  thought: obj({ ...evidenceBase, kind: lit("thought"), text: str() }),
  hint: obj({ ...evidenceBase, kind: lit("hint"), level: int({ min: 1 }), text: str() }),
  reveal: obj({ ...evidenceBase, kind: lit("reveal"), text: str() }),
  skip: obj({ ...evidenceBase, kind: lit("skip"), reason: nullable(str()) }),
  correction: obj({
    ...evidenceBase,
    kind: lit("correction"),
    attemptId: str(),
    text: str(),
    interpretation: skillStatus,
    supersedes: nullable(str()),
  }),
});

const statusBasis = obj({ status: skillStatus, attemptId: nullable(str()), correctionId: nullable(str()) });

export const lessonQuestions = obj({
  lessonId: str(),
  questions: arr(
    obj({
      question,
      attempts: arr(attempt),
      evidence: arr(evidence),
      status: statusBasis,
      draft: nullable(obj({ questionId: str(), text: str(), updatedAt: str() })),
      answerDraft: optional(answerDraftInput),
    }),
  ),
});

export const lessonSkills = obj({
  lessonId: str(),
  skills: arr(
    obj({
      skill: obj({ id: str(), label: str() }),
      status: skillStatus,
      questionIds: arr(str()),
      attemptId: nullable(str()),
      correctionId: nullable(str()),
      attempts: int({ min: 0 }),
      hints: int({ min: 0 }),
      reveals: int({ min: 0 }),
      skips: int({ min: 0 }),
    }),
  ),
});

// ---------------------------------------------------------------- observations (S12)

export const INTERPRETATION_MAX = 2_000;
export const OBSERVATION_EVIDENCE_MAX = 24;
const evidenceRef = union("kind", {
  attempt: obj({ kind: lit("attempt"), id: objectIdCheck }),
  evidence: obj({ kind: lit("evidence"), id: objectIdCheck }),
  message: obj({ kind: lit("message"), id: objectIdCheck }),
});
const interpretationText = str({ min: 1, max: INTERPRETATION_MAX, nonBlank: "Say what the evidence shows" });

const topicPace = lit("step-by-step", "steady", "faster");
const observationArgs = {
    topic: topicCheck,
    skill: questionSkill,
    questionId: optional(questionIdCheck),
    interpretation: interpretationText,
    pace: optional(topicPace),
    status: skillStatus,
    unresolvedStep: optional(stepText),
    evidence: ((v, p) => {
      const err = arr(evidenceRef)(v, p);
      if (err) return err;
      const n = (v as unknown[]).length;
      return n < 1 ? `${p}: cite at least one piece of evidence` : n > OBSERVATION_EVIDENCE_MAX ? `${p}: at most ${OBSERVATION_EVIDENCE_MAX} items` : null;
    }) as Check,
};
const correctionArgs = {
    observationId: objectIdCheck,
    said: str({ min: 1, max: EVIDENCE_TEXT_MAX, nonBlank: "Say what the tutor got wrong" }),
    interpretation: optional(interpretationText),
    status: optional(skillStatus),
    unresolvedStep: optional(nullable(stepText)),
};

export const observationCommands = {
  "observation.record": obj({ commandId, kind: lit("observation.record"), ...observationArgs }),
  "observation.correct": obj({ commandId, kind: lit("observation.correct"), ...correctionArgs }),
} satisfies Record<string, Check>;

/** Classroom tool arguments (S12): the command bodies without commandId and kind. */
export const parseTutorObservation = (v: unknown) =>
  parse<import("./observations.ts").ObservationInput>(obj(observationArgs), v, "args");
export const parseTutorCorrection = (v: unknown) =>
  parse<import("./observations.ts").CorrectionInput>(obj(correctionArgs), v, "args");

export const observation = obj({
  id: str(),
  lessonId: str(),
  kind: lit("observation", "correction"),
  topic: str(),
  skill: obj({ id: str(), label: str() }),
  questionId: nullable(str()),
  interpretation: str(),
  pace: optional(topicPace),
  status: skillStatus,
  unresolvedStep: nullable(str()),
  evidence: arr(union("kind", {
    attempt: obj({ kind: lit("attempt"), id: str() }),
    evidence: obj({ kind: lit("evidence"), id: str() }),
    message: obj({ kind: lit("message"), id: str() }),
  })),
  said: nullable(str()),
  author,
  turnId: nullable(str()),
  messageId: nullable(str()),
  supersedes: nullable(str()),
  sequence: int({ min: 1 }),
  createdAt: str(),
});

export const lessonObservations = obj({
  lessonId: str(),
  topics: arr(str()),
  observations: arr(
    obj({
      current: observation,
      settingsEdited: optional(bool),
      history: arr(observation),
      local: bool,
      lessonTitle: str(),
      evidence: arr(
        obj({
          ref: obj({ kind: lit("attempt", "evidence", "message"), id: str() }),
          lessonId: str(),
          summary: str(),
          attempt: optional(attempt),
          evidence: optional(evidence),
          message: optional(message),
        }),
      ),
      exchanges: arr(obj({ turnId: str(), learner: nullable(message), tutor: nullable(message) })),
      exercises: arr(obj({ questionId: str(), turnId: nullable(str()), prompt: str() })),
    }),
  ),
});

// ---------------------------------------------------------------- question bank (S13)

export const CARD_REASON_MAX = 500;
export const CARD_NOTE_MAX = 2_000;
const cardReason = str({ min: 1, max: CARD_REASON_MAX, nonBlank: "Say why it is worth revisiting" });

export const bankCommands = {
  "card.save": obj({ commandId, kind: lit("card.save"), questionId: questionIdCheck, reason: optional(cardReason) }),
  "card.practice": obj({ commandId, kind: lit("card.practice"), cardId: objectIdCheck }),
} satisfies Record<string, Check>;

/** The save_to_bank classroom tool's arguments. */
export const tutorSaveArgs = obj({
  questionId: questionIdCheck,
  reason: cardReason,
  note: optional(str({ min: 1, max: CARD_NOTE_MAX, nonBlank: "The correction must not be blank" })),
});
export const parseTutorSave = (v: unknown) => parse<{ questionId: string; reason: string; note?: string }>(tutorSaveArgs, v, "args");

export const bankCard = obj({
  id: str(),
  lessonId: str(),
  questionId: str(),
  questionVersion: int({ min: 1 }),
  savedBy: author,
  turnId: nullable(str()),
  messageId: nullable(str()),
  reason: nullable(str()),
  note: nullable(str()),
  sequence: int({ min: 1 }),
  createdAt: str(),
});

const bankEntryShape = {
  card: bankCard,
  lessonTitle: str(),
  goalTitles: optional(arr(str())),
  question,
  firstAttempt: nullable(attempt),
  attempts: int({ min: 0 }),
  hints: int({ min: 0 }),
  status: statusBasis,
  correction: nullable(obj({ text: str(), messageId: nullable(str()), turnId: nullable(str()), createdAt: str() })),
  exchange: obj({ turnId: nullable(str()), messageId: nullable(str()) }),
  practice: arr(obj({ question, attempts: arr(attempt), status: statusBasis })),
};

export const questionBank = obj({ cards: arr(obj(bankEntryShape)) });
export const cardRevisit = obj({ ...bankEntryShape, canvasSequence: int({ min: 0 }), objects: arr(canvasObject), messages: arr(message) });

// ---------------------------------------------------------------- library search (S14)

const searchLocation = union("kind", {
  lesson: obj({ kind: lit("lesson"), lessonId: str() }),
  message: obj({ kind: lit("message"), lessonId: str(), messageId: str(),
    attachment: optional(obj({ hash: pattern(/^[a-f0-9]{64}$/, "a SHA-256 hash"), page: int({ min: 0, max: MAX_ATTACHMENT_PAGES }) })),
  }),
  question: obj({ kind: lit("question"), lessonId: str(), questionId: str(), version: int({ min: 1 }), messageId: nullable(str()) }),
  object: obj({ kind: lit("object"), lessonId: str(), objectId: str(), revision: optional(revisionNo) }),
  notebook: obj({ kind: lit("notebook"), lessonId: str(), pageId: str(), blockId: optional(str()), passageRevision: optional(revisionNo) }),
  card: obj({ kind: lit("card"), lessonId: str(), cardId: str(), questionVersion: int({ min: 1 }) }),
});

export const searchResponse = obj({
  query: str({ min: 1 }),
  filter: lit("all", "lessons", "diagrams", "cards"),
  results: arr(obj({
    key: str(),
    kind: lit("lesson", "message", "question", "diagram", "card", "notebook", "asset"),
    title: str(),
    snippet: str(),
    lessonId: str(),
    lessonTitle: str(),
    location: searchLocation,
    equation: optional(obj({ latex: str(), display: bool })),
    preview: optional(obj({ focusId: str(), objects: arr(canvasObject) })),
  })),
});

export const QUESTION_DRAFT_MAX = EVIDENCE_TEXT_MAX;
export const saveDraftRequest = obj({ text: str({ max: QUESTION_DRAFT_MAX }) });

// ---------------------------------------------------------------- editable notebook

const boundedArray = (check: Check, min: number, max: number): Check => (v, p) =>
  arr(check)(v, p) ?? ((v as unknown[]).length < min || (v as unknown[]).length > max ? `${p}: expected ${min} to ${max} entries` : null);

const notebookTitle = str({ max: NOTEBOOK_TITLE_LIMIT, nonBlank: "Page title must not be blank" });
const notebookPassage = str({ max: NOTEBOOK_PASSAGE_LIMIT });
const notebookSource = obj({ turnId: objectIdCheck, messageId: objectIdCheck, canvasSequence: int({ min: 1 }) });
const notebookObjectIds = boundedArray(objectIdCheck, 1, NOTEBOOK_DIAGRAM_OBJECT_LIMIT);
const notebookBlocks = (meta: Record<string, Check>) => boundedArray(union("kind", {
  passage: obj({ id: objectIdCheck, kind: lit("passage"), text: notebookPassage, ...meta }),
  diagram: obj({ id: objectIdCheck, kind: lit("diagram"), objectIds: notebookObjectIds, ...meta }),
}), 0, NOTEBOOK_BLOCK_LIMIT);
const notebookPageIds = boundedArray(objectIdCheck, 1, NOTEBOOK_PAGE_LIMIT);
const notebookAttribution = { author, createdBy: author, source: nullable(notebookSource) };

export const notebookPage = obj({
  id: objectIdCheck, title: notebookTitle, blocks: notebookBlocks(notebookAttribution), revision: revisionNo,
  updatedAt: str(), ...notebookAttribution,
});
export const notebookPosition = obj({ pageId: objectIdCheck, scrollTop: int({ min: 0 }) });

const composeNotebookFields = {
  pageId: objectIdCheck, expectedRevision: optional(revisionNo), title: optional(notebookTitle),
  blocks: optional(notebookBlocks({})),
};
const notebookCommands = {
  "notebook.compose": obj({ commandId, kind: lit("notebook.compose"), ...composeNotebookFields }),
  "notebook.reorder": obj({ commandId, kind: lit("notebook.reorder"), pageId: objectIdCheck, direction: lit(-1, 1), expectedOrder: notebookPageIds }),
  "notebook.undo": obj({ commandId, kind: lit("notebook.undo"), pageId: objectIdCheck, expectedRevision: revisionNo }),
};

const workMode = lit("writing", "code");
const coachIssue = pattern(/^[a-z0-9][a-z0-9-]{0,63}$/, "a short lowercase issue key");
const coachMessage = str({ max: 400, nonBlank: "Enter a comment" });
const workAnchor = obj({
  objectId: objectIdCheck, revision: revisionNo, start: int({ min: 0 }), end: int({ min: 1 }),
  quote: str({ min: 1, max: LABEL_MAX }), line: int({ min: 1 }),
});
const coachNote = obj({ id: objectIdCheck, kind: lit("nudge", "pause"), issue: coachIssue, message: coachMessage, anchor: workAnchor });
const workQuestion = obj({ id: objectIdCheck, version: revisionNo });
const coachingState = obj({
  objectId: objectIdCheck, mode: workMode, objective: str({ min: 1, max: 160 }),
  watching: bool, allowPause: bool, requiresPrediction: optional(bool), question: optional(workQuestion), note: nullable(coachNote),
  edit: nullable(obj({ id: objectIdCheck, issue: coachIssue, message: coachMessage, anchor: workAnchor, revision: revisionNo, replacement: str({ min: 1, max: 60 }) })),
});
const coachingCommands = {
  "coaching.start": obj({
    commandId, kind: lit("coaching.start"), mode: workMode, objective: str({ max: 160, nonBlank: "Enter a learning objective" }),
    allowPause: bool, requiresPrediction: optional(bool), question: optional(workQuestion),
  }),
  "coaching.watch": obj({ commandId, kind: lit("coaching.watch"), watching: bool, allowPause: bool }),
  "coaching.edit": obj({ commandId, kind: lit("coaching.edit"), expectedRevision: revisionNo, text: label }),
  "coaching.keep_going": obj({ commandId, kind: lit("coaching.keep_going"), noteId: objectIdCheck }),
  "coaching.dismiss": obj({ commandId, kind: lit("coaching.dismiss"), noteId: objectIdCheck }),
  "coaching.undo": obj({ commandId, kind: lit("coaching.undo"), editId: objectIdCheck, expectedRevision: revisionNo }),
};

const coachingDecision = obj({
  kind: lit("nudge", "pause", "edit"), issue: coachIssue, message: coachMessage,
  quote: str({ max: LABEL_MAX, nonBlank: "Quote the exact passage" }),
  start: optional(int({ min: 0 })), replacement: optional(str({ min: 1, max: 60 })),
});

export interface CoachingDecision {
  kind: "nudge" | "pause" | "edit";
  issue: string;
  message: string;
  quote: WorkAnchor["quote"];
  start?: number;
  replacement?: string;
}

export const parseCoachingDecision = (value: unknown) => parse<CoachingDecision>(coachingDecision, value, "args");

export const lessonCommand = union("kind", {
  "message.send": sendMessageCommand,
  "turn.cancel": cancelTurnCommand,
  "turn.retry": retryTurnCommand,
  "asset.place": obj({ commandId, kind: lit("asset.place"), page: attachmentSource.page, hash: pattern(/^[a-f0-9]{64}$/, "a SHA-256 hash"), x: coord, y: coord }),
  "canvas.keep_reply": obj({
    commandId, kind: lit("canvas.keep_reply"), messageId: objectIdCheck, x: coord, y: coord, reuseExisting: optional(lit(true)),
  }),
  "study.change_decide": obj({ commandId, kind: lit("study.change_decide"), proposalId: objectIdCheck, decision: lit("accept", "dismiss") }),
  ...objectCommands,
  ...historyCommands,
  ...questionCommands,
  ...observationCommands,
  ...bankCommands,
  ...notebookCommands,
  ...coachingCommands,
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

const exploration = obj({
  lessonId: str(), parentId: str(), title: str(), anchor: message, canvasSequence: int({ min: 1 }), saved: lit(true, false),
  offeredByTutor: optional(lit(true)),
});

export const lessonEvent = union("type", {
  "lesson.created": event("lesson.created", obj({ lesson })),
  "message.committed": event("message.committed", obj({ message })),
  "turn.started": event("turn.started", obj({ turn })),
  "turn.routed": event("turn.routed", obj({ turn, resetPreview: bool })),
  "turn.completed": event("turn.completed", obj({ turn, message })),
  "turn.interrupted": event("turn.interrupted", obj({ turn, reason: str() })),
  "turn.failed": event("turn.failed", obj({ turn, error: errorBody })),
  "canvas.focus": event("canvas.focus", obj({ ...objectReference, turnId: str() })),
  "canvas.highlight": event("canvas.highlight", obj({ ...objectReference, turnId: str() })),
  "object.created": event("object.created", obj({ object: canvasObject, revision: revisionMeta, requestWiderCanvas: optional(lit(true)) })),
  "object.updated": event("object.updated", obj({ object: canvasObject, revision: revisionMeta, requestWiderCanvas: optional(lit(true)) })),
  "object.deleted": event("object.deleted", obj({ object: canvasObject, revision: revisionMeta })),
  "object.restored": event("object.restored", obj({ object: canvasObject, revision: revisionMeta, requestWiderCanvas: optional(lit(true)) })),
  "question.opened": event("question.opened", obj({ question })),
  "attempt.submitted": event("attempt.submitted", obj({ attempt })),
  "attempt.feedback": event("attempt.feedback", obj({ attemptId: objectIdCheck, feedback: str() })),
  "evidence.recorded": event("evidence.recorded", obj({ evidence })),
  "observation.recorded": event("observation.recorded", obj({ observation })),
  "exploration.origin": event("exploration.origin", exploration),
  "exploration.changed": event("exploration.changed", exploration),
  "exploration.suggested": event("exploration.suggested", obj({ messageId: str(), topic: str() })),
  "study.changed": event("study.changed", obj({ revision: int({ min: 1 }),
    change: lit("created", "research", "proposed", "edited", "archived", "started", "rescheduled", "diagnostic_finished") })),
  "study.diagnostic_finished": event("study.diagnostic_finished", obj({ goalId: objectIdCheck, finishedAt: str() })),
  "study.change_proposal": event("study.change_proposal", obj({
    id: objectIdCheck, messageId: str(), goalId: str(), goalTitle: str(), revision: int({ min: 1 }),
    activityId: str(), fromMinutes: int({ min: 1 }), toMinutes: int({ min: 1 }),
    schedule: arr(obj({ activityId: str(), title: str(), from: nullable(str()), to: nullable(str()) }), { min: 1, max: 16 }),
    status: lit("pending", "applied", "dismissed", "stale"),
  })),
  "card.saved": event("card.saved", obj({ card: bankCard })),
  "notebook.page_changed": event("notebook.page_changed", obj({ pageId: objectIdCheck, page: nullable(notebookPage) })),
  "notebook.reordered": event("notebook.reordered", obj({ pageIds: notebookPageIds })),
  "coaching.changed": event("coaching.changed", obj({
    coaching: coachingState,
    draft: optional(canvasObject),
    reply: optional(obj({ note: coachNote, messageId: objectIdCheck, text: str({ min: 1, max: MAX_MESSAGE }) })),
  })),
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

export function parse<T>(check: Check, value: unknown, name: string): T {
  const err = check(value, name);
  if (err) throw new InvalidPayload(err);
  return value as T;
}

export const parseCreateLesson = (v: unknown) => parse<CreateLessonRequest>(createLessonRequest, v, "body");
export function parseTutorRouting(value: unknown): TutorRouting {
  return parse(tutorRouting, value, "routing");
}

const settingsFields = { commandId, expectedSequence: int({ min: 0 }) };
const promptId = pattern(/^[a-zA-Z0-9_-]{1,128}$/, "a prompt ID");
function promptString(max: number, nonBlank: string): Check {
  const validate = str({ max, nonBlank });
  return (value, path) => validate(value, path) ??
    (/[\uD800-\uDFFF]/u.test(value as string) ? `${path}: expected valid Unicode text` : null);
}

export const promptContent = {
  title: promptString(120, "Enter a prompt name"),
  text: promptString(12000, "Enter instructions"),
};
const promptFields = { id: promptId, ...promptContent };
const preferenceChecks = {
  explanation: lit("concise", "balanced", "detailed"),
  examples: lit("early", "when-useful", "after-explanation"),
  strategy: lit("adaptive", "guided-practice", "explain-first"),
  watchAlong: bool,
  hardPauses: bool,
  tutorEdits: lit("allowed", "ask-first"),
  tracking: bool,
  idleSeconds: int({ min: 10, max: 3600 }),
  focusLossSeconds: int({ min: 0, max: 60 }),
  dailyMinutes: int({ min: 0, max: 1440 }),
  weeklyMinutes: int({ min: 0, max: 10080 }),
  reminders: bool,
} satisfies Record<keyof import("@learnt/protocol").LearningPreferences, Check>;
const learningId = { ...settingsFields, id: objectIdCheck };
const learningGoal = { ...learningId, revision: int({ min: 1 }) };
const learningTopic = { ...settingsFields, topic: topicCheck };
const reviewIntervals = (v: unknown, p: string) =>
  listOf(obj({ amount: int({ min: 1, max: 365 }), unit: lit("days", "weeks", "months") }), 1, 8)(v, p);
const settingsCommands = {
  "learning.preference": union("key", Object.fromEntries(Object.entries(preferenceChecks).map(
    ([key, check]) => [key, obj({ ...settingsFields, kind: lit("learning.preference"), key: lit(key), value: nullable(check) })],
  ))),
  "learning.pace": obj({ ...learningTopic, kind: lit("learning.pace"), pace: topicPace }),
  "learning.pace_revert": obj({ ...learningTopic, kind: lit("learning.pace_revert"), evidenceId: nullable(objectIdCheck) }),
  "learning.topic_reset": obj({ ...learningTopic, kind: lit("learning.topic_reset") }),
  "learning.observation_edit": obj({ ...learningId, kind: lit("learning.observation_edit"), interpretation: interpretationText }),
  "learning.observation_revert": obj({ ...learningId, kind: lit("learning.observation_revert") }),
  "learning.lesson_archive": obj({ ...learningId, kind: lit("learning.lesson_archive"), archived: bool }),
  "learning.focus_archive": obj({ ...learningTopic, kind: lit("learning.focus_archive"), archived: bool }),
  "learning.focus_delete": obj({ ...learningTopic, kind: lit("learning.focus_delete") }),
  "learning.goal_archive": obj({ ...learningGoal, kind: lit("learning.goal_archive"), archived: bool }),
  "learning.goal_delete": obj({ ...learningGoal, kind: lit("learning.goal_delete") }),
  "learning.review_intervals": obj({ ...learningGoal, kind: lit("learning.review_intervals"), intervals: reviewIntervals }),
  "profile.set": obj({ ...settingsFields, kind: lit("profile.set"), key: lit("displayName", "timezone", "description", "availability"),
    value: nullable((v, p) => typeof v === "string" ? str({ max: 2000 })(v, p) :
      Array.isArray(v) && v.length === 7 && v.every((minutes) => Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440)
        ? null : `${p}: enter 0 to 1440 whole minutes for each day`),
  }),
  "routing.set": obj({ ...settingsFields, kind: lit("routing.set"), routing: tutorRouting }),
  "prompt.save": obj({ ...settingsFields, kind: lit("prompt.save"), ...promptFields }),
  "prompt.import": obj({ ...settingsFields, kind: lit("prompt.import"), prompts: (v, p) =>
    Array.isArray(v) && v.length >= 1 && v.length <= 100 ? arr(obj(promptFields))(v, p) : `${p}: expected 1 to 100 prompts` }),
  "prompt.revert": obj({ ...settingsFields, kind: lit("prompt.revert"), id: promptId, version: int({ min: 0 }) }),
  "prompt.default": obj({ ...settingsFields, kind: lit("prompt.default"), id: promptId }),
  "focus.set": obj({ ...settingsFields, kind: lit("focus.set"), id: str({ min: 1, max: 1000 }), promptId: nullable(promptId),
    override: str({ max: 12000 }) }),
} satisfies Record<SettingsCommand["kind"], Check>;

export function parseSettingsCommand(value: unknown): SettingsCommand {
  const kind = isObject(value) && value.kind;
  if (typeof kind !== "string" || !Object.hasOwn(settingsCommands, kind)) throw new InvalidPayload("Unknown Settings command");
  return parse(settingsCommands[kind as SettingsCommand["kind"]], value, "body");
}

export function parseLessonCommand(value: unknown): LessonCommand {
  const command = parse<LessonCommand>(lessonCommand, value, "body");
  if (command.kind === "message.send" && command.purpose === "math_answer") {
    const tokens = tokenizeMath(command.text.trim());
    if (tokens.length !== 1 || tokens[0]?.kind !== "math" || !tokens[0].latex.trim()) {
      throw new InvalidPayload("body.text: expected one equation for a math answer");
    }
  }
  return command;
}
export const parseNotebookPosition = (v: unknown) => parse<NotebookPosition>(notebookPosition, v, "body");

export const parseTutorComposition = (v: unknown, id: string) => ({
  ...parse<Omit<ComposeNotebookCommand, "kind" | "commandId">>(obj(composeNotebookFields), v, "tool"),
  kind: "notebook.compose" as const,
  commandId: id,
});

export const parseUpdateAsset = (v: unknown) => parse<{ name?: string; caption?: string }>(nonEmpty(obj({
  name: optional(attachmentSource.name),
  caption: optional(str({ max: MAX_ASSET_CAPTION })),
})), v, "body");

export const parseSaveDraft = (v: unknown) => parse<{ text: string }>(saveDraftRequest, v, "body");
export const parseSaveViewState = (v: unknown) => parse<SaveViewStateRequest>(saveViewStateRequest, v, "body");
export const parseClientFrame = (v: unknown) => parse<ClientFrame>(clientFrame, v, "frame");

export type { CancelTurnCommand, RetryTurnCommand, SendMessageCommand };

export const tutorEvidenceArgs = obj({ questionId: optional(objectIdCheck), evidence: evidenceInput });
export const parseTutorEvidence = (v: unknown) =>
  parse<{ questionId?: string; evidence: import("@learnt/protocol").EvidenceInput }>(tutorEvidenceArgs, v, "args");

export function parseTutorTarget(value: unknown): { objectId: string; expectedRevision: number } {
  return parse(obj({ objectId: objectIdCheck, expectedRevision: revisionNo }), value, "target");
}

// ---------------------------------------------------------------- study plans

const listOf = (check: Check, min: number, max: number): Check => (value, path) =>
  Array.isArray(value) && value.length >= min && value.length <= max
    ? arr(check)(value, path)
    : `${path}: expected between ${min} and ${max} entries`;

const calendarDate: Check = (value, path) => {
  if (typeof value === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) {
    const ms = Date.parse(value + "T00:00:00Z");
    if (Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value) return null;
  }
  return `${path}: enter a calendar date`;
};

const timezone: Check = (value, path) => {
  if (typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_+/-]{0,99}$/.test(value)) {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return null;
    } catch {
      // An unknown timezone can't be used to schedule local dates.
    }
  }
  return `${path}: enter a valid timezone`;
};

const boundedInt = (min: number, max: number): Check => (value, path) =>
  int({ min })(value, path) ?? (Number(value) <= max ? null : `${path}: must be at most ${max}`);

const studyTiming = {
  deadline: calendarDate,
  timezone,
  availability: listOf(boundedInt(0, 1440), 7, 7),
};
const studyText = (max: number) => str({ max, nonBlank: "enter some text" });
const activityId = pattern(/^[a-z0-9][a-z0-9-]{0,63}$/, "an activity identifier");
const studyCommand = (kind: string, fields: Record<string, Check>) => obj({ kind: lit(kind), commandId, ...fields });
const goalId = objectIdCheck;
const studyRevision = int({ min: 1 });

export const parseExplorationCommand = (value: unknown) => parse<import("@learnt/protocol").ExplorationCommand>(union("kind", {
  "exploration.start": obj({
    kind: lit("exploration.start"), commandId, messageId: objectIdCheck,
    clientId: optional(clientId), view: optional(saveViewStateRequest),
  }),
  "exploration.save": obj({ kind: lit("exploration.save"), commandId }),
}), value, "body");

export const parseExplorationTopic = (value: unknown) =>
  parse<{ topic: string }>(obj({ topic: studyText(100) }), value, "args");

const publicLink: Check = (value, path) => {
  if (typeof value === "string" && value.length <= 2048 && /^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (!url.username && !url.password) return null;
    } catch {
      // Reject malformed URLs before they are stored or rendered as links.
    }
  }
  return `${path}: enter an HTTP or HTTPS link without credentials`;
};

const studyActivity = {
  id: activityId, title: studyText(120), description: studyText(800),
  minutes: boundedInt(1, STUDY_ACTIVITY_MAX_MINUTES), skillId: objectIdCheck,
  sourceIndexes: listOf(boundedInt(0, 11), 1, 12),
  prerequisiteIds: optional(listOf(activityId, 0, 15)),
};
const studyProposal = (activity: Check) => obj({
  summary: studyText(1800),
  sources: listOf(obj({
    title: studyText(200), url: publicLink, kind: lit(...STUDY_SOURCE_KINDS),
    publishedOn: optional(calendarDate), updatedOn: optional(calendarDate), accessedOn: optional(calendarDate),
  }), 1, 12),
  activities: listOf(activity, 1, 16),
});

export function parseStudyProposal(value: unknown): StudyProposal {
  const proposal = parse<StudyProposal>(studyProposal(obj({ ...studyActivity, conceptId: optional(objectIdCheck) })), value, "args");
  const ids = new Set(["diagnostic"]);
  for (const activity of proposal.activities) {
    if (ids.has(activity.id)) throw new InvalidPayload("Use a distinct activity ID other than diagnostic.");
    ids.add(activity.id);
    if (activity.sourceIndexes.some((index) => index >= proposal.sources.length)
      || new Set(activity.sourceIndexes).size !== activity.sourceIndexes.length) {
      throw new InvalidPayload("Each activity needs distinct indexes of sources in the proposal.");
    }
  }
  ids.delete("diagnostic");
  const prior = new Set<string>();
  for (const { id, prerequisiteIds = [] } of studyActivityOrder(proposal.activities)) {
    if (new Set(prerequisiteIds).size !== prerequisiteIds.length || prerequisiteIds.some((entry) => !ids.has(entry))) {
      throw new InvalidPayload("Prerequisites must be distinct activity IDs in the same plan.");
    }
    if (prerequisiteIds.some((entry) => !prior.has(entry))) {
      throw new InvalidPayload("Study prerequisites cannot form a cycle.");
    }
    prior.add(id);
  }
  return proposal;
}

const sharedTimeline = union("kind", {
  flexible: obj({ kind: lit("flexible") }),
  fixed: obj({ kind: lit("fixed"), dates: (value, path) => {
    if (!isObject(value)) return `${path}: enter dates by activity`;
    for (const [id, date] of Object.entries(value)) {
      const err = activityId(id, path) ?? nullable(calendarDate)(date, `${path}.${id}`);
      if (err) return err;
    }
    return null;
  } }),
});
const sharedStudyFields = {
  format: lit("learnt.study-plan"),
  target: obj({ title: studyText(120), description: studyText(2400), deadline: calendarDate, timezone }),
  proposal: studyProposal(obj(studyActivity)), timeline: sharedTimeline,
  guidance: optional(str({ max: 12000, nonBlank: "enter guidance" })),
};
const sharedPrompt = obj({ title: promptFields.title, text: promptFields.text });
const milestoneIds = listOf(activityId, 0, 16);
const sharedStudyV1 = obj({ ...sharedStudyFields, version: lit(1), prompt: optional(sharedPrompt) });
const sharedStudyV2 = obj({
  ...sharedStudyFields, version: lit(2),
  prompts: listOf(sharedPrompt, 0, FOCUS_BUNDLE_PROMPT_LIMIT),
  activePrompt: optional(boundedInt(0, FOCUS_BUNDLE_PROMPT_LIMIT - 1)),
  milestoneIds,
});
const sharedStudy: Check = (value, path) => isObject(value) && value.version === 2
  ? sharedStudyV2(value, path) : sharedStudyV1(value, path);

export function parseFocusBundleSelection(value: unknown): FocusBundleSelection {
  const selection = parse<FocusBundleSelection>(obj({
    schedule: lit("flexible", "fixed"), activityIds: listOf(activityId, 1, 16), milestoneIds,
    promptIds: listOf(promptId, 0, FOCUS_BUNDLE_PROMPT_LIMIT), guidance: bool,
  }), value, "body");
  for (const ids of [selection.activityIds, selection.milestoneIds, selection.promptIds]) {
    if (new Set(ids).size !== ids.length) throw new InvalidPayload("Select each item only once.");
  }
  if (selection.milestoneIds.some((id) => !selection.activityIds.includes(id))) {
    throw new InvalidPayload("Each milestone must mark a selected lesson.");
  }
  return selection;
}

export function parseSharedStudy(value: unknown): StudyShare {
  const share = parse<StudyShare>(sharedStudy, value, "share");
  if (Buffer.byteLength(JSON.stringify(share)) > STUDY_SHARE_MAX_BYTES) {
    throw new InvalidPayload("The focus bundle exceeds 512 KB. Select fewer prompts or lessons.");
  }
  parseStudyProposal(share.proposal);
  const ids = share.proposal.activities.map(({ id }) => id);
  if (share.timeline.kind === "fixed") {
    const { dates } = share.timeline;
    if (Object.keys(dates).length !== ids.length || ids.some((id) => !Object.hasOwn(dates, id))) {
      throw new InvalidPayload("A fixed timeline needs a date or an unscheduled entry for each activity.");
    }
    const valid = fixedStudyDates(share.proposal.activities, dates);
    if (ids.some((id) => valid[id] !== dates[id])) {
      throw new InvalidPayload("A fixed timeline must schedule prerequisites before their dependent activities.");
    }
  }
  if (share.version === 2) {
    if (new Set(share.milestoneIds).size !== share.milestoneIds.length || share.milestoneIds.some((id) => !ids.includes(id))) {
      throw new InvalidPayload("Each milestone must mark a different lesson in the bundle.");
    }
    if (share.activePrompt !== undefined && share.activePrompt >= share.prompts.length) {
      throw new InvalidPayload("The active prompt must be one of the prompts in the bundle.");
    }
  }
  return share;
}

const editStudyTiming = studyCommand("study.edit", { goalId, expectedRevision: studyRevision, timing: obj(studyTiming) });
const activityDuration = { id: activityId, minutes: boundedInt(1, STUDY_ACTIVITY_MAX_MINUTES) };
const editStudyDuration = studyCommand("study.edit", {
  goalId, expectedRevision: studyRevision, activity: obj(activityDuration),
});
export const parseStudyChangeSuggestion = (value: unknown) => parse<{ id: string; minutes: number; revision: number }>(
  obj({ ...activityDuration, revision: studyRevision }), value, "args",
);

const studyCommands = union("kind", {
  "study.import": studyCommand("study.import", { share: sharedStudy, timing: optional(obj(studyTiming)) }),
  "study.create": studyCommand("study.create", { target: obj({ ...studyTiming, title: studyText(120), description: studyText(2400) }) }),
  "study.research": studyCommand("study.research", { goalId, expectedRevision: optional(studyRevision) }),
  "study.edit": (value, path) => isObject(value) && Object.hasOwn(value, "activity")
    ? editStudyDuration(value, path) : editStudyTiming(value, path),
  "study.archive": studyCommand("study.archive", { goalId, expectedRevision: studyRevision }),
  "study.review": studyCommand("study.review", { goalId, activityId, step: boundedInt(0, 7), fresh: optional(bool) }),
  "study.review_intervals": studyCommand("study.review_intervals", {
    goalId, expectedRevision: studyRevision,
    intervals: listOf(obj({ amount: boundedInt(1, 365), unit: lit("days", "weeks", "months") }), 1, 8),
  }),
  "study.reschedule": studyCommand("study.reschedule", { goalId, expectedRevision: studyRevision, activityId, date: calendarDate }),
  "study.start": studyCommand("study.start", { goalId, activityId: optional(activityId) }),
  "study.finish_diagnostic": studyCommand("study.finish_diagnostic", { goalId, lessonId: objectIdCheck }),
});

export const parseStudyTimeUpdate = (value: unknown) => parse<import("@learnt/protocol").StudyTimeUpdate>(union("kind", {
  ...Object.fromEntries(["pulse", "stop", "pause", "resume"].map((kind) =>
    [kind, obj({ kind: lit(kind), client: clientId })])),
  correct: obj({ kind: lit("correct"), client: clientId, minutes: boundedInt(0, 1_000_000), expectedRevision: int({ min: 0 }) }),
}), value, "body");

export function parseStudyCommand(value: unknown): StudyCommand {
  const command = parse<StudyCommand>(studyCommands, value, "body");
  if (command.kind === "study.import") {
    parseSharedStudy(command.share);
    if ((command.share.timeline.kind === "flexible") !== (command.timing !== undefined)) {
      throw new InvalidPayload("Provide your study timing for a flexible plan. A fixed plan uses its shared dates.");
    }
  }
  return command;
}

// Assessment definitions and run commands are separate from lesson events.
const assessmentText = str({ max: 8000, nonBlank: "enter text" });
const assessmentLabel = str({ max: 160, nonBlank: "enter a label" });
const maximum = (limit: number, check: Check): Check => (value, path) =>
  Array.isArray(value) && value.length <= limit ? arr(check)(value, path) : `${path}: expected up to ${limit} entries`;
const assessmentOptions = { options: maximum(12, assessmentLabel), key: maximum(12, int({ min: 0 })) };
const authoredPrompt = {
  prompt: assessmentText, skill: obj({ id: assessmentLabel, label: assessmentLabel }),
  hint: optional(assessmentText), solution: optional(assessmentText),
};
const writtenAssessmentCriteria = { publicCriteria: optional(assessmentText), rubric: assessmentText };
const assessmentQuestion = union("kind", {
  keep: obj({ kind: lit("keep"), index: int({ min: 0 }) }),
  bank: obj({ kind: lit("bank"), cardId: objectIdCheck }),
  single: obj({ kind: lit("single"), ...authoredPrompt, ...assessmentOptions }),
  multiple: obj({ kind: lit("multiple"), ...authoredPrompt, ...assessmentOptions }),
  text: obj({ kind: lit("text"), ...authoredPrompt, ...writtenAssessmentCriteria }),
  code: obj({ kind: lit("code"), ...authoredPrompt, ...writtenAssessmentCriteria }),
});
const assessmentAnswer: Check = (value, path) => typeof value === "string"
  ? str({ max: 8000 })(value, path)
  : maximum(32, (entry, key) => typeof entry === "number" ? int({ min: 0 })(entry, key) : obj({ x: coord, y: coord })(entry, key))(value, path);
const assessmentNote = union("kind", {
  vocabulary: obj({ kind: lit("vocabulary"), term: assessmentLabel, text: assessmentText, example: assessmentText }),
  note: obj({ kind: lit("note"), text: assessmentText }),
  feedback: obj({ kind: lit("feedback"), text: assessmentText, outcome: optional(lit(...ASSESSMENT_OUTCOMES)) }),
});
const assessmentAction = union("kind", {
  ...Object.fromEntries(["advance", "skip", "revise", "pause", "resume", "finish"].map((kind) => [kind, obj({ kind: lit(kind) })])),
  draft: obj({ kind: lit("draft"), answer: assessmentAnswer }),
  submit: obj({ kind: lit("submit"), answer: assessmentAnswer }),
  clarification: obj({ kind: lit("clarification"), text: assessmentText, index: optional(int({ min: 0 })) }),
  collaboration: obj({ kind: lit("collaboration"), text: assessmentText, index: optional(int({ min: 0 })) }),
  reveal: obj({ kind: lit("reveal"), index: int({ min: 0 }) }),
  hint: obj({ kind: lit("hint"), index: int({ min: 0 }) }),
  note: obj({ kind: lit("note"), index: int({ min: 0 }), attemptId: nullable(objectIdCheck), note: assessmentNote }),
});
const assessmentDefinition = obj({
  title: assessmentLabel, objective: assessmentText, format: lit("independent", "pair"),
  goalId: nullable(objectIdCheck), items: maximum(40, assessmentQuestion),
});
export const parseAssessmentDefinition = (value: unknown) => parse<import("@learnt/protocol").AssessmentDraft>(assessmentDefinition, value, "questionnaire");
const assessmentCommand = union("kind", {
  save: obj({
    kind: lit("save"), commandId, id: optional(objectIdCheck), expectedVersion: optional(int({ min: 1 })),
    questionnaire: assessmentDefinition,
  }),
  start: obj({ kind: lit("start"), commandId, id: objectIdCheck, version: int({ min: 1 }) }),
  act: obj({ kind: lit("act"), commandId, id: objectIdCheck, expectedRevision: int({ min: 1 }), action: assessmentAction }),
});
export const parseAssessmentCommand = (value: unknown) => parse<import("@learnt/protocol").AssessmentCommand>(assessmentCommand, value, "body");
