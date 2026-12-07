import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  dueStudyItems, errorText, Intents, newCommandId, type CanvasObject, type ContinuePreview, type StudyItem, type StudyPlan,
} from '@learnt/protocol';
import { plainProse } from '@learnt/protocol/markdown';
import type { HostConnection } from './host';
import { Diagram } from './QuestionBankView';
import { startLesson } from './startLesson';
import { MAC_CLIENT, saveLocalLessonDrafts } from './useLessonDraft';

/**
 * The unsent Home question for each library, with the IDs of its last attempt. Home unmounts for
 * every other destination and for the offline screen, so this outlives the view until the app quits.
 */
const homeQuestions = new Map<string, { text: string; attempt?: { text: string; lesson: string; message: string } }>();

export function HomeView({ conn, plan, planError, revision, colors, scale, onOpen, onPlan }: {
  conn: HostConnection;
  plan?: StudyPlan | null;
  planError?: string;
  revision: number;
  colors: typeof import('./theme').colors;
  scale: number;
  onOpen(lessonId: string): void;
  onPlan(goalId: string): void;
}) {
  const styles = makeStyles(colors, scale);
  const library = conn.recentLibrary?.fingerprint ?? conn.hostUrl;
  const [question, setQuestionText] = useState(() => homeQuestions.get(library)?.text ?? '');
  const setQuestion = (text: string) => {
    setQuestionText(text);
    if (text) homeQuestions.set(library, { text, attempt: homeQuestions.get(library)?.attempt });
    else homeQuestions.delete(library);
  };
  const [preview, setPreview] = useState<ContinuePreview>();
  const [previewError, setPreviewError] = useState<string>();
  const [objects, setObjects] = useState<CanvasObject[]>([]);
  const [pending, setPending] = useState<'question' | 'practice' | null>(null);
  const [questionError, setQuestionError] = useState<string>();
  const [practiceError, setPracticeError] = useState<string>();
  const mounted = useRef(false);
  const busy = useRef(false);
  const intents = useRef(new Intents());

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const load = async () => {
      // Leaving a lesson can unmount its composer before the debounce has saved.
      await saveLocalLessonDrafts(conn).catch(() => {});
      try {
        const next = await conn.api.continuePreview(MAC_CLIENT);
        if (!active) return;
        setPreview(next);
        setPreviewError(undefined);
      } catch (err) {
        if (active) setPreviewError(errorText(err));
      }
    };
    void load();
    return () => { active = false; };
  }, [conn, revision]);

  const lesson = preview?.lesson;
  const lessonId = lesson?.id;
  useEffect(() => {
    let active = true;
    setObjects([]);
    if (lessonId) {
      void conn.api.snapshot(lessonId).then((snapshot) => {
        if (active) setObjects(snapshot.objects);
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [conn, lessonId, preview?.lastActivityAt]);

  const ask = async () => {
    const text = question.trim();
    if (!text || busy.current) return;
    // A retry of the same question, even after leaving Home, reuses the lesson a lost send created.
    const previous = homeQuestions.get(library)?.attempt;
    const attempt = previous?.text === text ? previous : { text, lesson: newCommandId(), message: newCommandId() };
    homeQuestions.set(library, { text: question, attempt });
    busy.current = true;
    setPending('question');
    setQuestionError(undefined);
    try {
      const id = await startLesson(conn.api, text, attempt);
      // A different question typed on a later visit to Home stays.
      if (homeQuestions.get(library)?.text.trim() === text) homeQuestions.delete(library);
      if (mounted.current) onOpen(id);
    } catch (err) {
      if (mounted.current) setQuestionError(`${errorText(err)} Your question is still here.`);
    } finally {
      busy.current = false;
      if (mounted.current) setPending(null);
    }
  };

  const openDue = async (goalId: string, item: StudyItem) => {
    if (busy.current) return;
    if (item.lessonId) {
      onOpen(item.lessonId);
      return;
    }
    busy.current = true;
    setPending('practice');
    setPracticeError(undefined);
    try {
      await intents.current.once(`${goalId}/${item.id}`, async (commandId) => {
        const { result } = await conn.api.studyCommand({ kind: 'study.start', commandId, goalId, activityId: item.id });
        if (mounted.current && result.sessionLessonId) onOpen(result.sessionLessonId);
      });
    } catch (err) {
      if (mounted.current) setPracticeError(errorText(err));
    } finally {
      busy.current = false;
      if (mounted.current) setPending(null);
    }
  };

  const due = plan ? dueStudyItems(plan) : [];
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} testID="mac-home">
      <View style={styles.page}>
        <View style={styles.section}>
          <Text style={styles.heading} accessibilityRole="header">What are you curious about?</Text>
          <View style={styles.card}>
            <TextInput style={styles.input} autoFocus multiline maxLength={20_000}
              editable={pending !== 'question'} value={question} onChangeText={setQuestion}
              placeholder="Ask a question or enter a topic…" placeholderTextColor={colors.tertiary}
              accessibilityLabel="Your question" testID="home-question" />
            {questionError && <Text style={styles.error} accessibilityRole="alert">{questionError}</Text>}
            <Pressable accessibilityRole="button" testID="home-start"
              disabled={!question.trim() || pending !== null} onPress={() => void ask()}
              style={[styles.primary, (!question.trim() || pending !== null) && styles.disabled]}>
              <Text style={styles.primaryText}>{pending === 'question' ? 'Starting…' : 'Start lesson'}</Text>
            </Pressable>
          </View>
        </View>

        {previewError && <Text style={styles.error} accessibilityRole="alert">{previewError}</Text>}
        {preview && lesson && (
          <View style={styles.section}>
            <Text style={styles.sectionTitle} accessibilityRole="header">Continue</Text>
            <View style={styles.card}>
              <Text style={styles.title} testID="home-continue-title">{lesson.title}</Text>
              {objects.length > 0 && <Diagram objects={objects} attempt={null} width={240} maxHeight={100}
                imageSource={conn.imageSource} testID="home-canvas-preview" accessibilityLabel="Saved canvas preview" />}
              {!!preview.lastLearner?.text && <Text style={styles.body} numberOfLines={2}>You asked “{preview.lastLearner.text}”</Text>}
              {!!preview.lastTutor?.text && <Text style={styles.meta} numberOfLines={2}>{plainProse(preview.lastTutor.text)}</Text>}
              {!!preview.draft.trim() && <Text style={styles.body} numberOfLines={2} testID="home-continue-draft">Unsent draft · {preview.draft}</Text>}
              <Pressable style={[styles.primary, pending !== null && styles.disabled]} accessibilityRole="button"
                disabled={pending !== null} onPress={() => onOpen(lesson.id)} testID="home-continue">
                <Text style={styles.primaryText}>Continue</Text>
              </Pressable>
            </View>
          </View>
        )}

        {planError && <Text style={styles.error} accessibilityRole="alert">{planError}</Text>}
        {plan && (
          <View style={styles.section}>
            <View style={styles.row}>
              <Text style={styles.sectionTitle} accessibilityRole="header">Due for your goal</Text>
              <Pressable accessibilityRole="button" onPress={() => onPlan(plan.id)}>
                <Text style={styles.link}>Open study plan</Text>
              </Pressable>
            </View>
            <View style={styles.card}>
              <Text style={styles.title}>{plan.title}</Text>
              {due.length === 0 && <Text style={styles.meta}>{plan.research === 'ready' ? 'Nothing due today.' : 'Open the study plan to see its progress.'}</Text>}
              {due.map((item) => (
                <View key={item.id} style={[styles.row, styles.dueItem]}>
                  <View style={styles.dueText}>
                    <Text style={styles.body}>{plainProse(item.title)}</Text>
                    <Text style={styles.meta}>{item.date === plan.today ? 'Due today' : `Overdue · ${item.date}`} · {item.minutes} min</Text>
                  </View>
                  <Pressable style={[styles.secondary, pending !== null && styles.disabled]} accessibilityRole="button"
                    accessibilityLabel={`${item.lessonId ? 'Resume' : 'Practice'} ${plainProse(item.title)}`}
                    disabled={pending !== null} testID={`home-due-${item.id}`} onPress={() => void openDue(plan.id, item)}>
                    <Text style={styles.body}>{item.lessonId ? 'Resume' : 'Practice'}</Text>
                  </Pressable>
                </View>
              ))}
              {practiceError && <Text style={styles.error} accessibilityRole="alert">{practiceError}</Text>}
            </View>
          </View>
        )}
      </View>
    </ScrollView>
  );
}

function makeStyles(colors: typeof import('./theme').colors, scale: number) {
  return StyleSheet.create({
    scroll: { flex: 1 },
    scrollContent: { padding: 28 },
    page: { width: '100%', maxWidth: 720, alignSelf: 'center', gap: 24 },
    section: { gap: 10 },
    heading: { fontSize: 28 * scale, fontWeight: '700', color: colors.text },
    sectionTitle: { fontSize: 17 * scale, fontWeight: '600', color: colors.text, flexShrink: 1 },
    title: { fontSize: 15 * scale, fontWeight: '600', color: colors.text },
    card: { padding: 14, gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 10, backgroundColor: colors.sidebar },
    input: { minHeight: 64, padding: 8, color: colors.text, fontSize: 14 * scale, backgroundColor: colors.canvas,
      borderWidth: 1, borderColor: colors.border, borderRadius: 6 },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
    dueItem: { paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.hairline },
    dueText: { flex: 1, gap: 3 },
    body: { fontSize: 13 * scale, color: colors.text },
    meta: { fontSize: 12 * scale, color: colors.secondary },
    link: { fontSize: 13 * scale, color: colors.text, textDecorationLine: 'underline' },
    primary: { alignSelf: 'flex-start', borderRadius: 6, paddingVertical: 7, paddingHorizontal: 12, backgroundColor: colors.primary },
    primaryText: { color: colors.onPrimary, fontSize: 13 * scale, fontWeight: '600' },
    secondary: { borderWidth: 1, borderColor: colors.border, borderRadius: 6, paddingVertical: 6, paddingHorizontal: 10 },
    disabled: { opacity: 0.5 },
    error: { color: colors.errorText, fontSize: 13 * scale },
  });
}
