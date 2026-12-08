import { Prose } from "./markdown/Prose";
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Image, Linking, Platform, Pressable, requireNativeComponent, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import {
  activeTurn,
  handoffLabel,
  composerHint,
  composerMode,
  errorText,
  focused as focusedObservations,
  glossaryExchanges,
  Intents,
  layoutObjects,
  mathAnswer,
  placedBounds,
  retryableTurn,
  searchLink,
  timeline,
  turnNotice,
  WORLD_LIMIT,
  whyByTurn,
  type CanvasObject,
  type CommandReceipt,
  type Question,
  type SaveCardResult,
  type DeviceAppearance,
  type LessonExplorations,
  type LessonObservations,
  type DiagramPreview,
  type SearchLocation,
  type EffectiveInstructions,
  type HttpError,
  type Observation,
  type ObjectCommandResult,
  type PackLessonMaterial,
  type QuestionVersionRef,
  type NotebookSource,
  type StudyChangeDecision,
  type StudyChangeProposal,
  type TimelineItem,
  type TranscriptAnchor,
  type CoachingNote,
  type Turn,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import { MAC_CLIENT, useLessonDraft } from './useLessonDraft';
import { Diagram } from './QuestionBankView';
import { useLessonFeed } from './useLessonFeed';
import { useTranscriptPosition } from './useTranscriptPosition';
import { StudyTimer, useStudyTimer } from './StudyTimer';
import { CanvasAppearance, conceptSourceLocation, LessonConnections } from './ConceptMapView';
import { ConnectPassages, type ConnectionPassage } from './ConnectPassages';
import { NotebookView } from './NotebookView';
import { EquationTools, type EquationEditorHandle } from './math/EquationTools';
import { MathText } from './math/MathText';
import { LessonGlossary } from './Glossary';
import { PdfCitations } from './PdfCitations';
import { PracticeHistory } from './PracticeHistory';
import { LessonEvidence } from './LessonEvidence';

const MESSAGE_LIMIT = 20_000;
type LessonStyles = ReturnType<typeof makeStyles>;

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function Action({ label, onPress, disabled, styles, link, expanded }: { label: string; onPress: () => void; disabled?: boolean; styles: LessonStyles; link?: boolean; expanded?: boolean }) {
  return <Pressable accessibilityRole={link ? 'link' : 'button'} accessibilityState={{ disabled, expanded }} onPress={onPress} disabled={disabled}
    style={({ pressed }) => [styles.action, pressed && styles.actionPressed, disabled && styles.buttonDisabled]}>
    <Text style={styles.retry}>{label}</Text>
  </Pressable>;
}

function PackActivity({ material, imageSource, styles }: {
  material: PackLessonMaterial; imageSource: HostConnection['imageSource']; styles: LessonStyles;
}) {
  const [explanationOpen, setExplanationOpen] = useState(false);
  const { activity, packTitle, packAuthor, assets, sources } = material;
  return <View style={styles.packActivity} testID="pack-activity">
    <Text accessibilityRole="header" style={styles.body}>Pack activity</Text>
    <Text style={styles.meta}>{packTitle} · {packAuthor}</Text>
    <Text style={styles.body}>{activity.prompt}</Text>
    {activity.diagram && <Text accessibilityRole="image" accessibilityLabel={activity.diagram.description}
      style={[styles.body, styles.packDiagram]}>{activity.diagram.rows.join('\n')}</Text>}
    {activity.position && <Text style={styles.meta}>Position · {activity.position.value}</Text>}
    {assets?.map((asset) => <View key={asset.id} style={styles.attachment}>
      <Text style={styles.body}>{asset.title}</Text>
      <Image source={imageSource(asset.hash)} style={styles.photo} resizeMode="contain" accessibilityLabel={asset.title} />
      {asset.caption && <Text style={styles.meta}>{asset.caption}</Text>}
    </View>)}
    <Action styles={styles} label={explanationOpen ? 'Hide explanation' : 'Show explanation'} expanded={explanationOpen}
      onPress={() => setExplanationOpen(!explanationOpen)} />
    {explanationOpen && <Text style={styles.body}>{activity.explanation}</Text>}
    {sources.map((source) => <Text key={source.id} style={styles.meta}>
      {[source.title, source.author, source.license].filter(Boolean).join(' · ')}
    </Text>)}
  </View>;
}

function StudyChange({ conn, lessonId, proposal, onStudy, styles }: {
  conn: HostConnection; lessonId: string; proposal: StudyChangeProposal;
  onStudy: (goalId: string) => void; styles: LessonStyles;
}) {
  const intent = useRef(new Intents()).current;
  const [request, setRequest] = useState<RetryState>({ busy: false, error: null });
  const [receipt, setReceipt] = useState<StudyChangeProposal['status']>();
  const status = proposal.status === 'pending' ? receipt ?? proposal.status : proposal.status;
  const activity = proposal.schedule.find(({ activityId }) => activityId === proposal.activityId);

  const decide = async (decision: StudyChangeDecision['decision']) => {
    if (status !== 'pending' || intent.busy('accept') || intent.busy('dismiss')) return;
    setRequest({ busy: true, error: null });
    try {
      await intent.once(decision, async (commandId) => {
        const { result } = await conn.api.command<{ status: StudyChangeProposal['status'] }>(lessonId, {
          kind: 'study.change_decide', commandId, proposalId: proposal.id, decision,
        });
        setReceipt(result.status);
      });
      setRequest({ busy: false, error: null });
    } catch (error) {
      setRequest({ busy: false, error: errorText(error) });
    }
  };

  if (status === 'dismissed') return null;
  if (status === 'applied' || status === 'stale') {
    const applied = status === 'applied';
    return <View style={styles.studyChange}>
      <Text style={styles.statusTitle} accessibilityLiveRegion="polite">
        {applied ? 'Plan change applied.' : 'The schedule preview is out of date.'}
      </Text>
      <Action styles={styles} link label={applied ? 'Open study plan' : 'Review current plan'} onPress={() => onStudy(proposal.goalId)} />
    </View>;
  }
  if (!activity) return null;

  return <View style={styles.studyChange} testID="study-change-proposal">
    <Text style={styles.statusTitle} accessibilityRole="header">Proposed plan change</Text>
    <Text style={styles.body}>{`Goal · ${proposal.goalTitle}`}</Text>
    <Text style={styles.body}>{`${activity.title} · ${proposal.fromMinutes} min → ${proposal.toMinutes} min`}</Text>
    <Text style={styles.statusTitle} accessibilityRole="header">Schedule impact</Text>
    {[activity, ...proposal.schedule.filter((entry) => entry !== activity)].map(({ activityId, title, from, to }) => {
      const dates = from === to ? to ? `Stays on ${to}` : 'Remains unscheduled'
        : `${from ?? 'Unscheduled'} → ${to ?? 'Unscheduled'}`;
      return <Text key={activityId} style={styles.body}>{`${title} · ${dates}`}</Text>;
    })}
    {request.error && <Text accessibilityRole="alert" style={styles.sendErrorText}>{request.error}</Text>}
    <View style={styles.explorationHeading}>
      <Action styles={styles} label="Apply change" onPress={() => void decide('accept')} disabled={request.busy} />
      <Action styles={styles} label="Dismiss" onPress={() => void decide('dismiss')} disabled={request.busy} />
    </View>
  </View>;
}

function KeepReply({ conn, lessonId, messageId, objects, savedId, sequence, openCanvas, styles }: {
  conn: HostConnection; lessonId: string; messageId: string; objects: CanvasObject[]; savedId?: string;
  sequence: number; openCanvas: (id: string) => void; styles: LessonStyles;
}) {
  const intent = useRef(new Intents());
  const position = useRef<{ x: number; y: number } | null>(null);
  const [status, setStatus] = useState<RetryState>({ busy: false, error: null });
  const [receipt, setReceipt] = useState<CommandReceipt<ObjectCommandResult> | null>(null);
  const noteId = savedId ?? (receipt && sequence < receipt.sequence ? receipt.result.objectId : undefined);
  // A lost response leaves a payload to replay even if the note has reached the feed.
  // A rejected command has no pending payload, so a note saved elsewhere clears its error.
  const openNoteId = position.current ? undefined : noteId;
  useEffect(() => {
    if (openNoteId && status.error) setStatus({ busy: false, error: null });
  }, [openNoteId, status.error]);
  const keep = async () => {
    if (intent.current.busy(messageId)) return;
    if (openNoteId) {
      openCanvas(openNoteId);
      return;
    }
    setStatus({ busy: true, error: null });
    try {
      await intent.current.once(messageId, async (commandId) => {
        if (!position.current) {
          const bounds = layoutObjects(objects).map(placedBounds);
          position.current = {
            x: Math.max(-WORLD_LIMIT, Math.min(0, ...bounds.map((box) => box.x))),
            y: Math.min(WORLD_LIMIT, Math.max(-24, ...bounds.map((box) => box.y + box.height)) + 24),
          };
        }
        const result = await conn.api.command<ObjectCommandResult>(lessonId, {
          kind: 'canvas.keep_reply', commandId, messageId, ...position.current, reuseExisting: true,
        });
        position.current = null;
        setReceipt(result);
        openCanvas(result.result.objectId);
      });
      setStatus({ busy: false, error: null });
    } catch (error) {
      if ((error as HttpError).status !== 0) position.current = null;
      setStatus({ busy: false, error: errorText(error) });
    }
  };
  const pinError = openNoteId ? null : status.error;
  const label = status.busy ? 'Keeping on canvas…' : openNoteId ? 'Show on canvas'
    : pinError ? 'Retry keeping on canvas' : 'Keep this on the canvas';
  return <>
    <Action label={label} onPress={keep} disabled={status.busy} styles={styles} />
    {pinError && <Text accessibilityRole="alert" style={styles.sendErrorText}>{pinError}</Text>}
  </>;
}

function SaveQuestion({ conn, question, saved, styles }: {
  conn: HostConnection; question: Question; saved: boolean; styles: LessonStyles;
}) {
  const intent = useRef(new Intents());
  const [status, setStatus] = useState<RetryState & { awaitingReceipt?: boolean }>({ busy: false, error: null });
  const [confirmed, setConfirmed] = useState(false);
  const isSaved = saved || confirmed;
  // A committed save can appear in the bank before its receipt reaches this window.
  const retryError = !isSaved || status.awaitingReceipt ? status.error : null;
  const save = async () => {
    if (intent.current.busy(question.id)) return;
    setStatus({ busy: true, error: null });
    try {
      await intent.current.once(question.id, async (commandId) => {
        await conn.api.command<SaveCardResult>(question.lessonId, { kind: 'card.save', commandId, questionId: question.id });
      });
      setConfirmed(true);
      setStatus({ busy: false, error: null });
    } catch (error) {
      setStatus({ busy: false, error: errorText(error), awaitingReceipt: (error as HttpError).status === 0 });
    }
  };
  return <View style={styles.question} testID={`transcript-question-${question.id}`}>
    <Prose style={styles.statusDetail} text={question.prompt} />
    {status.busy ? <Text style={styles.meta} accessibilityLiveRegion="polite">Saving to question bank…</Text>
      : retryError ? <Action label="Retry saving to question bank" onPress={save} styles={styles} />
      : isSaved ? <Text style={styles.meta} accessibilityLiveRegion="polite">Saved to question bank</Text>
      : <Action label="Save to question bank" onPress={save} styles={styles} />}
    {retryError && <Text accessibilityRole="alert" style={styles.sendErrorText}>{retryError}</Text>}
  </View>;
}

function Item({ item, conn, turn, explore, keep, evidence, questions, suggestion, openLesson, openCitation, styles }: {
  item: TimelineItem; conn: HostConnection; turn?: Turn; explore?: (id: string) => void;
  keep?: React.ReactNode; evidence?: React.ReactNode; questions?: React.ReactNode; suggestion?: string;
  openLesson: (lessonId: string, messageId?: string) => void;
  openCitation?: (location: SearchLocation, messageId: string) => void;
  styles: LessonStyles;
}) {
  if (item.kind === 'message') {
    const m = item.message;
    const action = explore && <Action styles={styles} label="Explore here" onPress={() => explore(m.id)} />;
    if (m.author === 'learner') {
      return (
        <View style={styles.learner} testID="learner-message">
          <Text style={styles.meta}>{m.purpose === 'math_answer' ? 'You · Math answer' : 'You'} · {time(m.createdAt)}</Text>
          <View style={styles.bubble}>
            {!!m.text && <MathText style={styles.body} text={m.text} copy />}
            {m.attachments?.map((attachment, index) => <View key={attachment.hash + ":" + index} style={styles.attachment}>
              <Image source={conn.imageSource(attachment.hash)} style={styles.photo} resizeMode="contain"
                accessibilityLabel={attachment.name} testID="chat-attachment" />
              <Text style={styles.meta}>{attachment.name}{attachment.page ? ` · page ${attachment.page}` : ''}</Text>
            </View>)}
          </View>
          {turn?.route?.switches.map(({ from, to, reason }, i) => (
            <Text key={i} style={styles.meta}>{handoffLabel(reason)} · {from.label} → {to.label}</Text>
          ))}
          {turn?.route?.consultant && <Text style={styles.meta}>Consulted for this question · {turn.route.consultant.label}</Text>}
          {action}
        </View>
      );
    }
    const related = m.relatedLesson;
    const citation = m.conceptCitation;
    return (
      <View style={styles.tutor} testID="tutor-message">
        <View style={styles.tutorHead}>
          <Text style={styles.badge}>{turn?.route?.active.label ?? turn?.model ?? 'Tutor'}</Text>
          <Text style={styles.meta}>{time(m.createdAt)}</Text>
        </View>
        <Prose style={styles.tutorText} text={m.text} copy />
        {!!m.pdfCitations?.length && <PdfCitations citations={m.pdfCitations} imageSource={conn.imageSource} textStyle={styles.retry} />}
        {citation && openCitation && <Action styles={styles} link
          label={`${citation.name} · ${citation.lessonTitle}`}
          onPress={() => openCitation(conceptSourceLocation(citation.source), m.id)} />}
        {related && <View>
          <Action styles={styles} link label={`Earlier material · ${related.lessonTitle}`} onPress={() => openLesson(related.lessonId, related.messageId)} />
          <Action styles={styles} label="Resume lesson" onPress={() => openLesson(related.lessonId)} />
        </View>}
        {suggestion && <Text style={styles.meta}>Suggested exploration · {suggestion}</Text>}
        {evidence}
        {action}
        {keep}
        {questions}
      </View>
    );
  }
  if (item.kind === 'provisional') {
    return (
      <View style={[styles.tutor, styles.provisional]} testID="provisional" accessibilityLiveRegion="polite">
        <View style={styles.tutorHead}>
          <Text style={styles.badge}>{turn?.route?.active.label ?? turn?.model ?? 'Tutor'}</Text>
          <Text style={styles.meta}>Replying…</Text>
        </View>
        <Prose style={styles.tutorText} text={item.text || '…'} provisional />
      </View>
    );
  }
  return null; // status items render through TurnStatus
}

interface RetryState {
  busy: boolean;
  error: string | null;
}

/** The same notice and Retry rule as the browser (shared turnNotice): no Retry for recovery "none". */
function TurnStatus({ turn, retryable, retry, onRetry, styles }: { turn: Turn; retryable: boolean; retry: RetryState; onRetry: () => void; styles: LessonStyles }) {
  const notice = turnNotice(turn);
  return (
    <View style={[styles.status, notice.tone === 'failed' && styles.statusFailed]} accessibilityRole="alert" testID="turn-status">
      <Text style={[styles.statusTitle, notice.tone === 'failed' && styles.statusTitleFailed]}>{notice.title}</Text>
      <Text style={styles.statusDetail}>
        {notice.detail ? `${notice.detail} ` : ''}Your message is saved.
      </Text>
      {retryable && notice.recovery !== 'none' && (
        <View style={styles.statusActions}>
          <Pressable
            style={[styles.button, styles.buttonSecondary, styles.buttonSmall]}
            disabled={retry.busy}
            onPress={onRetry}
            accessibilityRole="button"
            accessibilityLabel="Retry">
            <Text style={styles.buttonSecondaryText}>{retry.busy ? 'Retrying…' : 'Retry'}</Text>
          </Pressable>
          {retry.error && <Text style={styles.sendErrorText}>{retry.error}</Text>}
        </View>
      )}
    </View>
  );
}

/** macOS-only TextInput props (react-native-macos), absent from the react-native typings. */
const submitOnEnter = { submitKeyEvents: [{ key: 'Enter' }] } as object;

interface ClassroomRequest {
  mode: 'chat' | 'canvas' | 'attach' | 'assets';
  objectId?: string;
  question?: QuestionVersionRef;
  attemptId?: string;
  notebookSource?: Pick<NotebookSource, 'messageId' | 'canvasSequence'>;
  id: number;
  draft: string;
}
/** The legacy AppKit view takes layout styles. Interaction belongs to the RN wrapper. */
export interface NativeClassroomProps {
  request: ClassroomRequest & { lessonId: string; windowId: string; hostUrl: string };
  deviceAppearance: DeviceAppearance;
  shortcut?: { action: 'equation' | 'ask'; id: number };
  pointerEvents?: never;
  style?: StyleProp<Omit<ViewStyle, 'pointerEvents'> & { pointerEvents?: never }>;
}
export const EmbeddedClassroom = requireNativeComponent<NativeClassroomProps>('LearntClassroom');

/** The message a search result names, if it names one. */
function targetMessage(target: SearchLocation | undefined): string | null {
  if (target?.kind === 'message') return target.messageId;
  if (target?.kind === 'question') return target.messageId;
  return null;
}

/**
 * `target` (S14): a search result in this lesson. A question opens in the embedded classroom.
 * The native chat highlights the source message and previews diagrams at the revision found.
 */
export function LessonView({ conn, lessonId, windowId, positions, onOpen, onStudy, onConnectionSource, connectionReturn, initialNotebook, target, diagramPreview, colors, scale, appearance, shortcut, settingsOpen }: {
  conn: HostConnection;
  lessonId: string;
  windowId: string;
  positions: Map<string, TranscriptAnchor | null>;
  onOpen: (id: string, messageId?: string) => void;
  onStudy: (goalId?: string) => void;
  onConnectionSource?: (location: SearchLocation, notebook: boolean, messageId?: string) => void;
  connectionReturn?: { anchor?: TranscriptAnchor; reply: boolean; onBack: () => void };
  initialNotebook?: boolean;
  target?: SearchLocation;
  diagramPreview?: DiagramPreview;
  colors: typeof import('./theme').colors;
  scale: number;
  appearance: DeviceAppearance;
  shortcut?: { action: 'equation' | 'ask' | 'workspace'; id: number };
  settingsOpen: boolean;
}) {
  const styles = makeStyles(colors, scale);
  const { reducedMotion, mathKeyboard } = appearance;
  const wasLoaded = useRef(false);
  const { state, error, connection } = useLessonFeed(conn, lessonId);
  const draftState = useLessonDraft(conn, lessonId, connection === 'live');
  const { draft, selection } = draftState;
  const transcript = useTranscriptPosition(conn, lessonId, windowId, positions);
  const [observations, setObservations] = useState<LessonObservations | null>(null);
  const [evidenceRefresh, refreshEvidence] = useState(0);
  const observationRead = useRef(0);
  const [evidenceReply, setEvidenceReply] = useState<string | null>(null);
  const sequence = state?.sequence;
  const [questions, setQuestions] = useState<Question[]>([]);
  const [savedQuestions, setSavedQuestions] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (sequence === undefined) return;
    let active = true;
    Promise.all([conn.api.questions(lessonId), conn.api.lessonCards(lessonId)]).then(
      ([data, bank]) => {
        if (!active) return;
        setQuestions(data.questions.map(({ question }) => question));
        setSavedQuestions(new Set(bank.cards.map(({ card }) => card.questionId)));
      },
      () => { /* A later lesson event or reconnect retries the read. */ },
    );
    return () => { active = false; };
  }, [conn, lessonId, sequence, connection]);
  const questionsByTurn = useMemo(() => {
    const groups = new Map<string, Question[]>();
    for (const question of questions) {
      if (question.lessonId !== lessonId || !question.turnId) continue;
      const group = groups.get(question.turnId);
      if (group) group.push(question);
      else groups.set(question.turnId, [question]);
    }
    return groups;
  }, [lessonId, questions]);
  useEffect(() => {
    if (sequence === undefined) return;
    const read = ++observationRead.current;
    conn.api.observations(lessonId).then(
      (data) => { if (read === observationRead.current) setObservations(data); },
      () => { /* A later lesson event or reconnect retries the read. */ },
    );
    return () => { observationRead.current++; };
  }, [conn, lessonId, sequence, connection, evidenceRefresh]);
  const acceptCorrection = (observation: Observation) => {
    // The receipt is authoritative even if the evidence read is interrupted.
    observationRead.current++;
    setObservations((data) => data?.lessonId === lessonId ? {
      ...data,
      observations: data.observations.map((view) => view.current.id === observation.supersedes
        ? { ...view, current: observation, history: [...view.history, view.current],
          local: true, lessonTitle: state?.title ?? view.lessonTitle, settingsEdited: false }
        : view),
    } : data);
    refreshEvidence((version) => version + 1);
  };
  const lessonObservations = observations?.lessonId === lessonId ? observations : null;
  const evidenceByTurn = useMemo(() => whyByTurn(lessonObservations), [lessonObservations]);
  const [explorations, setExplorations] = useState<LessonExplorations | null>(null);
  const [exploreError, setExploreError] = useState<string | null>(null);
  const [exploreBusy, setExploreBusy] = useState(false);
  const [hideSlot, setHideSlot] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const exploring = useRef(false);
  useEffect(() => {
    if (!state?.sequence) return;
    let live = true;
    conn.api.explorations(lessonId).then(
      (data) => { if (live) setExplorations(data); },
      (err: unknown) => { if (live) setExploreError(errorText(err)); },
    );
    return () => { live = false; };
  }, [conn, lessonId, state?.sequence, refresh]);
  const notebookObjects = useMemo(() => Object.values(state?.canvasObjects ?? {})
    .filter((object) => !object.deleted && object.id !== state?.coaching?.objectId), [state?.canvasObjects, state?.coaching?.objectId]);
  const keptReplies = useMemo(() => {
    const kept = new Map<string, string>();
    for (const object of notebookObjects) {
      if (object.kind === 'text' && object.createdBy === 'learner' && object.sourceMessageId) kept.set(object.sourceMessageId, object.id);
    }
    return kept;
  }, [notebookObjects]);
  const [notebook, setNotebook] = useState(initialNotebook || target?.kind === 'notebook');
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [connectionSeed, setConnectionSeed] = useState<ConnectionPassage>();
  const connectionPanelOpen = connectionsOpen || !!connectionSeed;
  const question = target?.kind === 'question' ? { questionId: target.questionId, questionVersion: target.version } : undefined;
  const diagnostic = state?.diagnostic;
  const openDiagnostic = !!diagnostic && !target;
  const [embeddedOverride, setEmbedded] = useState<boolean>();
  const [notebookSource, setNotebookSource] = useState<ClassroomRequest['notebookSource']>();
  const embedded = !!notebookSource || (embeddedOverride ?? (openDiagnostic || !!question));
  const closeClassroom = () => {
    if (notebookSource) setEmbeddedShortcut(undefined);
    setNotebookSource(undefined);
    setEmbedded(false);
  };
  const showStudyTimer = !!state && !embedded && !settingsOpen;
  const studyTimer = useStudyTimer(conn.api, lessonId, showStudyTimer, windowId);
  const [request, setRequest] = useState<ClassroomRequest>();
  const classroomRequest: ClassroomRequest = request ?? (openDiagnostic
    ? { mode: 'chat', id: 1, draft: '' }
    : { mode: 'canvas', id: 0, draft: '', ...(question && { question }) });
  const forwarded = useRef<{ draft: string; since: number; revision: number } | null>(null);
  const openClassroom = (mode: ClassroomRequest['mode'], objectId?: string) => {
    if (mode === 'attach' && draft) forwarded.current = { draft, since: Date.now(), revision: draftState.revision() };
    setRequest((previous) => ({ mode, objectId, draft: mode === 'attach' ? draft : '', id: (previous?.id ?? classroomRequest.id) + 1 }));
    if (!objectId) setNotebook(false);
    setEmbedded(true);
  };
  const composerEditor = useRef<EquationEditorHandle>(null);
  const notebookEditor = useRef<EquationEditorHandle>(null);
  const lastShortcut = useRef(shortcut?.id);
  const [embeddedShortcut, setEmbeddedShortcut] = useState<NativeClassroomProps['shortcut']>();
  useEffect(() => {
    if (!shortcut || shortcut.id === lastShortcut.current) return;
    lastShortcut.current = shortcut.id;
    if (settingsOpen || connectionPanelOpen || !state) return;
    const { action, id } = shortcut;
    if (action === 'workspace') {
      if (embedded) {
        closeClassroom();
        setNotebook(true);
      } else openClassroom('canvas');
    } else if (embedded) {
      setEmbeddedShortcut({ action, id });
    } else if (action === 'equation') {
      (notebook ? notebookEditor : composerEditor).current?.open();
    }
  });
  const [sending, setSending] = useState(false);
  /** Text whose send failed on the network: Retry resends it with the same command ID. */
  const [unsent, setUnsent] = useState<{ text: string; answer: boolean; key: string } | null>(null);
  const [answer, setAnswer] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [retry, setRetry] = useState<RetryState>({ busy: false, error: null });
  const intents = useRef(new Intents());
  const scroller = useRef<ScrollView>(null);
  const focusMessage = targetMessage(target);
  const citedObject = connectionReturn?.reply && target?.kind === 'object' ? target : undefined;
  const citedPhoto = citedObject && citedObject.revision === undefined
    ? notebookObjects.find((object) => object.id === citedObject.objectId && object.kind === 'image')
    : undefined;
  /** Layout can resize the content after the target row reports its position. */
  const landed = useRef(false);
  const followReplies = useRef(focusMessage === null && target?.kind !== 'object');
  const [hasUnseenActivity, setHasUnseenActivity] = useState(false);

  const messageTops = useRef(new Map<string, number>());
  const contentLaidOut = useRef(false);
  const place = useRef<TranscriptAnchor>({ messageId: null, offset: 0, atEnd: true });
  const positioned = useRef(false);
  const openFromHere = async (id: string, messageId?: string) => {
    transcript.flush();
    onOpen(id, messageId);
  };
  const openSource = onConnectionSource && ((location: SearchLocation, messageId?: string) => {
    transcript.flush();
    onConnectionSource(location, notebook, messageId);
  });

  const items = state ? timeline(state) : [];
  const lastItem = items.at(-1);
  const activityKey = `${items.length}:${state?.messages.at(-1)?.id}:${lastItem?.kind}:${lastItem?.kind === 'provisional' ? lastItem.text.length : 0}`;
  const previousActivity = useRef(activityKey);
  useLayoutEffect(() => {
    const changed = previousActivity.current !== activityKey;
    previousActivity.current = activityKey;
    if (Platform.OS === 'macos' && changed && positioned.current && !place.current.atEnd) {
      setHasUnseenActivity(true);
    }
  }, [activityKey]);

  const returnToLatest = () => {
    landed.current = true;
    followReplies.current = true;
    place.current = { messageId: null, offset: 0, atEnd: true };
    transcript.note(place.current);
    setHasUnseenActivity(false);
    scroller.current?.scrollToEnd({ animated: false });
  };

  const placeInitial = () => {
    if (positioned.current || !contentLaidOut.current) return;
    const anchor = transcript.initial;
    if (focusMessage || target?.kind === 'object') {
      place.current = { messageId: null, offset: 0, atEnd: false };
    } else if (anchor && !anchor.atEnd) {
      const messageExists = anchor.messageId && items.some((item) => item.kind === 'message' && item.message.id === anchor.messageId);
      const top = messageExists ? messageTops.current.get(anchor.messageId!) : 0;
      if (top === undefined) return;
      if (messageExists || anchor.messageId === null) {
        place.current = anchor;
        scroller.current?.scrollTo({ y: top + anchor.offset, animated: false });
      }
    }
    positioned.current = true;
    if (place.current.atEnd) scroller.current?.scrollToEnd({ animated: false });
  };

  useEffect(() => {
    const sent = forwarded.current;
    if (sent && state?.messages.some((message) => message.text === sent.draft.trim() &&
      Date.parse(message.createdAt) >= sent.since - 1000 && message.attachments?.some(({ source }) => source === 'mac'))) {
      draftState.sent(sent.revision, true);
      forwarded.current = null;
    }
  }, [state]);
  const streaming = state ? activeTurn(state) : null;
  const retryable = state ? retryableTurn(state) : null;
  const mode = composerMode({ sending, streaming: streaming !== null });

  /** One learner intent, once, under a stable command ID (shared with the browser). */
  const once = (key: string, run: (commandId: string) => Promise<unknown>) => intents.current.once(key, run);

  const exploreAction = async (key: string, action: (commandId: string) => Promise<void>) => {
    if (exploring.current) return;
    exploring.current = true;
    setExploreBusy(true);
    setExploreError(null);
    try {
      await once(key, action);
    } catch (err) {
      setExploreError(errorText(err));
      setRefresh((version) => version + 1);
    } finally {
      exploring.current = false;
      setExploreBusy(false);
    }
  };
  const startExploration = (messageId: string) => void exploreAction(`explore:${messageId}`, async (commandId) => {
    // Match the per-window canvas ID injected by LearntClassroom in AppDelegate.swift.
    const clientId = `macview_${windowId.toLowerCase()}`;
    const { view } = await conn.api.canvasView(lessonId, clientId);
    const { result } = await conn.api.explorationCommand(lessonId, {
      kind: 'exploration.start', commandId, messageId,
      ...(view && { clientId, view: {
        viewport: view.viewport, selectedObjectId: view.selectedObjectId,
        selectedQuestionId: view.selectedQuestionId, split: view.split,
      } }),
    });
    await openFromHere(result.lessonId);
  });
  const saveExploration = () => void exploreAction('save-exploration', async (commandId) => {
    const { result } = await conn.api.explorationCommand(lessonId, { kind: 'exploration.save', commandId });
    await openFromHere(result.parentId);
  });
  const pending = explorations?.pending;
  const origin = explorations?.origin;
  const branches = explorations?.branches ?? [];
  const openBranch = (id: string) => void exploreAction(`open:${id}`, () => openFromHere(id));
  const branchLinks = branches.map((branch) => (
    <Action styles={styles} key={branch.lessonId} label={`${branch.title} · ${branch.saved ? 'Saved' : branch.offeredByTutor ? 'Optional detour' : 'In progress'}`}
      link disabled={exploreBusy} onPress={() => openBranch(branch.lessonId)} />
  ));
  const acceptSlot = () => {
    if (!pending?.suggestedDate) return;
    const { goalId, activityId, revision, suggestedDate } = pending;
    void exploreAction(`slot:${activityId}:${revision}:${suggestedDate}`, async (commandId) => {
      await conn.api.studyCommand({ kind: 'study.reschedule', commandId, goalId, activityId, expectedRevision: revision, date: suggestedDate });
      setExplorations((current) => current && { ...current, pending: null });
      setRefresh((version) => version + 1);
    });
  };

  const sendVersions = useRef(new Map<string, number>());
  const send = async (text: string, isAnswer: boolean) => {
    const key = `send:${JSON.stringify([text, isAnswer])}`;
    if (intents.current.busy(key)) return;
    if (target?.kind !== 'object') followReplies.current = true;
    if (focusMessage) place.current.atEnd = true;
    setSending(true);
    setSendError(null);
    const draftAt = sendVersions.current.get(key) ?? draftState.revision();
    sendVersions.current.set(key, draftAt);
    try {
      const ran = await once(key, (commandId) => conn.api.command(lessonId, { commandId, kind: 'message.send', text,
        ...(isAnswer ? { purpose: 'math_answer' } : {}), clientId: MAC_CLIENT, draftAt }));
      if (!ran) return;
      setUnsent(null);
      draftState.sent(draftAt);
      if (isAnswer) setAnswer(false);
      sendVersions.current.delete(key);
    } catch (err) {
      setSendError(errorText(err));
      const network = (err as { status?: number }).status === 0;
      setUnsent(network ? { text, answer: isAnswer, key } : null);
      if (!network) sendVersions.current.delete(key);
    } finally {
      if (unsent && unsent.key !== key) {
        intents.current.ids.forget(unsent.key);
        sendVersions.current.delete(unsent.key);
      }
      setSending(false);
    }
  };

  const onSend = () => {
    if (!draft.trim() || mode !== 'ready') return;
    const text = answer ? mathAnswer(draft) : draft.trim();
    if (!text || text.length > MESSAGE_LIMIT) {
      setSendError('Enter one equation as your answer, up to 20,000 characters including delimiters.');
      return;
    }
    void send(text, answer);
  };

  const onStop = () => {
    if (!streaming) return;
    once(`stop:${streaming.id}`, (commandId) => conn.api.command(lessonId, { commandId, kind: 'turn.cancel', turnId: streaming.id })).catch(
      (err: unknown) => setSendError(errorText(err)),
    );
  };

  const onRetry = (turn: Turn) => {
    const key = `retry:${turn.id}`;
    if (intents.current.busy(key)) return;
    setRetry({ busy: true, error: null });
    once(key, (commandId) => conn.api.command(lessonId, { commandId, kind: 'turn.retry', turnId: turn.id }))
      .then((ran) => {
        if (ran) setRetry({ busy: false, error: null });
      })
      .catch((err: unknown) => setRetry({ busy: false, error: errorText(err) }));
  };

  const turnsByMessage = new Map(Object.values(state?.turns ?? {}).map(turn => [turn.learnerMessageId, turn]));
  const canSend = !!draft.trim() && mode === 'ready';
  const note = state?.coaching?.note;

  const [guidanceOpen, setGuidanceOpen] = useState(false);
  const [guidance, setGuidance] = useState<EffectiveInstructions | null>(null);
  const [guidanceError, setGuidanceError] = useState('');
  const input = useRef<TextInput>(null);
  useEffect(() => {
    if (!guidanceOpen) return;
    let current = true;
    void conn.api.effectiveInstructions(lessonId).then((value) => {
      if (current) { setGuidance(value); setGuidanceError(''); }
    }, (failure: unknown) => { if (current) setGuidanceError(errorText(failure)); });
    return () => { current = false; };
  }, [conn, guidanceOpen, lessonId, state?.sequence]);
  function draftGuidance(scope: 'focus' | 'exercise') {
    draftState.change(`/${scope} ${draft.replace(/^\/(?:focus|exercise)\s*/, '')}`);
    input.current?.focus();
  }

  return (
    <View style={styles.root}>
    <View style={styles.root} accessibilityElementsHidden={connectionPanelOpen} pointerEvents={connectionPanelOpen ? 'none' : 'auto'}
      onTouchStart={studyTimer.activity} {...{ onKeyDown: studyTimer.activity }}>
      {connectionReturn && <View style={styles.connectionReturn}>
        <Pressable accessibilityRole="button" testID="back-to-connection-lesson" onPress={() => {
          // A citation in this lesson shares the same transcript position and save queue.
          if (connectionReturn.anchor) {
            transcript.note(connectionReturn.anchor);
            transcript.flush();
          }
          connectionReturn.onBack();
        }}>
          <Text style={styles.connectionReturnText}>{connectionReturn.reply ? 'Back to tutor reply' : 'Back to original lesson'}</Text>
        </Pressable>
      </View>}
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={1} testID="lesson-title">{state?.title ?? 'Loading…'}</Text>
        <View style={styles.headerActions}>
          {diagnostic && <Pressable onPress={() => onStudy(diagnostic.goalId)} accessibilityRole="button" testID="diagnostic-study-plan">
            <Text style={styles.buttonSecondaryText}>Back to study plan</Text>
          </Pressable>}
          <Pressable onPress={() => embedded ? closeClassroom() : openClassroom('canvas')} accessibilityRole="button">
            <Text style={styles.buttonSecondaryText}>{embedded ? (notebook ? 'Back to notebook' : 'Back to chat') : 'Canvas'}</Text>
          </Pressable>
          {!embedded && <Pressable onPress={() => openClassroom('assets')} accessibilityRole="button">
            <Text style={styles.buttonSecondaryText}>Assets</Text>
          </Pressable>}
          {!embedded && <>
            <Pressable accessibilityRole="link" onPress={() => {
              Linking.openURL(`${conn.hostUrl}/#/lessons/${encodeURIComponent(lessonId)}`).catch((err) => setSendError(errorText(err)));
            }}>
              <Text style={styles.buttonSecondaryText}>Open classroom canvas in browser</Text>
            </Pressable>
            {onConnectionSource && <Pressable accessibilityRole="button" testID="open-lesson-connections" onPress={() => {
              input.current?.blur();
              setConnectionsOpen(true);
            }}>
              <Text style={styles.buttonSecondaryText}>Connections</Text>
            </Pressable>}
            <Pressable onPress={() => setNotebook(!notebook)} accessibilityRole="button" accessibilityState={{ selected: notebook }}>
              <Text style={styles.switchView}>{notebook ? 'Chat' : 'Notebook'}</Text>
            </Pressable>
          </>}
        </View>
        <View style={styles.conn}>
          <View style={[styles.dot, { backgroundColor: connection === 'live' ? colors.ok : colors.warnText }]} />
          <Text style={styles.meta}>{connection === 'live' ? 'Live' : connection === 'connecting' ? 'Connecting' : 'Reconnecting'}</Text>
        </View>
      </View>
      {showStudyTimer && <StudyTimer {...studyTimer} colors={colors} scale={scale} />}
      <View style={styles.content}>
      <View style={notebook && !embedded ? styles.workspace : styles.hidden} accessibilityElementsHidden={!notebook || embedded}>
        <NotebookView conn={conn} lessonId={lessonId} lessonTitle={state?.title ?? ''} windowId={windowId}
          pages={state?.notebook} objects={notebookObjects} palette={colors} scale={scale}
          active={notebook && !embedded && !connectionPanelOpen} target={target?.kind === 'notebook' ? target : undefined}
          mathKeyboard={mathKeyboard} equationEditor={notebookEditor}
          onConnect={onConnectionSource && setConnectionSeed}
          openSource={({ messageId, canvasSequence }) => {
            setEmbeddedShortcut(undefined);
            setNotebookSource({ messageId, canvasSequence });
          }}
          openCanvas={(id) => openClassroom('canvas', id)} />
      </View>
      <View style={[styles.nativeChat, embedded && styles.concealed, notebook && styles.hidden]} accessibilityElementsHidden={embedded} pointerEvents={embedded ? 'none' : 'auto'}>
      {origin && (
        <View style={styles.exploration}>
          <View style={styles.explorationHeading}>
            <Action styles={styles} label="Main lesson" link disabled={exploreBusy}
              onPress={() => openBranch(explorations?.mainLessonId ?? origin.parentId)} />
            <Text style={styles.statusTitle} accessibilityRole="header">Current exploration</Text>
            <Text style={styles.meta}>{origin.saved ? 'Saved' : 'In progress'}</Text>
          </View>
          {origin.anchor.author === "tutor" ? <Prose style={styles.meta} numberOfLines={3} text={origin.anchor.text} /> : <MathText style={styles.meta} numberOfLines={3} text={origin.anchor.text} />}
          <Action styles={styles} label={explorations?.mainLessonId ? 'Save tangent & return to parent' : 'Save tangent & return'}
            onPress={saveExploration} disabled={exploreBusy} />
        </View>
      )}
      {branches.length > 0 && (
        <View style={styles.exploration}>
          <Text style={styles.statusTitle} accessibilityRole="header">Explorations ({branches.length})</Text>
          {branches.length > 3
            ? <ScrollView style={styles.explorationList} nestedScrollEnabled>{branchLinks}</ScrollView>
            : branchLinks}
        </View>
      )}
      {pending && !hideSlot && (
        <View style={styles.exploration}>
          <Text style={styles.statusTitle}>{pending.title} is still pending</Text>
          <Text style={styles.meta}>
            {pending.suggestedDate ? `Suggested slot · ${pending.suggestedDate} · ${pending.minutes} min` : 'No free slot before your deadline.'}
          </Text>
          <View style={styles.statusActions}>
            {origin && <Action styles={styles} label="Keep exploring" onPress={() => setHideSlot(true)} />}
            {pending.suggestedDate && <Action styles={styles} label="Accept slot" onPress={acceptSlot} disabled={exploreBusy} />}
            <Action styles={styles} label="Dismiss" onPress={() => setHideSlot(true)} />
            <Action styles={styles} label="Study plan" onPress={() => onStudy()} />
          </View>
        </View>
      )}
      {exploreError && <Text accessibilityRole="alert" style={styles.sendErrorText}>{exploreError}</Text>}
      <LessonGlossary exchanges={glossaryExchanges(state?.messages ?? [])} onSource={onOpen} colors={colors} scale={scale} />
      {transcript.initial !== undefined && (state || error) && <View style={styles.scroll}>
      <ScrollView
        onScrollBeginDrag={studyTimer.activity}
        ref={scroller}
        style={styles.scroll}
        testID="lesson-transcript"
        contentContainerStyle={styles.scrollContent}
        scrollEventThrottle={16}
        onScroll={({ nativeEvent: { contentOffset, layoutMeasurement, contentSize } }) => {
          if (!positioned.current || embedded || notebook || settingsOpen || connectionPanelOpen || !layoutMeasurement.height) return;
          const atEnd = contentSize.height - layoutMeasurement.height - contentOffset.y < 8;
          let messageId: string | null = null;
          let top = -Infinity;
          if (!atEnd) {
            for (const [id, y] of messageTops.current) {
              if (y <= contentOffset.y + 1 && y > top) { messageId = id; top = y; }
            }
          }
          place.current = {
            messageId,
            offset: atEnd ? 0 : Math.max(0, Math.round(contentOffset.y - (messageId ? top : 0))),
            atEnd,
          };
          if (atEnd) setHasUnseenActivity(false);
          transcript.note(place.current);
        }}
        onContentSizeChange={() => {
          contentLaidOut.current = true;
          const wasPositioned = positioned.current;
          placeInitial();
          if (wasPositioned && followReplies.current && place.current.atEnd) scroller.current?.scrollToEnd({ animated: !reducedMotion && wasLoaded.current && !streaming });
          if (state) wasLoaded.current = true;
        }}>
        {target?.kind === 'object' && (
          <View style={styles.found} testID="search-target" accessibilityRole="summary">
            <Text style={styles.foundText}>{target.revision === undefined
              ? citedObject ? 'Cited photo' : 'Photo from search'
              : `${citedObject ? 'Cited diagram' : 'Diagram from search'} · Revision ${target.revision}`}</Text>
            {citedObject?.revision !== undefined && <CanvasAppearance conn={conn} {...citedObject} revision={citedObject.revision}
              width={340} textStyle={styles.meta} errorStyle={styles.sendErrorText} />}
            {citedPhoto && <Diagram objects={[citedPhoto]} attempt={null} width={340} maxHeight={180}
              imageSource={conn.imageSource} accessibilityLabel="Cited photo" />}
            {diagramPreview && <Diagram objects={diagramPreview.objects} attempt={null} width={340} maxHeight={180} focusId={diagramPreview.focusId} testID="search-target-diagram" />}
            <Pressable accessibilityRole="link" testID="open-target" onPress={() => {
              Linking.openURL(`${conn.hostUrl}/#${searchLink(target)}`).catch((err) => setSendError(errorText(err)));
            }}>
              <Text style={styles.buttonSecondaryText}>Show it on the canvas in the browser</Text>
            </Pressable>
          </View>
        )}
        {error && <Text style={[styles.statusTitle, styles.statusTitleFailed]}>{error}</Text>}
        {state?.packMaterial && <PackActivity material={state.packMaterial} imageSource={conn.imageSource} styles={styles} />}
        {state && !state.packMaterial && items.length === 0 && <Text style={styles.empty}>Ask anything to begin.</Text>}
        {items.map((item) => {
          if (item.kind === 'status') {
            return (
              <TurnStatus
                styles={styles}
                key={`status-${item.turn.id}`}
                turn={item.turn}
                retryable={retryable?.id === item.turn.id}
                retry={retry}
                onRetry={() => onRetry(item.turn)}
              />
            );
          }
          const turn = item.kind === 'message' && item.message.author === 'learner' ? turnsByMessage.get(item.message.id)
            : state?.turns[item.kind === 'message' ? item.message.turnId : item.turnId];
          const message = item.kind === 'message' ? item.message : null;
          const evidenceIds = message?.author === 'tutor' ? evidenceByTurn.get(message.turnId) : undefined;
          const evidenceOpen = evidenceReply === message?.id;
          const row = <Item styles={styles} key={item.kind === 'message' ? item.message.id : `provisional-${item.turnId}`} item={item} conn={conn} turn={turn} openLesson={openFromHere}
            openCitation={openSource}
            explore={explorations && !exploreBusy ? startExploration : undefined}
            evidence={message && evidenceIds && <>
              <Action styles={styles} label="Why does the tutor think this?" expanded={evidenceOpen}
                onPress={() => setEvidenceReply(evidenceOpen ? null : message.id)} />
              {evidenceOpen && <LessonEvidence views={focusedObservations(lessonObservations, evidenceIds)} conn={conn}
                lessonId={lessonId} colors={colors} scale={scale} onMessage={openFromHere} onCorrected={acceptCorrection} />}
            </>}
            keep={state && message?.author === 'tutor' ? <KeepReply conn={conn} lessonId={lessonId} messageId={message.id}
              objects={notebookObjects} sequence={state.sequence} savedId={keptReplies.get(message.id)}
              openCanvas={(id) => openClassroom('canvas', id)} styles={styles} /> : undefined}
            questions={message?.author === 'tutor' && questionsByTurn.get(message.turnId)?.map((question) =>
              <SaveQuestion key={question.id} conn={conn} question={question} saved={savedQuestions.has(question.id)} styles={styles} />)}
            suggestion={message?.author === 'tutor'
              ? explorations?.suggestions[state?.turns[message.turnId]?.learnerMessageId ?? ''] : undefined} />;
          if (!message) return row;
          const focused = message.id === focusMessage;
          // The proposal identifies the learner message that prompted this tutor reply.
          const replyTo = message.author === 'tutor' ? turn?.learnerMessageId : undefined;
          const proposal = replyTo ? state?.studyChanges?.[replyTo] : undefined;
          return (
            <View key={message.id} collapsable={false}
              style={focused ? styles.targetMessage : undefined}
              testID={focused ? 'search-target-message' : undefined}
              onLayout={(event) => {
                const { y } = event.nativeEvent.layout;
                messageTops.current.set(message.id, y);
                placeInitial();
                if (focused && !landed.current) {
                  landed.current = true;
                  scroller.current?.scrollTo({ y: Math.max(0, y - 40), animated: false });
                }
              }}>
              {row}
              {proposal && <StudyChange key={proposal.id} conn={conn} lessonId={lessonId} proposal={proposal}
                onStudy={onStudy} styles={styles} />}
            </View>
          );

        })}
        {state && <PracticeHistory key={lessonId} api={conn.api} lessonId={lessonId} sequence={state.sequence}
          textStyle={styles.tutorText} labelStyle={styles.retry} />}
      </ScrollView>
      {hasUnseenActivity && <Pressable accessibilityRole="button" accessibilityLabel="Return to latest"
        style={[styles.button, styles.returnToLatest]} onPress={returnToLatest}>
        <Text style={styles.buttonText}>Return to latest</Text>
      </Pressable>}
      </View>}
      {note && <WatchNote styles={styles} key={note.id} {...{ conn, lessonId, note }} connected={connection === 'live'} replying={!!streaming} />}
      <View style={styles.composer}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: guidanceOpen }} onPress={() => setGuidanceOpen(!guidanceOpen)}>
          <Text style={styles.retry}>Guidance</Text>
        </Pressable>
        {guidanceOpen && <ScrollView style={{ maxHeight: 160 }}>
          {guidanceError ? <Text style={styles.meta}>{guidanceError}</Text> : guidance ? guidance.parts
            .filter((part) => part.source === 'library prompt' || part.source === 'focus override' || part.source === 'exercise override')
            .map((part) => <Text key={part.source} style={styles.body}><Text style={styles.meta}>{part.title} · </Text>{part.text}</Text>)
            : <Text style={styles.meta}>Loading teaching guidance…</Text>}
          <View style={styles.composerRow}>
            <Pressable accessibilityRole="button" disabled={mode !== 'ready'} onPress={() => draftGuidance('focus')}>
              <Text style={styles.retry}>Change for this focus</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={mode !== 'ready'} onPress={() => draftGuidance('exercise')}>
              <Text style={styles.retry}>Change for this exercise</Text>
            </Pressable>
          </View>
        </ScrollView>}
        {sendError && (
          <View style={styles.sendError}>
            <Text style={styles.sendErrorText}>{sendError}</Text>
            {unsent && !sending && (
              <Pressable onPress={() => void send(unsent.text, unsent.answer)} accessibilityRole="button" accessibilityLabel="Retry">
                <Text style={styles.retry}>Retry</Text>
              </Pressable>
            )}
          </View>
        )}
        <View style={styles.composerRow}>
          <Pressable accessibilityRole="button" accessibilityState={{ selected: answer }} disabled={mode !== 'ready'}
            onPress={() => { setAnswer(!answer); input.current?.focus(); }}>
            <Text style={styles.retry}>{answer ? 'Use message' : 'Math answer'}</Text>
          </Pressable>
        </View>
        <EquationTools ref={composerEditor} mathKeyboard={mathKeyboard} text={draft} selection={selection} limit={MESSAGE_LIMIT} previewStyle={styles.body}
          onChange={draftState.change} onClose={() => input.current?.focus()} disabled={mode !== 'ready'} />
        <View style={styles.composerRow}>
          <TextInput
            ref={input}
            testID="composer"
            accessibilityLabel={answer ? 'Math answer' : 'Message'}
            style={styles.input}
            multiline
            autoFocus
            value={draft}
            selection={draftState.selectionOverride}
            maxLength={MESSAGE_LIMIT}
            onSelectionChange={({ nativeEvent }) => {
              const revision = draftState.revision();
              draftState.select(nativeEvent.selection, ![...sendVersions.current.values()].includes(revision));
            }}
            placeholder={answer ? 'Enter an equation…' : 'Ask a follow-up…'}
            placeholderTextColor={colors.tertiary}
            onChangeText={(value) => {
              studyTimer.activity();
              draftState.edit(value);
            }}
            onSubmitEditing={onSend}
            {...submitOnEnter}
          />
          {streaming ? (
            <Pressable style={[styles.button, styles.buttonSecondary]} onPress={onStop} accessibilityRole="button" accessibilityLabel="Stop">
              <Text style={styles.buttonSecondaryText}>Stop</Text>
            </Pressable>
          ) : (
            <Pressable
              style={[styles.button, !canSend && styles.buttonDisabled]}
              onPress={onSend}
              disabled={!canSend}
              accessibilityRole="button"
              accessibilityLabel={answer ? 'Submit answer' : 'Send'}>
              <Text style={styles.buttonText}>{sending ? 'Sending…' : answer ? 'Submit answer' : 'Send'}</Text>
            </Pressable>
          )}
        </View>
        {!answer && <Pressable style={[styles.button, styles.buttonSecondary, styles.photoButton]}
          onPress={() => openClassroom('attach')} accessibilityRole="button">
          <Text style={styles.buttonSecondaryText}>Add photo</Text>
        </Pressable>}
      </View>
      </View>
      {state && <View style={[styles.embedded, (!embedded || !!notebookSource) && styles.concealed]}
        accessibilityElementsHidden={!embedded || !!notebookSource} pointerEvents={embedded && !notebookSource ? 'auto' : 'none'}>
        <EmbeddedClassroom style={styles.content} deviceAppearance={appearance} shortcut={notebookSource ? undefined : embeddedShortcut}
          request={{ ...classroomRequest, lessonId, windowId, hostUrl: conn.hostUrl }} />
      </View>}
      {/* The citation gets its own classroom so Back keeps the live classroom and notebook state. */}
      {notebookSource && <View style={styles.embedded}>
        <EmbeddedClassroom style={styles.content} deviceAppearance={appearance} shortcut={embeddedShortcut}
          request={{ mode: 'canvas', id: 0, draft: '', notebookSource, lessonId, windowId, hostUrl: conn.hostUrl }} />
      </View>}
      </View>
    </View>
    {connectionSeed && <View style={styles.connections}>
      <ConnectPassages conn={conn} seed={connectionSeed} colors={colors} scale={scale}
        onClose={() => setConnectionSeed(undefined)} onSaved={() => {
          setConnectionSeed(undefined);
          setConnectionsOpen(true);
        }} />
    </View>}
    {connectionsOpen && openSource && <View style={styles.connections}>
      <LessonConnections conn={conn} lessonId={lessonId} colors={colors} scale={scale}
        onClose={() => setConnectionsOpen(false)} onOpen={openSource} />
    </View>}
    </View>
  );
}

function WatchNote({ conn, lessonId, note, connected, replying, styles }: {
  conn: HostConnection;
  lessonId: string;
  note: CoachingNote;
  connected: boolean;
  replying: boolean;
  styles: LessonStyles;
}) {
  const [showReply, setShowReply] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const intents = useRef(new Intents());
  const paused = note.kind === 'pause';
  const disabled = busy || !connected;
  const act = async (kind: 'coaching.keep_going' | 'coaching.dismiss' | 'message.send') => {
    if (disabled) return;
    setError('');
    setBusy(true);
    try {
      await intents.current.once(`${kind}:${note.id}:${text}`, (commandId) => conn.api.command(lessonId, kind === 'message.send'
        ? { commandId, kind, text: text.trim(), coachingNoteId: note.id }
        : { commandId, kind, noteId: note.id }));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={[styles.watch, paused && styles.watchPaused]} accessibilityLiveRegion="polite" testID="watch-note">
      <View style={styles.tutorHead}>
        <Text style={styles.badge}>Tutor</Text>
        <Text style={styles.body}>{paused ? 'Hard pause' : 'Nudge'}</Text>
        <Text style={styles.meta}>Line {note.anchor.line} · Revision {note.anchor.revision}</Text>
      </View>
      <MathText style={styles.watchQuote} text={note.anchor.quote} copy />
      <Prose style={styles.tutorText} text={note.message} copy />
      {paused || showReply ? (
        <View style={styles.composerRow}>
          <TextInput style={styles.input} value={text} onChangeText={setText} maxLength={2000}
            placeholder="Explain your reasoning…" accessibilityLabel="Explanation for the tutor" />
          <Pressable style={[styles.button, (disabled || replying || !text.trim()) && styles.buttonDisabled]}
            accessibilityRole="button" disabled={disabled || replying || !text.trim()} onPress={() => void act('message.send')}>
            <Text style={styles.buttonText}>{paused ? 'Reply and resume' : 'Send reply'}</Text>
          </Pressable>
        </View>
      ) : null}
      {!paused && (
        <View style={styles.statusActions}>
          <Pressable style={[styles.button, styles.buttonSecondary, styles.buttonSmall, disabled && styles.buttonDisabled]}
            accessibilityRole="button" disabled={disabled} onPress={() => void act('coaching.keep_going')}>
            <Text style={styles.buttonSecondaryText}>Keep going</Text>
          </Pressable>
          {!showReply && <Pressable style={[styles.button, styles.buttonSecondary, styles.buttonSmall, disabled && styles.buttonDisabled]}
            accessibilityRole="button" disabled={disabled} onPress={() => setShowReply(true)}>
            <Text style={styles.buttonText}>Reply</Text>
          </Pressable>}
          <Pressable style={[styles.button, styles.buttonSecondary, styles.buttonSmall, disabled && styles.buttonDisabled]}
            accessibilityRole="button" disabled={disabled} onPress={() => void act('coaching.dismiss')}>
            <Text style={styles.buttonSecondaryText}>Dismiss</Text>
          </Pressable>
        </View>
      )}
      {!!error && <Text style={styles.sendErrorText} accessibilityRole="alert">{error}</Text>}
    </View>
  );
}

function makeStyles(colors: typeof import('./theme').colors, scale: number) { return StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  connections: { ...StyleSheet.absoluteFill, backgroundColor: colors.canvas },
  connectionReturn: { paddingHorizontal: 14, paddingVertical: 10, backgroundColor: colors.sidebar,
    borderBottomWidth: 1, borderBottomColor: colors.hairline },
  connectionReturnText: { fontSize: 12 * scale, color: colors.secondary },
  content: { flex: 1 },
  nativeChat: { flex: 1 },
  embedded: { ...StyleSheet.absoluteFillObject },
  concealed: { display: 'none' },
  headerActions: { flexDirection: 'row', gap: 14, marginRight: 18 },
  attachment: { marginTop: 6, gap: 3 },
  photo: { width: 210, height: 158 },
  packActivity: { alignSelf: 'stretch', borderRadius: 8, padding: 14, gap: 6, backgroundColor: colors.subtle },
  packDiagram: { fontFamily: 'Menlo' },
  watch: { margin: 12, padding: 12, borderWidth: 1, borderColor: colors.tutorBadgeBg, borderRadius: 8, gap: 6 },
  watchPaused: { backgroundColor: colors.warnBg, borderColor: colors.warnText },
  watchQuote: { color: colors.secondary, backgroundColor: colors.subtle, padding: 6 },
  found: { borderWidth: 1, borderColor: '#ea580c', borderRadius: 10, padding: 12, gap: 6, backgroundColor: colors.warnBg },
  foundText: { fontSize: 13, color: colors.text },
  targetMessage: { borderLeftWidth: 3, borderLeftColor: '#ea580c', paddingLeft: 10 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  title: { flex: 1, fontSize: 15 * scale, fontWeight: '600', color: colors.text },
  conn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  workspace: { flex: 1, minHeight: 0 },
  hidden: { display: 'none' },
  switchView: { color: colors.text, paddingHorizontal: 12, textDecorationLine: 'underline' },
  scroll: { flex: 1 },
  returnToLatest: { position: 'absolute', right: 20, bottom: 12, height: 44 },
  exploration: { marginHorizontal: 20, marginTop: 8, padding: 8, gap: 4, backgroundColor: colors.subtle, borderRadius: 6 },
  studyChange: { marginTop: 4, padding: 12, gap: 6, backgroundColor: colors.subtle, borderRadius: 6 },
  explorationHeading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  explorationList: { maxHeight: 138 },
  action: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 4, borderRadius: 6 },
  actionPressed: { backgroundColor: colors.hairline },
  scrollContent: { padding: 20, gap: 16 },
  empty: { color: colors.tertiary, textAlign: 'center', marginTop: 40 },
  meta: { fontSize: 11 * scale, color: colors.tertiary },
  learner: { alignSelf: 'flex-end', maxWidth: '80%', alignItems: 'flex-end', gap: 4 },
  bubble: { backgroundColor: colors.subtle, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  body: { fontSize: 14 * scale, color: colors.text, lineHeight: 20 * scale },
  tutor: { alignSelf: 'stretch', gap: 6 },
  provisional: { opacity: 0.75 },
  tutorHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  badge: {
    fontSize: 11 * scale,
    fontWeight: '600',
    color: colors.tutorBadgeText,
    backgroundColor: colors.tutorBadgeBg,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: 'hidden',
  },
  tutorText: { fontSize: 14 * scale, color: colors.tutorInk, lineHeight: 21 * scale },
  status: { backgroundColor: colors.warnBg, padding: 10, borderRadius: 6, gap: 4 },
  statusFailed: { backgroundColor: colors.errorBg },
  statusTitle: { fontSize: 12 * scale, fontWeight: '600', color: colors.warnText },
  statusTitleFailed: { color: colors.errorText },
  statusDetail: { fontSize: 12 * scale, color: colors.secondary },
  question: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline, marginTop: 8, paddingTop: 8 },
  statusActions: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 },
  buttonSmall: { height: 28, paddingHorizontal: 12 },
  composer: { borderTopWidth: 1, borderTopColor: colors.hairline, padding: 12, gap: 8 },
  composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 140,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14 * scale,
    color: colors.text,
  },
  button: { backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 16, height: 36, justifyContent: 'center' },
  buttonDisabled: { opacity: 0.4 },
  buttonText: { color: colors.onPrimary, fontSize: 13 * scale, fontWeight: '600' },
  buttonSecondary: { backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.border },
  buttonSecondaryText: { color: colors.text, fontSize: 13 * scale, fontWeight: '600' },
  photoButton: { alignSelf: 'flex-start', height: 44 },
  sendError: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sendErrorText: { color: colors.errorText, fontSize: 12 * scale },
  retry: { color: colors.text, fontSize: 12 * scale, textDecorationLine: 'underline' },
}); }
