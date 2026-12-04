import React, { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  activeTurn,
  keepPendingAfter,
  newCommandId,
  sendCommandId,
  sendErrorMessage,
  timeline,
  type PendingSend,
  type TimelineItem,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import { useLessonFeed } from './useLessonFeed';
import { colors } from './theme';

function time(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function Item({ item }: { item: TimelineItem }) {
  if (item.kind === 'message') {
    const m = item.message;
    if (m.author === 'learner') {
      return (
        <View style={styles.learner} testID="learner-message">
          <Text style={styles.meta}>You · {time(m.createdAt)}</Text>
          <View style={styles.bubble}>
            <Text style={styles.body} selectable>{m.text}</Text>
          </View>
        </View>
      );
    }
    return (
      <View style={styles.tutor} testID="tutor-message">
        <View style={styles.tutorHead}>
          <Text style={styles.badge}>Tutor</Text>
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
          <Text style={styles.badge}>Tutor</Text>
          <Text style={styles.meta}>Replying…</Text>
        </View>
        <Text style={styles.tutorText}>{item.text}▍</Text>
      </View>
    );
  }
  const failed = item.turn.status === 'failed';
  return (
    <Text style={[styles.status, failed && styles.statusFailed]} accessibilityRole="alert">
      {failed ? "The tutor couldn't reply to this message." : 'Interrupted — the tutor stopped before finishing.'}
    </Text>
  );
}

/** macOS-only TextInput props (react-native-macos), absent from the react-native typings. */
const submitOnEnter = { submitKeyEvents: [{ key: 'Enter' }] } as object;

export function LessonView({ conn, lessonId }: { conn: HostConnection; lessonId: string }) {
  const { state, error, connection } = useLessonFeed(conn, lessonId);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [pending, setPending] = useState<PendingSend | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const scroller = useRef<ScrollView>(null);

  const items = state ? timeline(state) : [];
  const streaming = state ? activeTurn(state) : null;

  /** Send (or retry with the same command ID, so the host applies it once). */
  const submit = async (p: PendingSend) => {
    if (sending) return;
    setSending(true);
    setPending(p);
    setSendError(null);
    try {
      await conn.api.command(lessonId, { commandId: p.commandId, kind: 'message.send', text: p.text });
      setPending(null);
      setDraft((d) => (d.trim() === p.text ? '' : d));
    } catch (err) {
      setSendError(sendErrorMessage(err));
      if (!keepPendingAfter(err)) setPending(null);
    } finally {
      setSending(false);
    }
  };

  const onSend = () => {
    const text = draft.trim();
    if (!text || sending || streaming) return;
    void submit({ commandId: sendCommandId(pending, text), text });
  };

  const onStop = () => {
    if (!streaming) return;
    conn.api
      .command(lessonId, { commandId: newCommandId(), kind: 'turn.cancel', turnId: streaming.id })
      .catch((err: Error) => setSendError(err.message));
  };

  const canSend = !!draft.trim() && !sending && !streaming;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={1} testID="lesson-title">{state?.title ?? 'Loading…'}</Text>
        <View style={styles.conn}>
          <View style={[styles.dot, { backgroundColor: connection === 'live' ? colors.ok : colors.warnText }]} />
          <Text style={styles.meta}>{connection === 'live' ? 'Live' : connection === 'connecting' ? 'Connecting' : 'Reconnecting'}</Text>
        </View>
      </View>
      <ScrollView
        ref={scroller}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: false })}>
        {error && <Text style={[styles.status, styles.statusFailed]}>{error}</Text>}
        {state && items.length === 0 && <Text style={styles.empty}>Ask anything to begin.</Text>}
        {items.map((item) => (
          <Item
            key={item.kind === 'message' ? item.message.id : `${item.kind}-${item.kind === 'status' ? item.turn.id : item.turnId}`}
            item={item}
          />
        ))}
      </ScrollView>
      <View style={styles.composer}>
        {sendError && (
          <View style={styles.sendError}>
            <Text style={styles.sendErrorText}>{sendError}</Text>
            {pending && !sending && (
              <Pressable onPress={() => void submit(pending)} accessibilityRole="button" accessibilityLabel="Retry">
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
              if (pending && val.trim() !== pending.text) setPending(null);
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
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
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
  status: { fontSize: 12, color: colors.warnText, backgroundColor: colors.warnBg, padding: 8, borderRadius: 6 },
  statusFailed: { color: colors.errorText, backgroundColor: colors.errorBg },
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
