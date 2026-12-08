import { Prose } from "../markdown/Prose";
/**
 * The classroom chat at phone width (S04/S05/S26): the streaming preview replaced by the committed reply, Stop,
 * stopped/interrupted/failed notices with Retry (no second learner message), and this phone's unsent draft and
 * reading position saved on the host (and the draft on the phone too), restored on reopen.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import {
  activeTurn,
  composerMode,
  equationAt,
  errorText,
  glossaryExchanges,
  HttpError,
  Intents,
  insertAt,
  layoutObjects,
  newerDraft,
  placedBounds,
  retryableTurn,
  selectionReference,
  timeline,
  tokenizeMath,
  turnNotice,
  tutorLabel,
  WORLD_LIMIT,
  type Attempt,
  type LocalDraft,
  type ObjectCommandResult,
  type Point,
  type SelectionAttachment,
  type TimelineItem,
  type TranscriptAnchor,
  type Turn,
} from '@learnt/protocol';
import type { Session } from '../App.ios';
import type { AssetLoader } from '../AssetImage';
import { PdfCitations } from '../PdfCitations';
import { StudyTimer, useStudyTimer } from '../StudyTimer';
import { LessonGlossary } from '../Glossary';
import { useLessonFeed } from '../useLessonFeed';
import { RouteControl } from './RouteControl';
import { getJson, setJson } from './store';
import { colors } from '../theme';
import { CanvasScreen } from './canvas/CanvasScreen';
import { EquationEditor, Key } from './math/EquationEditor';
import { MathText } from './math/MathText';
import { QuestionCard } from './questions/QuestionCard';
import { useQuestions } from './questions/useQuestions';

const SIGNED_OUT = '__signed_out__';
const AT_END_PX = 40;

interface Props {
  session: Session;
  lessonId: string;
  messageId?: string;
  onBack: () => void;
  onOpenLesson: (lessonId: string, messageId?: string) => void;
  onRevoked: () => void;
}

export function LessonScreen({ session, lessonId, messageId, onBack, onOpenLesson, onRevoked }: Props) {
  const { conn, clientId, demo, tutor } = session;
  const { state, error, connection } = useLessonFeed(conn, lessonId, SIGNED_OUT);
  const [draft, setDraftState] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [pane, setPane] = useState<'chat' | 'canvas'>('chat');
  const [canvasOpened, setCanvasOpened] = useState(false);
  const [selection, setSelection] = useState<Extract<SelectionAttachment, { kind: 'object' }> | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);
  const [keepError, setKeepError] = useState<string | null>(null);
  const [markRequest, setMarkRequest] = useState(0);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [equation, setEquation] = useState<ReturnType<typeof equationAt> | null>(null);
  const cursor = useRef<{ start: number; end: number } | null>(null);
  const [selectionOverride, setSelectionOverride] = useState<{ start: number; end: number }>();
  const pinPositions = useRef(new Map<string, Point>());
  const intents = useRef(new Intents());
  const drafts = useDrafts(session, lessonId, setDraftState);
  const reading = useReading(session, lessonId, state !== null, messageId);
  const questions = useQuestions(conn, lessonId, state?.sequence, onRevoked);
  const timer = useStudyTimer(conn.api, lessonId, state !== null && error !== SIGNED_OUT);

  useEffect(() => {
    if (error === SIGNED_OUT) onRevoked();
  }, [error, onRevoked]);

  const items = state ? timeline(state) : [];
  const streaming = state ? activeTurn(state) : null;
  const retryable = state ? retryableTurn(state) : null;
  const mode = composerMode({ sending, streaming: streaming !== null });
  const kept = new Set(Object.values(state?.canvasObjects ?? {})
    .filter((object) => !object.deleted && object.sourceMessageId).map((object) => object.sourceMessageId));

  const marks = Object.values(state?.canvasObjects ?? {}).filter((object) => !object.deleted && object.kind === 'mark').length;

  const setDraft = (text: string) => {
    setSelectionOverride(undefined);
    timer.activity();
    setDraftState(text);
    drafts.change(text);
  };

  const reportCommandError = (err: unknown, display = setSendError) => {
    if (err instanceof HttpError && err.status === 401) onRevoked();
    else display(errorText(err));
  };

  const send = async () => {
    const text = draft.trim();
    const revision = drafts.revision();
    const intent = `send:${revision}:${selection?.objectId ?? ''}:${selection?.revision ?? ''}:${text}`;
    if (!text || mode !== 'ready' || intents.current.busy(intent)) return;
    setSending(true);
    setSendError(null);
    try {
      const ref = selectionReference(selection);
      await intents.current.once(intent, (commandId) =>
        conn.api.command(lessonId, { commandId, kind: 'message.send', text, clientId, draftAt: revision, ...(ref ? { selection: ref } : {}) }),
      );
      setSelection((current) => current === selection ? null : current);
      const remaining = drafts.sent(revision);
      if (remaining !== null) setDraftState(remaining);
      reading.follow();
    } catch (err) {
      reportCommandError(err);
    } finally {
      setSending(false);
    }
  };

  const stop = () => {
    if (!streaming) return;
    intents.current
      .once(`stop:${streaming.id}`, (commandId) => conn.api.command(lessonId, { commandId, kind: 'turn.cancel', turnId: streaming.id }))
      .catch(reportCommandError);
  };

  const retry = (turn: Turn) => {
    setRetryError(null);
    intents.current
      .once(`retry:${turn.id}`, (commandId) => conn.api.command(lessonId, { commandId, kind: 'turn.retry', turnId: turn.id }))
      .catch((err: unknown) => reportCommandError(err, setRetryError));
  };

  const savePlace = () => {
    void drafts.flush();
    reading.flushNow();
  };
  const back = () => { savePlace(); onBack(); };
  const openRelated = (id: string, message?: string) => { savePlace(); onOpenLesson(id, message); };

  const showPane = (next: 'chat' | 'canvas') => {
    Keyboard.dismiss();
    if (next === 'canvas') setCanvasOpened(true);
    setPane(next);
  };

  const openAttempt = (value: Attempt) => {
    setAttempt(value);
    showPane('canvas');
  };

  const openEquation = () => {
    const { start, end } = cursor.current ?? { start: draft.length, end: draft.length };
    setEquation(equationAt(draft, start, end));
  };

  const keepReply = (messageId: string) => {
    if (!state) return;
    let position = pinPositions.current.get(messageId);
    if (!position) {
      const bounds = layoutObjects(Object.values(state.canvasObjects).filter((object) => !object.deleted)).map(placedBounds);
      position = { x: Math.max(-WORLD_LIMIT, Math.min(0, ...bounds.map((box) => box.x))),
        y: Math.min(WORLD_LIMIT, Math.max(-24, ...bounds.map((box) => box.y + box.height)) + 24) };
      pinPositions.current.set(messageId, position);
    }
    const { x, y } = position;
    setKeepError(null);
    void intents.current.once(`keep:${messageId}`, async (commandId) => {
      const receipt = await conn.api.command<ObjectCommandResult>(lessonId, { kind: 'canvas.keep_reply', messageId, commandId, x, y });
      pinPositions.current.delete(messageId);
      setPinnedId(receipt.result.objectId);
      showPane('canvas');
    }).catch((error: unknown) => {
      if (!(error instanceof HttpError) || error.status !== 0) pinPositions.current.delete(messageId);
      reportCommandError(error, setKeepError);
    });
  };

  return (
    <KeyboardAvoidingView onTouchStart={timer.activity} behavior="padding" style={styles.root} keyboardVerticalOffset={0}>
      <View style={styles.header}>
        <Pressable onPress={back} accessibilityRole="button" accessibilityLabel="Back" testID="back" hitSlop={12}>
          <Text style={styles.back}>‹</Text>
        </Pressable>
        <View style={styles.headerText}>
          <Text style={styles.title} numberOfLines={1} testID="lesson-title">{state?.title ?? 'Loading…'}</Text>
          <Text style={styles.meta} numberOfLines={1}>
            {tutorLabel({ demo, model: tutor?.readiness.model, provider: tutor?.readiness.provider })}
            {connection === 'live' ? '' : connection === 'connecting' ? ' · Connecting…' : ' · Reconnecting…'}
          </Text>
          {conn.remote && <RouteControl remote={conn.remote} />}
        </View>
      </View>
      {state && <StudyTimer {...timer} colors={colors} scale={1} />}
      {connection === 'reconnecting' && (
        <Text style={styles.banner} testID="reconnecting">Reconnecting to learnt… your draft is kept.</Text>
      )}
      <View style={styles.switcher} accessibilityRole="tablist">
        {(['chat', 'canvas'] as const).map((tab) => (
          <Pressable key={tab} accessibilityRole="tab" accessibilityState={{ selected: pane === tab }} testID={`${tab}-tab`}
            onPress={() => showPane(tab)} style={[styles.tab, pane === tab && styles.activeTab]}>
            <Text style={styles.tabText}>{tab === 'chat' ? 'Chat' : 'Canvas'}</Text>
          </Pressable>
        ))}
      </View>
      <View style={styles.panes}>
        <View style={[styles.pane, pane !== 'chat' && styles.hiddenPane]} pointerEvents={pane === 'chat' ? 'auto' : 'none'}
          accessibilityElementsHidden={pane !== 'chat'}>
          <LessonGlossary exchanges={glossaryExchanges(state?.messages ?? [])}
            onSource={(_, id) => reading.showMessage(id)} />
          <ScrollView
            ref={reading.scroller}
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            onContentSizeChange={reading.onContentSize}
            onLayout={reading.onViewport}
            onScroll={reading.onScroll}
            onScrollBeginDrag={timer.activity}
            scrollEventThrottle={100}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled">
            {error && error !== SIGNED_OUT && <Text style={styles.failed}>{error}</Text>}
            {keepError && <Text style={styles.failed}>{keepError}</Text>}
            {state && items.length === 0 && <Text style={styles.empty}>Ask anything to begin.</Text>}
            {items.map((item) => (
              <View key={keyOf(item)} onLayout={item.kind === 'message' ? (e) => reading.onItem(item.message.id, e) : undefined}>
                {item.kind === 'status' ? (
                  <Notice turn={item.turn} retryable={retryable?.id === item.turn.id} error={retryError} onRetry={() => retry(item.turn)} />
                ) : (
                  <Item item={item} kept={item.kind === 'message' && kept.has(item.message.id)} onKeep={keepReply}
                    onOpenLesson={openRelated} loadAsset={conn.loadAsset} />
                )}
              </View>
            ))}
            <QuestionCard controller={questions} draftScope={session.paired.fingerprint} marks={marks}
              onMark={() => { setAttempt(null); setMarkRequest((count) => count + 1); showPane('canvas'); }}
              onAttempt={openAttempt} />
          </ScrollView>
          <View style={styles.composer}>
            {selection && <View style={styles.selection}>
              <Text style={styles.meta} numberOfLines={2}>{selection.preview}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="Remove canvas selection" onPress={() => setSelection(null)}>
                <Text style={styles.meta}>Remove</Text>
              </Pressable>
            </View>}
            {sendError ? (
              <Text style={styles.composerError} testID="command-error">{sendError}</Text>
            ) : streaming ? (
              <Text style={styles.hint}>Tutor is replying. Keep writing; Stop to send sooner.</Text>
            ) : null}
            {tokenizeMath(draft, true).some((token) => token.kind !== 'text') && (
              <MathText text={draft} style={styles.mathPreview} provisional />
            )}
            <View style={styles.composerRow}>
              <TextInput
                style={styles.input}
                multiline
                value={draft}
                onChangeText={setDraft}
                onSelectionChange={(event) => { cursor.current = event.nativeEvent.selection; }}
                selection={selectionOverride}
                placeholder="Reply to the tutor…"
                placeholderTextColor={colors.tertiary}
                accessibilityLabel="Reply"
                testID="composer"
              />
              <Key label="Insert or edit equation" glyph="ƒx" onPress={openEquation} />
              {streaming ? (
                <Pressable style={[styles.button, styles.stop]} onPress={stop} accessibilityRole="button" accessibilityLabel="Stop" testID="stop">
                  <Text style={styles.stopText}>Stop</Text>
                </Pressable>
              ) : (
                <Pressable
                  style={[styles.button, (!draft.trim() || mode !== 'ready') && styles.disabled]}
                  disabled={!draft.trim() || mode !== 'ready'}
                  onPress={() => void send()}
                  accessibilityRole="button"
                  accessibilityLabel="Send"
                  testID="send">
                  <Text style={styles.buttonText}>{sending ? '…' : 'Send'}</Text>
                </Pressable>
              )}
            </View>
          </View>
        </View>
        {canvasOpened && (
          <View style={[styles.pane, pane !== 'canvas' && styles.hiddenPane]} pointerEvents={pane === 'canvas' ? 'auto' : 'none'}
            accessibilityElementsHidden={pane !== 'canvas'}>
            {state ? (
              <CanvasScreen session={session} lessonId={lessonId} state={state} onRevoked={onRevoked}
                onDiscuss={(attached) => { setSelection(attached); showPane('chat'); }}
                pinnedId={pinnedId} onRevealPin={() => setPinnedId(null)}
                onOpenReply={(id) => { showPane('chat'); reading.showMessage(id); }}
                questions={questions} markRequest={markRequest} attempt={attempt} onAttempt={openAttempt}
                onCloseAttempt={() => setAttempt(null)} onQuestionDetails={() => showPane('chat')} />
            ) : <Text style={styles.failed}>{error ?? 'Loading canvas…'}</Text>}
          </View>
        )}
      </View>
      {equation && (
        <EquationEditor initial={equation.latex} initialDisplay={equation.display} onCancel={() => setEquation(null)}
          onInsert={(latex) => {
            const { text, start, end } = insertAt(draft, equation.start, equation.end, latex);
            setDraft(text);
            setSelectionOverride({ start, end });
            cursor.current = { start, end };
            setEquation(null);
          }} />
      )}
    </KeyboardAvoidingView>
  );
}

const keyOf = (item: TimelineItem) =>
  item.kind === 'message' ? `m:${item.message.id}` : item.kind === 'provisional' ? `p:${item.turnId}` : `s:${item.turn.id}`;

function Item({ item, kept, onKeep, onOpenLesson, loadAsset }: {
  item: TimelineItem; kept: boolean; onKeep: (messageId: string) => void; onOpenLesson: Props['onOpenLesson'];
  loadAsset: AssetLoader;
}) {
  if (item.kind === 'message') {
    const m = item.message;
    if (m.author === 'learner') {
      return (
        <View style={styles.learner} testID="learner-message">
          {m.selection && <Text style={styles.meta}>{m.selection.preview}</Text>}
          <MathText text={m.text} style={styles.bubbleText} copy />
        </View>
      );
    }
    const related = m.relatedLesson;
    return (
      <View style={styles.tutor} testID="tutor-message">
        <Text style={styles.badge}>Tutor</Text>
        <Prose text={m.text} style={styles.tutorText} copy />
        {!!m.pdfCitations?.length && <PdfCitations citations={m.pdfCitations} loadAsset={loadAsset} textStyle={styles.keepReply} />}
        {related && <>
          <Pressable accessibilityRole="link" onPress={() => onOpenLesson(related.lessonId, related.messageId)}>
            <Text style={styles.keepReply}>Earlier material · {related.lessonTitle}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => onOpenLesson(related.lessonId)}>
            <Text style={styles.keepReply}>Resume lesson</Text>
          </Pressable>
        </>}
        <Pressable accessibilityRole="button" accessibilityState={{ disabled: kept }} disabled={kept} onPress={() => onKeep(m.id)}>
          <Text style={styles.keepReply}>{kept ? 'Kept on canvas' : 'Keep on canvas'}</Text>
        </Pressable>
      </View>
    );
  }
  if (item.kind === 'provisional') {
    return (
      <View style={styles.tutor} testID="tutor-provisional" accessibilityLiveRegion="polite">
        <Text style={styles.badge}>Tutor · replying…</Text>
        <Prose text={item.text || '…'} style={[styles.tutorText, styles.provisional]} provisional />
      </View>
    );
  }
  return null;
}

/** The same notice and Retry rule as web and the Mac (shared turnNotice): no Retry for recovery "none". */
function Notice({ turn, retryable, error, onRetry }: { turn: Turn; retryable: boolean; error: string | null; onRetry: () => void }) {
  const notice = turnNotice(turn);
  return (
    <View style={[styles.notice, notice.tone === 'failed' && styles.noticeFailed]} accessibilityRole="alert" testID="turn-notice">
      <Text style={[styles.noticeTitle, notice.tone === 'failed' && styles.noticeTitleFailed]}>{notice.title}</Text>
      <Text style={styles.noticeDetail}>{notice.detail ? `${notice.detail} ` : ''}Your message is saved.</Text>
      {retryable && notice.recovery !== 'none' && (
        <Pressable style={styles.retry} onPress={onRetry} accessibilityRole="button" accessibilityLabel="Retry" testID="retry-turn">
          <Text style={styles.retryText}>Retry</Text>
        </Pressable>
      )}
      {error && retryable ? <Text style={styles.composerError}>{error}</Text> : null}
    </View>
  );
}

// ---------------------------------------------------------------- draft (per phone and lesson)

/**
 * The composer draft: kept on the phone at once and on the host after a typing pause, each with this phone's
 * clock; on open the newer copy wins (shared newerDraft) and a newer phone copy is sent to the host.
 */
function useDrafts({ conn, clientId }: Session, lessonId: string, show: (text: string) => void) {
  const key = `learnt.draft.${lessonId}`;
  const last = useRef(0);
  const text = useRef('');
  const pending = useRef<LocalDraft | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const d = pending.current;
    if (!d) return;
    try {
      await conn.api.saveReading(lessonId, { clientId, draft: d.text, draftAt: d.at });
      if (pending.current === d) pending.current = null;
    } catch {
      // Mac unreachable: the phone copy stays newer and is resent on the next open.
    }
  }, [conn, clientId, lessonId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [local, host] = await Promise.all([getJson<LocalDraft>(key), conn.api.reading(lessonId, clientId).catch(() => null)]);
      if (cancelled) return;
      const chosen = newerDraft(last.current ? { text: text.current, at: last.current } : local, host);
      last.current = Math.max(last.current, chosen.at);
      text.current = chosen.text;
      show(chosen.text);
      if (chosen.resend) {
        pending.current = { text: chosen.text, at: chosen.at };
        void flush();
      }
      void conn.api.saveReading(lessonId, { clientId, opened: true }).catch(() => {});
    })();
    const sub = AppState.addEventListener('change', (s) => s !== 'active' && void flush());
    return () => {
      cancelled = true;
      sub.remove();
      void flush();
    };
  }, [conn, clientId, lessonId, key, flush, show]);

  return {
    flush,
    revision: () => last.current,
    change(next: string) {
      text.current = next;
      last.current = Math.max(Date.now(), last.current + 1);
      const d = { text: next, at: last.current };
      pending.current = d;
      void setJson(key, d);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 400);
    },
    /** The send committed: clear only the submitted revision. Returns the text to show, or null to keep it. */
    sent(at: number): string | null {
      if (last.current > at) return null;
      text.current = '';
      pending.current = null;
      if (timer.current) clearTimeout(timer.current);
      void setJson(key, { text: '', at });
      return '';
    },
  };
}

// ---------------------------------------------------------------- reading position (per phone and lesson)

/** Save the top visible message (and whether the learner follows the end) after a scroll pause; restore it on open. */
function useReading({ conn, clientId }: Session, lessonId: string, loaded: boolean, messageId?: string) {
  const scroller = useRef<ScrollView>(null);
  const loadedRef = useRef(loaded);
  loadedRef.current = loaded;
  const tops = useRef(new Map<string, number>());
  const viewport = useRef({ y: 0, height: 0, content: 0 });
  /** The saved anchor once loaded (null: none, open at the end); `restored` once applied. */
  const restore = useRef<TranscriptAnchor | null | undefined>(undefined);
  const restored = useRef(false);
  const following = useRef(true);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSaved = useRef<string>('');

  useEffect(() => {
    if (messageId) {
      restore.current = { messageId, offset: 0, atEnd: false };
      tryRestore();
      return;
    }
    let cancelled = false;
    conn.api.reading(lessonId, clientId).then(
      (r) => {
        if (cancelled) return;
        restore.current = r.anchor ?? null;
        tryRestore();
      },
      () => {
        if (cancelled) return;
        restore.current = null;
        tryRestore();
      },
    );
    return () => {
      cancelled = true;
    };
  }, [conn, clientId, lessonId, messageId]);

  const anchor = (): TranscriptAnchor => {
    const v = viewport.current;
    if (v.content - v.y - v.height < AT_END_PX) return { messageId: null, offset: 0, atEnd: true };
    let best: { id: string; top: number } | null = null;
    for (const [id, top] of tops.current) if (top <= v.y + 1 && (!best || top > best.top)) best = { id, top };
    return best ? { messageId: best.id, offset: Math.max(0, Math.round(v.y - best.top)), atEnd: false } : { messageId: null, offset: Math.round(v.y), atEnd: false };
  };

  const save = () => {
    if (!restored.current) return; // still restoring
    const a = anchor();
    const sig = JSON.stringify(a);
    if (sig === lastSaved.current) return;
    lastSaved.current = sig;
    void conn.api.saveReading(lessonId, { clientId, anchor: a, anchorAt: Date.now() }).catch(() => {});
  };

  const tryRestore = () => {
    const a = restore.current;
    if (restored.current || a === undefined || !loadedRef.current) return;
    const v = viewport.current;
    if (v.height <= 0 || v.content <= 0) return;
    const end = Math.max(0, v.content - v.height);
    if (a === null || a.atEnd) {
      scroller.current?.scrollToEnd({ animated: false });
    } else {
      const top = a.messageId ? tops.current.get(a.messageId) : 0;
      if (top === undefined || top >= v.content) return; // Wait for the row and its content layout.
      scroller.current?.scrollTo({ y: Math.min(end, top + a.offset), animated: false });
      following.current = false;
    }
    restored.current = true;
  };

  return {
    scroller,
    showMessage(id: string) {
      const y = tops.current.get(id);
      if (y === undefined) return;
      following.current = false;
      scroller.current?.scrollTo({ y, animated: true });
    },
    onItem(id: string, e: LayoutChangeEvent) {
      tops.current.set(id, e.nativeEvent.layout.y);
      tryRestore();
    },
    onViewport(e: LayoutChangeEvent) {
      viewport.current.height = e.nativeEvent.layout.height;
      tryRestore();
    },
    onContentSize(_w: number, h: number) {
      viewport.current.content = h;
      if (!restored.current) return tryRestore();
      // Follow the conversation while the learner is at the end.
      if (following.current) scroller.current?.scrollToEnd({ animated: true });
    },
    onScroll(e: NativeSyntheticEvent<NativeScrollEvent>) {
      viewport.current.y = e.nativeEvent.contentOffset.y;
      following.current = viewport.current.content - viewport.current.y - viewport.current.height < AT_END_PX;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(save, 600);
    },
    follow() {
      following.current = true;
    },
    flushNow() {
      if (saveTimer.current) clearTimeout(saveTimer.current);
      save();
    },
  };
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  panes: { flex: 1 },
  pane: { ...StyleSheet.absoluteFillObject },
  hiddenPane: { opacity: 0 },
  switcher: { flexDirection: 'row', gap: 4, marginHorizontal: 10, marginVertical: 6, padding: 3, backgroundColor: colors.subtle, borderRadius: 9 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 38, borderRadius: 7 },
  activeTab: { backgroundColor: colors.canvas },
  tabText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  mathPreview: { color: colors.secondary, fontSize: 14 },
  keepReply: { color: colors.tutorInk, fontSize: 13, marginTop: 8, paddingVertical: 6 },
  selection: { flexDirection: 'row', justifyContent: 'space-between', columnGap: 8, padding: 8, backgroundColor: colors.tutorBadgeBg, borderRadius: 8 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  back: { fontSize: 34, lineHeight: 34, color: colors.text, paddingHorizontal: 6 },
  headerText: { flex: 1 },
  title: { fontSize: 16, fontWeight: '600', color: colors.text },
  meta: { fontSize: 12, color: colors.secondary },
  banner: { backgroundColor: colors.warnBg, color: colors.warnText, fontSize: 13, padding: 8, textAlign: 'center' },
  scroll: { flex: 1 },
  scrollContent: { padding: 14, gap: 12 },
  empty: { color: colors.tertiary, textAlign: 'center', marginTop: 40 },
  failed: { color: colors.errorText, fontSize: 14 },
  learner: { alignSelf: 'flex-end', maxWidth: '85%', backgroundColor: colors.subtle, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 9 },
  bubbleText: { fontSize: 16, color: colors.text },
  tutor: { gap: 4, paddingRight: 8 },
  badge: { fontSize: 12, color: colors.tutorBadgeText, fontWeight: '600' },
  tutorText: { fontSize: 16, lineHeight: 23, color: colors.tutorInk },
  provisional: { opacity: 0.6 },
  notice: { backgroundColor: colors.warnBg, borderRadius: 10, padding: 10, gap: 4 },
  noticeFailed: { backgroundColor: colors.errorBg },
  noticeTitle: { fontSize: 14, fontWeight: '600', color: colors.warnText },
  noticeTitleFailed: { color: colors.errorText },
  noticeDetail: { fontSize: 13, color: colors.secondary },
  retry: { alignSelf: 'flex-start', borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 14, paddingVertical: 6, marginTop: 4, backgroundColor: colors.canvas },
  retryText: { fontSize: 15, fontWeight: '600', color: colors.text },
  composer: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, padding: 10, gap: 4 },
  composerError: { color: colors.errorText, fontSize: 13 },
  hint: { color: colors.secondary, fontSize: 12 },
  composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, maxHeight: 140, backgroundColor: colors.subtle, borderRadius: 18, paddingHorizontal: 14, paddingTop: 9, paddingBottom: 9, fontSize: 16, color: colors.text },
  button: { backgroundColor: colors.primary, borderRadius: 18, paddingHorizontal: 16, paddingVertical: 9 },
  buttonText: { color: colors.onPrimary, fontSize: 15, fontWeight: '600' },
  stop: { backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.border },
  stopText: { color: colors.text, fontSize: 15, fontWeight: '600' },
  disabled: { opacity: 0.35 },
});
