/**
 * The classroom chat at phone width (S04/S05/S26): the streaming preview replaced by the committed reply, Stop,
 * stopped/interrupted/failed notices with Retry (no second learner message), and this phone's unsent draft and
 * reading position saved on the host (and the draft on the phone too), restored on reopen.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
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
  errorText,
  HttpError,
  Intents,
  newerDraft,
  retryableTurn,
  timeline,
  turnNotice,
  tutorLabel,
  type LocalDraft,
  type TimelineItem,
  type TranscriptAnchor,
  type Turn,
} from '@learnt/protocol';
import type { Session } from '../App.ios';
import { useLessonFeed } from '../useLessonFeed';
import { getJson, setJson } from './store';
import { colors } from '../theme';

const SIGNED_OUT = '__signed_out__';
const AT_END_PX = 40;

interface Props {
  session: Session;
  lessonId: string;
  onBack: () => void;
  onRevoked: () => void;
}

export function LessonScreen({ session, lessonId, onBack, onRevoked }: Props) {
  const { conn, clientId, demo, tutor } = session;
  const { state, error, connection } = useLessonFeed(conn, lessonId, SIGNED_OUT);
  const [draft, setDraftState] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const intents = useRef(new Intents());
  const drafts = useDrafts(session, lessonId, setDraftState);
  const reading = useReading(session, lessonId, state !== null);

  useEffect(() => {
    if (error === SIGNED_OUT) onRevoked();
  }, [error, onRevoked]);

  const items = state ? timeline(state) : [];
  const streaming = state ? activeTurn(state) : null;
  const retryable = state ? retryableTurn(state) : null;
  const mode = composerMode({ sending, streaming: streaming !== null });

  const setDraft = (text: string) => {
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
    const intent = `send:${revision}:${text}`;
    if (!text || mode !== 'ready' || intents.current.busy(intent)) return;
    setSending(true);
    setSendError(null);
    try {
      await intents.current.once(intent, (commandId) =>
        conn.api.command(lessonId, { commandId, kind: 'message.send', text, clientId, draftAt: revision }),
      );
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

  const back = () => {
    void drafts.flush();
    reading.flushNow();
    onBack();
  };

  return (
    <KeyboardAvoidingView behavior="padding" style={styles.root} keyboardVerticalOffset={0}>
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
        </View>
      </View>
      {connection === 'reconnecting' && (
        <Text style={styles.banner} testID="reconnecting">Reconnecting to learnt… your draft is kept.</Text>
      )}
      <ScrollView
        ref={reading.scroller}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        onContentSizeChange={reading.onContentSize}
        onLayout={reading.onViewport}
        onScroll={reading.onScroll}
        scrollEventThrottle={100}
        keyboardDismissMode="interactive">
        {error && error !== SIGNED_OUT && <Text style={styles.failed}>{error}</Text>}
        {state && items.length === 0 && <Text style={styles.empty}>Ask anything to begin.</Text>}
        {items.map((item) => (
          <View key={keyOf(item)} onLayout={item.kind === 'message' ? (e) => reading.onItem(item.message.id, e) : undefined}>
            {item.kind === 'status' ? (
              <Notice turn={item.turn} retryable={retryable?.id === item.turn.id} error={retryError} onRetry={() => retry(item.turn)} />
            ) : (
              <Item item={item} />
            )}
          </View>
        ))}
      </ScrollView>
      <View style={styles.composer}>
        {sendError ? (
          <Text style={styles.composerError} testID="command-error">{sendError}</Text>
        ) : streaming ? (
          <Text style={styles.hint}>Tutor is replying. Keep writing; Stop to send sooner.</Text>
        ) : null}
        <View style={styles.composerRow}>
          <TextInput
            style={styles.input}
            multiline
            value={draft}
            onChangeText={setDraft}
            placeholder="Reply to the tutor…"
            placeholderTextColor={colors.tertiary}
            accessibilityLabel="Reply"
            testID="composer"
          />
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
    </KeyboardAvoidingView>
  );
}

const keyOf = (item: TimelineItem) =>
  item.kind === 'message' ? `m:${item.message.id}` : item.kind === 'provisional' ? `p:${item.turnId}` : `s:${item.turn.id}`;

function Item({ item }: { item: TimelineItem }) {
  if (item.kind === 'message') {
    const m = item.message;
    if (m.author === 'learner') {
      return (
        <View style={styles.learner} testID="learner-message">
          <Text style={styles.bubbleText} selectable>{m.text}</Text>
        </View>
      );
    }
    return (
      <View style={styles.tutor} testID="tutor-message">
        <Text style={styles.badge}>Tutor</Text>
        <Text style={styles.tutorText} selectable>{m.text}</Text>
      </View>
    );
  }
  if (item.kind === 'provisional') {
    return (
      <View style={styles.tutor} testID="tutor-provisional" accessibilityLiveRegion="polite">
        <Text style={styles.badge}>Tutor · replying…</Text>
        <Text style={[styles.tutorText, styles.provisional]}>{item.text || '…'}</Text>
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
function useReading({ conn, clientId }: Session, lessonId: string, loaded: boolean) {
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
  }, [conn, clientId, lessonId]);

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
