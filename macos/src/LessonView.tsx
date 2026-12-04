import React, { useEffect, useRef, useState } from 'react';
import { Image, Linking, Pressable, requireNativeComponent, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import {
  activeTurn,
  handoffLabel,
  composerHint,
  composerMode,
  errorText,
  Intents,
  retryableTurn,
  timeline,
  turnNotice,
  type TimelineItem,
  type CoachingNote,
  type Turn,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import { useLessonFeed } from './useLessonFeed';
import { NotebookView } from './NotebookView';
import { colors } from './theme';

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function Item({ item, conn, turn }: { item: TimelineItem; conn: HostConnection; turn?: Turn }) {
  if (item.kind === 'message') {
    const m = item.message;
    if (m.author === 'learner') {
      return (
        <View style={styles.learner} testID="learner-message">
          <Text style={styles.meta}>You · {time(m.createdAt)}</Text>
          <View style={styles.bubble}>
            {!!m.text && <Text style={styles.body} selectable>{m.text}</Text>}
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
        </View>
      );
    }
    return (
      <View style={styles.tutor} testID="tutor-message">
        <View style={styles.tutorHead}>
          <Text style={styles.badge}>{turn?.route?.active.label ?? turn?.model ?? 'Tutor'}</Text>
          <Text style={styles.meta}>{time(m.createdAt)}</Text>
        </View>
        <Text style={styles.tutorText} selectable>{m.text}</Text>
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
        <Text style={styles.tutorText}>{item.text}▍</Text>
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
function TurnStatus({ turn, retryable, retry, onRetry }: { turn: Turn; retryable: boolean; retry: RetryState; onRetry: () => void }) {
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
  mode: 'canvas' | 'attach' | 'assets';
  id: number;
  draft: string;
}
/** The legacy AppKit view takes layout styles. Interaction belongs to the RN wrapper. */
export interface NativeClassroomProps {
  request: ClassroomRequest & { lessonId: string };
  pointerEvents?: never;
  style?: StyleProp<Omit<ViewStyle, 'pointerEvents'> & { pointerEvents?: never }>;
}
const EmbeddedClassroom = requireNativeComponent<NativeClassroomProps>('LearntClassroom');

export function LessonView({ conn, lessonId }: { conn: HostConnection; lessonId: string }) {
  const { state, error, connection } = useLessonFeed(conn, lessonId);
  const [notebook, setNotebook] = useState(false);
  const [draft, setDraft] = useState('');
  const [embedded, setEmbedded] = useState(false);
  const [request, setRequest] = useState<ClassroomRequest>({ mode: 'canvas', id: 0, draft: '' });
  const forwarded = useRef<{ draft: string; since: number } | null>(null);
  const openClassroom = (mode: ClassroomRequest['mode']) => {
    if (mode === 'attach' && draft) forwarded.current = { draft, since: Date.now() };
    setRequest((previous) => ({ mode, draft: mode === 'attach' ? draft : '', id: previous.id + 1 }));
    setNotebook(false);
    setEmbedded(true);
  };
  const [sending, setSending] = useState(false);
  /** Text whose send failed on the network: Retry resends it with the same command ID. */
  const [unsent, setUnsent] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [retry, setRetry] = useState<RetryState>({ busy: false, error: null });
  const intents = useRef(new Intents());
  const scroller = useRef<ScrollView>(null);

  const items = state ? timeline(state) : [];
  useEffect(() => {
    const sent = forwarded.current;
    if (sent && state?.messages.some((message) => message.text === sent.draft.trim() &&
      Date.parse(message.createdAt) >= sent.since - 1000 && message.attachments?.some(({ source }) => source === 'mac'))) {
      setDraft((previous) => previous === sent.draft ? '' : previous);
      forwarded.current = null;
    }
  }, [state]);
  const streaming = state ? activeTurn(state) : null;
  const retryable = state ? retryableTurn(state) : null;
  const mode = composerMode({ sending, streaming: streaming !== null });

  /** One learner intent, once, under a stable command ID (shared with the browser). */
  const once = (key: string, run: (commandId: string) => Promise<unknown>) => intents.current.once(key, run);

  const send = async (text: string) => {
    const key = `send:${text}`;
    if (intents.current.busy(key)) return;
    setSending(true);
    setSendError(null);
    try {
      const ran = await once(key, (commandId) => conn.api.command(lessonId, { commandId, kind: 'message.send', text }));
      if (!ran) return;
      setUnsent(null);
      setDraft((d) => (d.trim() === text ? '' : d));
    } catch (err) {
      setSendError(errorText(err));
      setUnsent((err as { status?: number }).status === 0 ? text : null);
    } finally {
      if (unsent && unsent !== text) intents.current.ids.forget(`send:${unsent}`);
      setSending(false);
    }
  };

  const onSend = () => {
    const text = draft.trim();
    if (!text || mode !== 'ready') return;
    void send(text);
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

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={1} testID="lesson-title">{state?.title ?? 'Loading…'}</Text>
        <View style={styles.headerActions}>
          <Pressable onPress={() => embedded ? setEmbedded(false) : openClassroom('canvas')} accessibilityRole="button">
            <Text style={styles.buttonSecondaryText}>{embedded ? 'Back to chat' : 'Canvas'}</Text>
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
      <View style={styles.content}>
      <View style={notebook ? styles.workspace : styles.hidden}>
        <NotebookView conn={conn} lessonId={lessonId} pages={state?.notebook ?? []} />
      </View>
      <View style={[styles.nativeChat, embedded && styles.concealed, notebook && styles.hidden]} accessibilityElementsHidden={embedded} pointerEvents={embedded ? 'none' : 'auto'}>
      <ScrollView
        ref={scroller}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: false })}>
        {error && <Text style={[styles.statusTitle, styles.statusTitleFailed]}>{error}</Text>}
        {state && items.length === 0 && <Text style={styles.empty}>Ask anything to begin.</Text>}
        {items.map((item) =>
          item.kind === 'status' ? (
            <TurnStatus
              key={`status-${item.turn.id}`}
              turn={item.turn}
              retryable={retryable?.id === item.turn.id}
              retry={retry}
              onRetry={() => onRetry(item.turn)}
            />
          ) : (
            <Item key={item.kind === 'message' ? item.message.id : `provisional-${item.turnId}`} item={item} conn={conn}
              turn={item.kind === 'message' && item.message.author === 'learner' ? turnsByMessage.get(item.message.id)
                : state?.turns[item.kind === 'message' ? item.message.turnId : item.turnId]} />
          ),
        )}
      </ScrollView>
      {note && <WatchNote key={note.id} {...{ conn, lessonId, note }} connected={connection === 'live'} replying={!!streaming} />}
      <View style={styles.composer}>
        {sendError && (
          <View style={styles.sendError}>
            <Text style={styles.sendErrorText}>{sendError}</Text>
            {unsent && !sending && (
              <Pressable onPress={() => void send(unsent)} accessibilityRole="button" accessibilityLabel="Retry">
                <Text style={styles.retry}>Retry</Text>
              </Pressable>
            )}
          </View>
        )}
        <View style={styles.composerRow}>
          <Pressable style={[styles.button, styles.buttonSecondary]} onPress={() => openClassroom('attach')}
            accessibilityRole="button" accessibilityLabel="Attach photo or file">
            <Text style={styles.buttonSecondaryText}>＋</Text>
          </Pressable>
          <TextInput
            testID="composer"
            accessibilityLabel="Message"
            style={styles.input}
            multiline
            autoFocus
            value={draft}
            placeholder="Ask a follow-up…"
            placeholderTextColor={colors.tertiary}
            onChangeText={(val) => {
              setDraft(val);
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
              accessibilityLabel="Send">
              <Text style={styles.buttonText}>{sending ? 'Sending…' : 'Send'}</Text>
            </Pressable>
          )}
        </View>
      </View>
      </View>
      {state && <View style={[styles.embedded, !embedded && styles.concealed]}
        accessibilityElementsHidden={!embedded} pointerEvents={embedded ? 'auto' : 'none'}>
        <EmbeddedClassroom style={styles.content} request={{ ...request, lessonId }} />
      </View>}
      </View>
    </View>
  );
}

function WatchNote({ conn, lessonId, note, connected, replying }: {
  conn: HostConnection;
  lessonId: string;
  note: CoachingNote;
  connected: boolean;
  replying: boolean;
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
      <Text style={styles.watchQuote} selectable>{note.anchor.quote}</Text>
      <Text style={styles.tutorText}>{note.message}</Text>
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

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  content: { flex: 1 },
  nativeChat: { flex: 1 },
  embedded: { ...StyleSheet.absoluteFillObject },
  concealed: { display: 'none' },
  headerActions: { flexDirection: 'row', gap: 14, marginRight: 18 },
  attachment: { marginTop: 6, gap: 3 },
  photo: { width: 210, height: 158 },
  watch: { margin: 12, padding: 12, borderWidth: 1, borderColor: colors.tutorBadgeBg, borderRadius: 8, gap: 6 },
  watchPaused: { backgroundColor: colors.warnBg, borderColor: colors.warnText },
  watchQuote: { color: colors.secondary, backgroundColor: colors.subtle, padding: 6 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: colors.hairline,
  },
  title: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  conn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  workspace: { flex: 1, minHeight: 0 },
  hidden: { display: 'none' },
  switchView: { color: colors.text, paddingHorizontal: 12, textDecorationLine: 'underline' },
  scroll: { flex: 1 },
  scrollContent: { padding: 20, gap: 16 },
  empty: { color: colors.tertiary, textAlign: 'center', marginTop: 40 },
  meta: { fontSize: 11, color: colors.tertiary },
  learner: { alignSelf: 'flex-end', maxWidth: '80%', alignItems: 'flex-end', gap: 4 },
  bubble: { backgroundColor: colors.subtle, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 },
  body: { fontSize: 14, color: colors.text, lineHeight: 20 },
  tutor: { alignSelf: 'stretch', gap: 6 },
  provisional: { opacity: 0.75 },
  tutorHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  badge: {
    fontSize: 11,
    fontWeight: '600',
    color: colors.tutorBadgeText,
    backgroundColor: colors.tutorBadgeBg,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    overflow: 'hidden',
  },
  tutorText: { fontSize: 14, color: colors.tutorInk, lineHeight: 21 },
  status: { backgroundColor: colors.warnBg, padding: 10, borderRadius: 6, gap: 4 },
  statusFailed: { backgroundColor: colors.errorBg },
  statusTitle: { fontSize: 12, fontWeight: '600', color: colors.warnText },
  statusTitleFailed: { color: colors.errorText },
  statusDetail: { fontSize: 12, color: colors.secondary },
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
    fontSize: 14,
    color: colors.text,
  },
  button: { backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 16, height: 36, justifyContent: 'center' },
  buttonDisabled: { opacity: 0.4 },
  buttonText: { color: colors.onPrimary, fontSize: 13, fontWeight: '600' },
  buttonSecondary: { backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.border },
  buttonSecondaryText: { color: colors.text, fontSize: 13, fontWeight: '600' },
  sendError: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sendErrorText: { color: colors.errorText, fontSize: 12 },
  retry: { color: colors.text, fontSize: 12, textDecorationLine: 'underline' },
});
