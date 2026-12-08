/** Home (S05) at phone width: "What are you curious about?", Continue (with this phone's unsent draft), lessons. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { errorText, HttpError, newCommandId, tutorLabel, type Lesson, type PairedHost } from '@learnt/protocol';
import type { Session } from '../App.ios';
import { RelaySetup, RouteControl } from './RouteControl';
import { store } from './store';
import { continueCard, relativeTime, titleFromQuestion, type ContinueCard } from './text';
import { colors } from '../theme';
import { Prose } from '../markdown/Prose';

const HOME_DRAFT = 'learnt.draft.home';

interface Props {
  session: Session;
  onOpen: (lessonId: string) => void;
  onSettings: () => void;
  onStudy: () => void;
  onRevoked: () => void;
  onUnpair: (message: string | null) => void;
  onRelay: (paired: PairedHost) => Promise<void>;
}

export function HomeScreen({ session, onOpen, onSettings, onStudy, onRevoked, onUnpair, onRelay }: Props) {
  const { conn, clientId, demo, tutor } = session;
  const [lessons, setLessons] = useState<Lesson[] | null>(null);
  const [resume, setResume] = useState<ContinueCard | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // A question typed here survives a closed app: it has no lesson yet, so it stays on the phone.
  const [question, setQuestionState] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Stable IDs per attempt, so a retried start never creates two lessons or two messages.
  const ids = useRef({ lesson: newCommandId(), message: newCommandId() });

  const setQuestion = (text: string) => {
    setQuestionState(text);
    ids.current = { lesson: newCommandId(), message: newCommandId() };
    void (text ? store.setItem(HOME_DRAFT, text) : store.removeItem(HOME_DRAFT)).catch(() => {});
  };

  const load = useCallback(async () => {
    try {
      setLessons((await conn.api.lessons()).lessons);
      setLoadError(null);
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) return onRevoked();
      setLoadError(errorText(err));
    }
    conn.api.continuePreview(clientId).then((p) => setResume(continueCard(p)), () => {});
  }, [conn, clientId, onRevoked]);

  useEffect(() => {
    void load();
    void store.getItem(HOME_DRAFT).then((t) => t && setQuestionState(t), () => {});
  }, [load]);

  const start = async () => {
    const text = question.trim();
    if (!text || busy) return;
    const attempt = ids.current;
    setBusy(true);
    setError(null);
    try {
      const created = await conn.api.createLesson(titleFromQuestion(text), attempt.lesson);
      await conn.api.command(created.lessonId, { commandId: attempt.message, kind: 'message.send', text });
      if (ids.current === attempt) setQuestion('');
      onOpen(created.lessonId);
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) return onRevoked();
      setError(`${errorText(err)} Your question is still here — try again.`);
    } finally {
      setBusy(false);
    }
  };

  const tutorText = tutor
    ? tutor.readiness.ready
      ? `Tutor: ${tutorLabel({ demo, model: tutor.readiness.model, provider: tutor.readiness.provider })}${!demo && tutor.readiness.provider ? ` · ${tutor.readiness.provider} on the Mac` : ''}`
      : `Tutor not ready: ${tutor.readiness.detail ?? 'unknown reason'}`
    : '';

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void load().finally(() => setRefreshing(false));
          }}
        />
      }>
      <View style={styles.top}>
        <Text style={styles.brand} accessibilityRole="header">learnt</Text>
        <Pressable accessibilityRole="button" onPress={onStudy}>
          <Text style={styles.pairedLabel}>Study plans</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onSettings}>
          <Text style={styles.pairedLabel}>Settings</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Paired Mac"
          testID="settings"
          onPress={() =>
            Alert.alert(
              session.paired.hostName ?? 'Paired Mac',
              `${session.paired.baseUrl}\nFingerprint ${session.paired.fingerprint}`,
              [
                { text: 'Done', style: 'cancel' },
                {
                  text: 'Unpair this phone',
                  style: 'destructive',
                  onPress: () => onUnpair('Unpaired. To remove this phone from the Mac too, revoke it under Devices on the Mac.'),
                },
              ],
            )
          }>
          <Text style={styles.settings}>⚙︎</Text>
        </Pressable>
      </View>

      {conn.remote && <RouteControl remote={conn.remote} />}
      <RelaySetup session={session} onRelay={onRelay} />
      <Text style={styles.heading} accessibilityRole="header">What are you curious about?</Text>
      <View style={styles.ask}>
        <TextInput
          style={styles.askInput}
          editable={!busy}
          multiline
          value={question}
          onChangeText={setQuestion}
          placeholder="Ask a question, paste a passage, or enter a topic to start a lesson…"
          placeholderTextColor={colors.tertiary}
          accessibilityLabel="Your question"
          testID="home-question"
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <View style={styles.askBar}>
          <Text style={styles.meta} testID="home-tutor" numberOfLines={2}>{tutorText}</Text>
          <Pressable
            style={[styles.primary, (!question.trim() || busy) && styles.disabled]}
            disabled={!question.trim() || busy}
            onPress={() => void start()}
            accessibilityRole="button"
            testID="home-start">
            <Text style={styles.primaryText}>{busy ? 'Starting…' : 'Start lesson'}</Text>
          </Pressable>
        </View>
      </View>

      {resume && (
        <View style={styles.section} testID="continue">
          <Text style={styles.sectionTitle}>Continue</Text>
          <View style={styles.card}>
            <Text style={styles.meta}>
              {demo ? 'Demo lesson' : 'Curiosity lesson'}
              {resume.lastActivityAt ? ` · Last activity ${relativeTime(resume.lastActivityAt)}` : ''}
            </Text>
            <Text style={styles.cardTitle}>{resume.title}</Text>
            {resume.asked && (
              <Text style={styles.exchange}>
                <Text style={styles.who}>You asked </Text>“{resume.asked}”
              </Text>
            )}
            {resume.answer && (
              <View>
                <Text style={styles.who}>Tutor</Text>
                <Prose style={styles.exchangeMuted} text={resume.answer} numberOfLines={4} />
              </View>
            )}
            <View style={styles.cardFoot}>
              <Text style={styles.meta} testID={resume.draft ? 'continue-draft' : undefined} numberOfLines={2}>
                {resume.draft ? `● Unsent draft: “${resume.draft}”` : resume.note ?? ''}
              </Text>
              <Pressable style={styles.primary} onPress={() => onOpen(resume.lessonId)} accessibilityRole="button" testID="continue-button">
                <Text style={styles.primaryText}>Continue</Text>
              </Pressable>
            </View>
          </View>
        </View>
      )}

      {lessons && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Lessons</Text>
          {lessons.length === 0 && <Text style={styles.meta}>No lessons yet. Ask a question to start one.</Text>}
          {lessons.map((l) => (
            <Pressable key={l.id} style={styles.row} onPress={() => onOpen(l.id)} accessibilityRole="button" accessibilityLabel={l.title} testID={`lesson-${l.id}`}>
              <Text style={styles.rowTitle} numberOfLines={2}>{l.title}</Text>
              <Text style={styles.meta}>{relativeTime(l.updatedAt)}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {loadError && <Text style={styles.error}>{loadError}</Text>}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 20, gap: 14 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  pairedLabel: { color: colors.tutorInk, fontSize: 13 },
  brand: { fontSize: 34, fontWeight: '700', color: colors.text },
  settings: { fontSize: 24, color: colors.secondary, padding: 6 },
  heading: { fontSize: 22, fontWeight: '600', color: colors.text },
  ask: { backgroundColor: colors.subtle, borderRadius: 14, padding: 12, gap: 8 },
  askInput: { minHeight: 64, fontSize: 17, color: colors.text, textAlignVertical: 'top' },
  askBar: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  meta: { flex: 1, fontSize: 13, color: colors.secondary },
  error: { color: colors.errorText, fontSize: 14 },
  primary: { backgroundColor: colors.primary, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10 },
  primaryText: { color: colors.onPrimary, fontSize: 15, fontWeight: '600' },
  disabled: { opacity: 0.35 },
  section: { gap: 8, marginTop: 6 },
  sectionTitle: { fontSize: 13, fontWeight: '600', color: colors.secondary, textTransform: 'uppercase', letterSpacing: 0.5 },
  card: { backgroundColor: colors.subtle, borderRadius: 14, padding: 14, gap: 6 },
  cardTitle: { fontSize: 17, fontWeight: '600', color: colors.text },
  exchange: { fontSize: 15, color: colors.text },
  exchangeMuted: { fontSize: 15, color: colors.secondary },
  who: { fontWeight: '600', color: colors.text },
  cardFoot: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 4 },
  row: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, gap: 2 },
  rowTitle: { fontSize: 16, color: colors.text },
});
