import React, { useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  activeTurn,
  handoffLabel,
  composerHint,
  composerMode,
  errorText,
  Intents,
  retryableTurn,
  searchLink,
  timeline,
  turnNotice,
  type DiagramPreview,
  type SearchLocation,
  type TimelineItem,
  type Turn,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import { Diagram } from './QuestionBankView';
import { NotebookView } from './NotebookView';
import { useLessonFeed } from './useLessonFeed';
import { colors } from './theme';

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function Item({ item, turn }: { item: TimelineItem; turn?: Turn }) {
  if (item.kind === 'message') {
    const m = item.message;
    if (m.author === 'learner') {
      return (
        <View style={styles.learner} testID="learner-message">
          <Text style={styles.meta}>You · {time(m.createdAt)}</Text>
          <View style={styles.bubble}>
            <Text style={styles.body} selectable>{m.text}</Text>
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

/** The message a search result names, if it names one. */
function targetMessage(target: SearchLocation | undefined): string | null {
  if (target?.kind === 'message') return target.messageId;
  if (target?.kind === 'question') return target.messageId;
  return null;
}

/**
 * `target` (S14): a search result in this lesson. Its message is highlighted and scrolled to; a
 * diagram is shown at the revision found and links to its canvas location.
 */
export function LessonView({ conn, lessonId, target, diagramPreview }: {
  conn: HostConnection;
  lessonId: string;
  target?: SearchLocation;
  diagramPreview?: DiagramPreview;
}) {
  const { state, error, connection } = useLessonFeed(conn, lessonId);
  const [notebook, setNotebook] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  /** Text whose send failed on the network: Retry resends it with the same command ID. */
  const [unsent, setUnsent] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [retry, setRetry] = useState<RetryState>({ busy: false, error: null });
  const intents = useRef(new Intents());
  const scroller = useRef<ScrollView>(null);
  const focusMessage = targetMessage(target);
  /** Layout can resize the content after the target row reports its position. */
  const landed = useRef(false);
  const followReplies = useRef(focusMessage === null);

  const items = state ? timeline(state) : [];
  const streaming = state ? activeTurn(state) : null;
  const retryable = state ? retryableTurn(state) : null;
  const mode = composerMode({ sending, streaming: streaming !== null });

  /** One learner intent, once, under a stable command ID (shared with the browser). */
  const once = (key: string, run: (commandId: string) => Promise<unknown>) => intents.current.once(key, run);

  const send = async (text: string) => {
    const key = `send:${text}`;
    if (intents.current.busy(key)) return;
    followReplies.current = true;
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

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={1} testID="lesson-title">{state?.title ?? 'Loading…'}</Text>
        <Pressable accessibilityRole="link" onPress={() => {
          Linking.openURL(`${conn.hostUrl}/#/lessons/${encodeURIComponent(lessonId)}`).catch((err) => setSendError(errorText(err)));
        }}>
          <Text style={styles.buttonSecondaryText}>Open classroom canvas in browser</Text>
        </Pressable>
        <Pressable onPress={() => setNotebook(!notebook)} accessibilityRole="button" accessibilityState={{ selected: notebook }}>
          <Text style={styles.switchView}>{notebook ? 'Chat' : 'Notebook'}</Text>
        </Pressable>
        <View style={styles.conn}>
          <View style={[styles.dot, { backgroundColor: connection === 'live' ? colors.ok : colors.warnText }]} />
          <Text style={styles.meta}>{connection === 'live' ? 'Live' : connection === 'connecting' ? 'Connecting' : 'Reconnecting'}</Text>
        </View>
      </View>
      <View style={notebook ? styles.workspace : styles.hidden}>
        <NotebookView conn={conn} lessonId={lessonId} pages={state?.notebook ?? []} />
      </View>
      <View style={notebook ? styles.hidden : styles.workspace}>
        <ScrollView
          ref={scroller}
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          onContentSizeChange={() => {
            if (followReplies.current && target?.kind !== 'object') scroller.current?.scrollToEnd({ animated: false });
          }}>
          {target?.kind === 'object' && (
            <View style={styles.found} testID="search-target" accessibilityRole="summary">
              <Text style={styles.foundText}>Diagram from search · Revision {target.revision}</Text>
              {diagramPreview && <Diagram objects={diagramPreview.objects} attempt={null} width={340} maxHeight={180} focusId={diagramPreview.focusId} testID="search-target-diagram" />}
              <Pressable accessibilityRole="link" testID="open-target" onPress={() => {
                Linking.openURL(`${conn.hostUrl}/#${searchLink(target)}`).catch((err) => setSendError(errorText(err)));
              }}>
                <Text style={styles.buttonSecondaryText}>Show it on the canvas in the browser</Text>
              </Pressable>
            </View>
          )}
          {error && <Text style={[styles.statusTitle, styles.statusTitleFailed]}>{error}</Text>}
          {state && items.length === 0 && <Text style={styles.empty}>Ask anything to begin.</Text>}
          {items.map((item) => {
            if (item.kind === 'status') {
              return (
                <TurnStatus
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
            return item.kind === 'message' && item.message.id === focusMessage ? (
              <View
                key={item.message.id}
                style={styles.targetMessage}
                testID="search-target-message"
                onLayout={(e) => {
                  if (landed.current) return;
                  landed.current = true;
                  scroller.current?.scrollTo({ y: Math.max(0, e.nativeEvent.layout.y - 40), animated: false });
                }}>
                <Item item={item} turn={turn} />
              </View>
            ) : (
              <Item key={item.kind === 'message' ? item.message.id : `provisional-${item.turnId}`} item={item} turn={turn} />
            );
          })}
        </ScrollView>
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
          <Text style={styles.meta}>{composerHint(mode, connection)}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  workspace: { flex: 1, minHeight: 0 },
  hidden: { display: 'none' },
  switchView: { color: colors.text, paddingHorizontal: 12, textDecorationLine: 'underline' },
  root: { flex: 1, backgroundColor: colors.canvas },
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
  title: { flex: 1, fontSize: 15, fontWeight: '600', color: colors.text },
  conn: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 7, height: 7, borderRadius: 4 },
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
