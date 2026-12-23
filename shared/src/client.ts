import type { ConnectionRoute, RouteCheck, RouteStatus } from "./deviceSettings.ts";
import type { LibraryData } from "./libraryData.ts";
import type { SavedChessAnalysis } from "./chess.ts";
import type { LessonDeletionPreview } from "./learningSettings.ts";
/**
 * Client-side host access shared by web and the native Mac client: the versioned HTTP API, the
 * snapshot + event-stream loop for one lesson, and retry-safe command IDs. Framework-free: no React,
 * no DOM. Each client supplies fetch/WebSocket and how it authenticates (cookie or bearer token).
 */
import {
  API_PREFIX,
  type ApiError,
  type CommandReceipt,
  type CreateLessonResult,
  type DevicesInfo,
  type PairingOffer,
  type Lesson,
  type LessonCommand,
  type LessonSnapshot,
  type ServerFrame,
  type SessionInfo,
} from "./host.ts";
import type { CodeRun, CodeRunHistory, StartCodeRun } from "./codeRuns.ts";
import type { AssessmentCommand, AssessmentLibrary, AssessmentResult, AssessmentRun } from "./assessment.ts";
import type { ExplorationCommand, ExplorationResult, LessonExplorations } from "./exploration.ts";
import type { ImageAsset, LessonAsset } from "./assets.ts";
import type { CanvasAtSequence, CanvasHistory, CanvasObject, ObjectRevision, SaveViewStateRequest, UndoPreview, ViewState } from "./canvas.ts";
import type { OPEN_TEXT_PRACTICE_V1, PracticeChoice, PracticeDownload, PracticeFeedback, PracticeUpload } from "./offlinePractice.ts";
import { LessonSync } from "./lessonSync.ts";
import type { EquationMatch, LibraryEquationMatch } from "./math.ts";
import type { AnswerInput, Attempt, LessonQuestions, Question, QuestionDraft } from "./questions.ts";
import type { NotebookPage, NotebookPassageHistory, NotebookPosition } from "./notebook.ts";
import type { LessonObservations } from "./observations.ts";
import type { CardRevisit, QuestionBank } from "./bank.ts";
import type { ConceptGraph, ConnectConcepts } from "./concepts.ts";
import type { SearchFilter, SearchResponse } from "./search.ts";
import type {
  InstalledPackSelection, InstallPackageCommand, LessonPackExportSelection, PackageEvents, PackageLibrary, PackagePreview,
  PackageReceipt, PackageSource, PackageSummary, PackActivitySelection, PackDependencyIssue, PackExportPreview, PackExportSelection,
} from "./packages.ts";
import type { PackageUninstalledEvent, UninstallCapabilityCommand } from "./packages.ts";
import type { ContinuePreview, ReadingState, ReadingUpdate } from "./reading.ts";
import type { LessonViewState } from "./reconcile.ts";
import type { FocusBundleOptions, FocusBundleSelection, SharedFocusBundle, SharedStudyPlan, StudyShare, StudySchedule, StudyCommand, StudyCommandResult, StudyLibrary, StudyPlan } from "./study.ts";
import type { EffectiveInstructions, SettingsCommand, SettingsEvent, SettingsReceipt, SettingsSnapshot } from "./settings.ts";
import type { StudyTime, StudyTimeUpdate } from "./studyTime.ts";
import type { PersonalBackupPreview, RestoredLibrary, SavedPersonalBackup } from "./personalBackup.ts";
import type { CatalogModel, Readiness, TutorRouting } from "./tutor.ts";

// ---------------------------------------------------------------- HTTP

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly current?: CanvasObject,
    readonly undoPreview?: UndoPreview,
  ) {
    super(message);
  }
}

export interface TutorInfo {
  adapter: string;
  readiness: Readiness;
  models: CatalogModel[];
  routing?: TutorRouting | null;
  routingVersion?: string | null;
}

/** Independent results from a reachable, authenticated local host. */
export interface HostDiagnostics {
  host: { reachable: true };
  database: { readable: boolean };
  provider: { ready: boolean; demo: boolean };
}

export interface HostApiOptions {
  /** Origin of the host, e.g. "http://127.0.0.1:8765"; "" for same-origin (web). */
  baseUrl?: string;
  /** Extra headers per request, e.g. the native client's Authorization. */
  headers?: () => Record<string, string>;
  /** Fetch credentials mode; web uses "same-origin" for its cookie. */
  credentials?: "omit" | "same-origin" | "include";
  fetch?: typeof fetch;
}

export type HostApi = ReturnType<typeof createHostApi>;

export function createHostApi(opts: HostApiOptions = {}) {
  const base = `${opts.baseUrl ?? ""}${API_PREFIX}`;
  const doFetch = opts.fetch ?? ((input: string, init?: RequestInit) => fetch(input, init));

  async function request(path: string, init?: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        ...(opts.credentials ? { credentials: opts.credentials } : {}),
        ...init,
        headers: { "content-type": "application/json", ...opts.headers?.(), ...(init?.headers as Record<string, string>) },
      });
    } catch {
      throw new HttpError(0, "network", "Can't reach the learnt host.");
    }
    return res;
  }

  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await request(path, init);
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as ApiError | null;
      throw new HttpError(res.status, body?.error?.code ?? "http_error", body?.error?.message ?? res.statusText,
        body?.error?.current, body?.error?.undoPreview);
    }
    try {
      return (await res.json()) as T;
    } catch {
      // The host may already have committed, even if the receipt body was cut off.
      throw new HttpError(0, "network", "Could not read the host response.");
    }
  }

  return {
    savePersonalBackup: (path: string) => call<SavedPersonalBackup>("/library/personal-backup/save", {
      method: "POST", body: JSON.stringify({ path }),
    }),
    previewPersonalBackup: (path: string) => call<{ preview: PersonalBackupPreview }>("/library/personal-backup/preview", {
      method: "POST", body: JSON.stringify({ path }),
    }),
    restorePersonalBackup: (path: string, fingerprint: string) =>
      call<{ preview: PersonalBackupPreview; dataDir: string }>("/library/personal-backup/restore", {
        method: "POST", body: JSON.stringify({ path, fingerprint }),
      }),
    restoredLibraries: () => call<{ libraries: RestoredLibrary[] }>("/library/personal-backup/restored"),
    devices: () => call<DevicesInfo>("/devices"),
    createPairing: () => call<PairingOffer>("/devices/pairing", { method: "POST" }),
    cancelPairing: () => call<{ pairing: null }>("/devices/pairing", { method: "DELETE" }),
    revokeDevice: (id: string) => call<{ id: string; revokedAt: string }>(`/devices/${encodeURIComponent(id)}`, { method: "DELETE" }),
    setConnectionRoute: (kind: ConnectionRoute, enabled: boolean) =>
      call<{ routes: RouteStatus[] }>(`/devices/routes/${kind}`, { method: "PUT", body: JSON.stringify({ enabled }) }),
    checkConnectionRoute: (kind: ConnectionRoute) => call<RouteCheck>(`/devices/routes/${kind}/check`, { method: "POST" }),
    libraryData: () => call<LibraryData>("/library/data"),
    session: (signal?: AbortSignal) => call<SessionInfo>("/session", { signal }),
    diagnostics: () => call<HostDiagnostics>("/diagnostics"),
    tutor: () => call<TutorInfo>("/tutor"),
    // Keep the open-text opt-in readable by hosts that predate single-choice downloads.
    practiceChoices: (goal: string, goalId?: string, capability?: typeof OPEN_TEXT_PRACTICE_V1, singleChoice = false, multipleChoice = false) =>
      call<{ goal: string; cards: PracticeChoice[] }>(`/practice?${new URLSearchParams({
        goal, ...(goalId ? { goalId } : {}), ...(capability ? { capability } : {}),
        ...(singleChoice ? { singleChoice: "1" } : {}), ...(multipleChoice ? { multipleChoice: "1" } : {}),
      })}`),
    practiceDownload: (goal: string, cards: { cardId: string; version: number }[], capability?: typeof OPEN_TEXT_PRACTICE_V1, singleChoice = false, multipleChoice = false) =>
      call<PracticeDownload>("/practice/downloads", { method: "POST", body: JSON.stringify({
        goal, cards, capability, ...(singleChoice && { singleChoice }), ...(multipleChoice && { multipleChoice }),
      }) }),
    practiceUpload: (upload: PracticeUpload) =>
      call<{ attemptId: string }>("/practice/attempts", { method: "POST", body: JSON.stringify(upload) }),
    practiceFeedback: (downloadId: string, attemptId: string) =>
      call<PracticeFeedback>(`/practice/attempts/${encodeURIComponent(attemptId)}/feedback`, {
        method: "POST", body: JSON.stringify({ downloadId }),
      }),
    assessments: () => call<AssessmentLibrary>("/assessments"),
    assessmentRun: (id: string) => call<AssessmentRun>(`/assessments/runs/${encodeURIComponent(id)}`),
    assessmentCommand: (command: AssessmentCommand) => call<AssessmentResult>("/assessments/commands", {
      method: "POST", body: JSON.stringify(command),
    }),
    studyLibrary: () => call<StudyLibrary>("/study"),
    studyPlan: (goalId: string) => call<StudyPlan>(`/study/${encodeURIComponent(goalId)}`),
    exportStudy: (goalId: string, schedule: StudySchedule, prompt: boolean, guidance: boolean) =>
      call<SharedStudyPlan>(`/study/${encodeURIComponent(goalId)}/export?${new URLSearchParams({
        schedule, prompt: String(prompt), guidance: String(guidance),
      })}`),
    focusBundleOptions: (goalId: string) =>
      call<FocusBundleOptions>(`/study/${encodeURIComponent(goalId)}/export/options`),
    exportFocusBundle: (goalId: string, selection: FocusBundleSelection) =>
      call<SharedFocusBundle>(`/study/${encodeURIComponent(goalId)}/export`, {
        method: "POST", body: JSON.stringify(selection),
      }),
    previewStudy: (share: unknown) => call<StudyShare>("/study/preview", {
      method: "POST", body: JSON.stringify(share),
    }),
    studyCommand: (command: StudyCommand) => call<CommandReceipt<StudyCommandResult>>("/study/commands", {
      method: "POST",
      body: JSON.stringify(command),
    }),
    lessonDeletionPreview: (id: string) => call<LessonDeletionPreview>(`/library/data/lessons/${encodeURIComponent(id)}`),
    deleteLibraryLesson: (id: string, confirmation: string) => call<{ deleted: true }>(`/library/data/lessons/${encodeURIComponent(id)}`, {
      method: "DELETE", headers: { "if-match": `"${confirmation}"` },
    }),
    settings: () => call<SettingsSnapshot>("/settings"),
    settingsEvents: (after: number) => call<{ events: SettingsEvent[]; latestSequence: number }>(`/settings/events?after=${after}`),
    settingsCommand: (command: SettingsCommand) => call<SettingsReceipt>("/settings/commands", {
      method: "POST", body: JSON.stringify(command),
    }),
    effectiveInstructions: (lesson?: string, focus?: string) => {
      const query = [lesson && `lesson=${encodeURIComponent(lesson)}`, focus && `focus=${encodeURIComponent(focus)}`].filter(Boolean);
      return call<EffectiveInstructions>(`/settings/instructions?${query.join("&")}`);
    },
    signOut: () => call<{ ok: true }>("/session/sign-out", { method: "POST" }),
    saveTutorRouting: (routing: TutorRouting) => call<{ routing: TutorRouting | null; routingVersion: string | null }>("/tutor/routing", {
      method: "PUT",
      body: JSON.stringify(routing),
    }),
    codeRuns: (id: string, before?: number) =>
      call<CodeRunHistory>(`/lessons/${encodeURIComponent(id)}/code-runs${before === undefined ? "" : `?before=${before}`}`),
    startCodeRun: (id: string, command: StartCodeRun) => call<CodeRun>(`/lessons/${encodeURIComponent(id)}/code-runs`, {
      method: "POST", body: JSON.stringify(command),
    }),
    cancelCodeRun: (id: string, runId: string) =>
      call<CodeRun>(`/lessons/${encodeURIComponent(id)}/code-runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" }),
    explorations: (id: string) => call<LessonExplorations>(`/lessons/${encodeURIComponent(id)}/explorations`),
    explorationCommand: (id: string, command: ExplorationCommand) =>
      call<CommandReceipt<ExplorationResult>>(`/lessons/${encodeURIComponent(id)}/explorations`, {
        method: "POST", body: JSON.stringify(command),
      }),
    lessons: () => call<{ lessons: Lesson[] }>("/lessons"),
    catalog: () => call<{ packages: PackageSummary[] }>("/catalog"),
    previewPackage: (source: PackageSource) =>
      call<PackagePreview>("/catalog/preview", { method: "POST", body: JSON.stringify(source) }),
    installPackage: (command: InstallPackageCommand) =>
      call<PackageReceipt>("/catalog/install", { method: "POST", body: JSON.stringify(command) }),
    chessAnalyses: (lessonId: string, objectId: string) =>
      call<{ analyses: SavedChessAnalysis[]; capabilityAvailable: boolean }>(`/lessons/${encodeURIComponent(lessonId)}/chess-analysis?objectId=${encodeURIComponent(objectId)}`),
    analyzeChess: (lessonId: string, objectId: string, revision: number) =>
      call<SavedChessAnalysis>(`/lessons/${encodeURIComponent(lessonId)}/chess-analysis`, {
        method: "POST", body: JSON.stringify({ objectId, revision }),
      }),
    installedPackages: () => call<PackageLibrary>("/library/packages"),
    installedPackDependencyIssues: (selection: InstalledPackSelection) =>
      call<{ issues: PackDependencyIssue[] }>("/library/packages/dependency-issues", { method: "POST", body: JSON.stringify(selection) }),
    uninstallCapability: (command: UninstallCapabilityCommand) =>
      call<PackageUninstalledEvent>("/library/packages/uninstall", { method: "POST", body: JSON.stringify(command) }),
    previewPackExport: (selection: PackExportSelection) =>
      call<PackExportPreview>("/library/packages/export-preview", { method: "POST", body: JSON.stringify(selection) }),
    previewLessonPackExport: (lessonId: string, selection: LessonPackExportSelection) =>
      call<PackExportPreview>(`/lessons/${encodeURIComponent(lessonId)}/pack-export-preview`, { method: "POST", body: JSON.stringify(selection) }),
    openPackActivity: (selection: PackActivitySelection) =>
      call<{ lessonId: string }>("/library/packages/open-activity", { method: "POST", body: JSON.stringify(selection) }),
    packageEvents: (after: number) => call<PackageEvents>(`/library/package-events?after=${after}`),
    createLesson: (title: string, commandId = newCommandId()) =>
      call<CommandReceipt<CreateLessonResult>>("/lessons", {
        method: "POST",
        body: JSON.stringify({ commandId, title }),
      }),
    continuePreview: (client: string) => call<ContinuePreview>(`/continue?client=${encodeURIComponent(client)}`),
    reading: (lessonId: string, client: string) =>
      call<ReadingState>(`/lessons/${encodeURIComponent(lessonId)}/reading?client=${encodeURIComponent(client)}`),
    /** keepalive lets the save finish while a browser tab closes. */
    saveReading: async (lessonId: string, update: ReadingUpdate, saveOpts: { keepalive?: boolean } = {}) => {
      const put = (body: ReadingUpdate) => call<ReadingState>(`/lessons/${encodeURIComponent(lessonId)}/reading`, {
        method: "PUT", body: JSON.stringify(body), keepalive: saveOpts.keepalive ?? false,
      });
      try {
        return await put(update);
      } catch (err) {
        if (!(err instanceof HttpError && err.status === 400 && err.message === "body.draftSelection: unexpected field")) throw err;
        const { draftSelection, ...legacy } = update;
        return put(legacy);
      }
    },
    studyTime: (lessonId: string, client: string) =>
      call<StudyTime>(`/lessons/${encodeURIComponent(lessonId)}/study-time?client=${encodeURIComponent(client)}`),
    updateStudyTime: (lessonId: string, update: StudyTimeUpdate) =>
      call<StudyTime>(`/lessons/${encodeURIComponent(lessonId)}/study-time`, {
        method: "PUT", body: JSON.stringify(update), keepalive: update.kind === "stop",
      }),
    uploadImage: (file: Blob) =>
      call<ImageAsset>("/assets", {
        method: "POST", body: file, headers: { "content-type": file.type || "application/octet-stream" },
      }),
    lessonAssets: (lessonId: string) =>
      call<{ assets: LessonAsset[] }>(`/lessons/${encodeURIComponent(lessonId)}/assets`),
    renameAsset: (lessonId: string, hash: string, name: string, page = 0) =>
      call<{ renamed: true }>(`/lessons/${encodeURIComponent(lessonId)}/assets/${encodeURIComponent(hash)}?page=${page}`, {
        method: "PATCH", body: JSON.stringify({ name }),
      }),
    captionAsset: (lessonId: string, hash: string, caption: string, page = 0) =>
      call<{ caption: string }>(`/lessons/${encodeURIComponent(lessonId)}/assets/${encodeURIComponent(hash)}?page=${page}`, {
        method: "PATCH", body: JSON.stringify({ caption }),
      }),
    deleteAsset: (lessonId: string, hash: string, confirmation: string, page = 0) =>
      call<{ deleted: true }>(`/lessons/${encodeURIComponent(lessonId)}/assets/${encodeURIComponent(hash)}?page=${page}&confirmation=${encodeURIComponent(confirmation)}`, {
        method: "DELETE",
      }),
    libraryEquations: (query: string) =>
      call<{ matches: LibraryEquationMatch[] }>("/equations?q=" + encodeURIComponent(query)),
    concepts: (lessonId?: string) => call<ConceptGraph>(lessonId ? `/concepts?lesson=${encodeURIComponent(lessonId)}` : "/concepts"),
    connectConcepts: (command: ConnectConcepts) => call<CommandReceipt<{ connectionId: string | null }>>("/concepts/connect", {
      method: "POST",
      body: JSON.stringify(command),
    }),
    /** S14: search the library by words, a remembered description or an equation. */
    search: (query: string, filter: SearchFilter = "all") =>
      call<SearchResponse>(`/search?q=${encodeURIComponent(query)}&filter=${encodeURIComponent(filter)}`),
    equations: (lessonId: string, query: string) =>
      call<{ matches: EquationMatch[] }>(`/lessons/${encodeURIComponent(lessonId)}/equations?q=${encodeURIComponent(query)}`),
    questions: (lessonId: string) => call<LessonQuestions>(`/lessons/${encodeURIComponent(lessonId)}/questions`),
    saveAnswerDraft: (lessonId: string, questionId: string, version: number, lastAttempt: number, input: AnswerInput) =>
      call<void>(`/lessons/${encodeURIComponent(lessonId)}/questions/${encodeURIComponent(questionId)}/answer-draft`,
        { method: "PUT", body: JSON.stringify({ version, lastAttempt, input }) }),
    saveQuestionDraft: (lessonId: string, questionId: string, text: string) =>
      call<{ draft: QuestionDraft | null }>(
        `/lessons/${encodeURIComponent(lessonId)}/questions/${encodeURIComponent(questionId)}/draft`,
        { method: "PUT", body: JSON.stringify({ text }) },
      ),
    attempt: (lessonId: string, attemptId: string) =>
      call<{ attempt: Attempt; question: Question; objects: CanvasObject[] }>(
        `/lessons/${encodeURIComponent(lessonId)}/attempts/${encodeURIComponent(attemptId)}`,
      ),
    objectRevisions: (lessonId: string, objectId: string) =>
      call<{ revisions: ObjectRevision[] }>(`/lessons/${encodeURIComponent(lessonId)}/objects/${encodeURIComponent(objectId)}/revisions`),
    snapshot: (lessonId: string) => call<LessonSnapshot>(`/lessons/${encodeURIComponent(lessonId)}/snapshot`),
    lessonStatus: async (lessonId: string, signal: AbortSignal) =>
      (await request(`/lessons/${encodeURIComponent(lessonId)}/snapshot`, { method: "HEAD", signal })).status,
    canvasHistory: (lessonId: string) => call<CanvasHistory>(`/lessons/${encodeURIComponent(lessonId)}/history`),
    canvasAt: (lessonId: string, sequence: number) =>
      call<CanvasAtSequence>(`/lessons/${encodeURIComponent(lessonId)}/canvas?atSequence=${sequence}`),
    canvasView: (lessonId: string, clientId: string, resume?: string) =>
      call<{ view: ViewState | null }>(
        `/lessons/${encodeURIComponent(lessonId)}/views/${encodeURIComponent(clientId)}` +
        (resume === undefined ? "" : `?resume=${encodeURIComponent(resume)}`),
      ),
    saveCanvasView: (lessonId: string, clientId: string, view: SaveViewStateRequest) =>
      call<{ view: ViewState }>(`/lessons/${encodeURIComponent(lessonId)}/views/${encodeURIComponent(clientId)}`, {
        method: "PUT",
        body: JSON.stringify(view),
      }),
    /** S12: this lesson's observations and those retrieved for it, with their evidence and exchanges. */
    observations: (lessonId: string) => call<LessonObservations>(`/lessons/${encodeURIComponent(lessonId)}/observations`),
    /** S13: every saved card in the library, newest first. */
    bank: () => call<QuestionBank>("/bank"),
    /** S13: this lesson's saved cards. */
    lessonCards: (lessonId: string) => call<QuestionBank>(`/lessons/${encodeURIComponent(lessonId)}/cards`),
    /** S13: Revisit — a card with the diagram frozen as it was answered. */
    revisitCard: (lessonId: string, cardId: string) =>
      call<CardRevisit>(`/lessons/${encodeURIComponent(lessonId)}/cards/${encodeURIComponent(cardId)}`),
    notebookRevision: (lessonId: string, pageId: string, revision: number) =>
      call<{ page: NotebookPage }>(`/lessons/${encodeURIComponent(lessonId)}/notebook/pages/${encodeURIComponent(pageId)}/revisions/${revision}`),
    notebookPassageHistory: (lessonId: string, pageId: string, blockId: string, revision: number, beforeRevision: number, signal?: AbortSignal) =>
      call<NotebookPassageHistory>(`/lessons/${encodeURIComponent(lessonId)}/notebook/pages/${encodeURIComponent(pageId)}/passages/${encodeURIComponent(blockId)}/history?revision=${revision}&beforeRevision=${beforeRevision}`, { signal }),
    notebookPosition: (lessonId: string, client: string) =>
      call<{ position: NotebookPosition | null }>(`/lessons/${encodeURIComponent(lessonId)}/notebook/position?client=${encodeURIComponent(client)}`),
    saveNotebookPosition: (lessonId: string, client: string, position: NotebookPosition, keepalive = false) =>
      call<{ position: NotebookPosition }>(`/lessons/${encodeURIComponent(lessonId)}/notebook/position?client=${encodeURIComponent(client)}`, {
        method: "PUT", body: JSON.stringify(position), keepalive,
      }),
    command: <R>(lessonId: string, command: LessonCommand) =>
      call<CommandReceipt<R>>(`/lessons/${encodeURIComponent(lessonId)}/commands`, {
        method: "POST",
        body: JSON.stringify(command),
      }),
  };
}

// ---------------------------------------------------------------- command IDs

/** A unique client command ID. Uses crypto.randomUUID where the runtime has it (not Hermes). */
export function newCommandId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `cmd_${c.randomUUID()}`;
  const rand = () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0");
  return `cmd_${Date.now().toString(16)}${rand()}${rand()}${rand()}`;
}

// ---------------------------------------------------------------- lesson feed

/** The subset of the WebSocket API the feed needs (browser WebSocket and React Native's both fit). */
/* eslint-disable @typescript-eslint/no-explicit-any -- handler events differ per platform; read as { data } / { code } */
export interface SocketLike {
  onopen: ((ev: any) => void) | null;
  onmessage: ((ev: any) => void) | null;
  onclose: ((ev: any) => void) | null;
  send(data: string): void;
  close(): void;
}

export type Connection = "connecting" | "live" | "reconnecting";

export interface LessonFeedState {
  state: LessonViewState | null;
  error: string | null;
  connection: Connection;
}

export interface LessonFeedOptions {
  lessonId: string;
  loadSnapshot: (lessonId: string) => Promise<LessonSnapshot>;
  openSocket: () => SocketLike;
  onChange: (feed: LessonFeedState) => void;
  /** Close code meaning "signed out"; the feed stops and reports `signedOutMessage`. */
  signedOutMessage?: string;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export const SIGNED_OUT_CLOSE = 4401;

/**
 * Snapshot + event stream for one lesson, driving LessonSync from a socket. Loads the snapshot,
 * subscribes from its sequence and applies replayed and live frames in order. A dropped socket
 * reconnects with backoff and resubscribes from the last applied sequence; a gap or reset reloads
 * the snapshot first (keeping a still-streaming preview). A failed snapshot load retries with
 * backoff, except "not found" and "signed out", which are reported. Returns a function that stops it.
 */
export function openLessonFeed(opts: LessonFeedOptions): () => void {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const lesson = new LessonSync(opts.lessonId);
  let current: LessonFeedState = { state: null, error: null, connection: "connecting" };
  let closed = false;
  let ws: SocketLike | null = null;
  let timer: unknown = null;
  let attempt = 0;

  const emit = (patch: Partial<LessonFeedState>) => {
    current = { ...current, ...patch };
    opts.onChange(current);
  };

  const later = (fn: () => void) => {
    if (closed) return;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(fn, Math.min(5000, 250 * 2 ** attempt++));
  };

  const load = () => {
    opts
      .loadSnapshot(opts.lessonId)
      .then((snap) => {
        if (closed) return;
        emit({ state: lesson.load(snap), error: null });
        connect();
      })
      .catch((err: Error & { status?: number }) => {
        if (closed) return;
        if (err.status === 401) return emit({ error: opts.signedOutMessage ?? err.message });
        if (err.status === 404) return emit({ error: err.message });
        emit({ connection: "reconnecting" });
        later(load);
      });
  };

  const connect = () => {
    if (closed) return;
    const socket = opts.openSocket();
    ws = socket;
    socket.onopen = () => {
      if (!closed && ws === socket) socket.send(JSON.stringify(lesson.subscribeFrame()));
    };
    socket.onmessage = (msg: { data: unknown }) => {
      if (closed || ws !== socket) return;
      let frame: ServerFrame;
      try {
        frame = JSON.parse(String(msg.data)) as ServerFrame;
      } catch {
        return;
      }
      if (frame.kind === "subscribed") {
        attempt = 0;
        emit({ connection: "live" });
      }
      const out = lesson.receive(frame);
      if (out.changed && out.state) emit({ state: out.state });
      if (out.reload) {
        ws = null;
        socket.close();
        load();
      }
    };
    socket.onclose = (ev: { code: number }) => {
      if (closed || ws !== socket) return;
      ws = null;
      if (ev.code === SIGNED_OUT_CLOSE) {
        emit({ error: opts.signedOutMessage ?? "Session expired — reopen learnt from its launcher." });
        return;
      }
      emit({ connection: "reconnecting" });
      later(connect);
    };
  };

  load();
  return () => {
    closed = true;
    if (timer !== null) clearTimer(timer);
    ws?.close();
  };
}
