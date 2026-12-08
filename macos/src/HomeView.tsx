import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  dueStudyItems, errorText, Intents, studyReviewLabel, type CanvasObject, type ContinuePreview, type StudyPlan,
} from '@learnt/protocol';
import { plainProse } from '@learnt/protocol/markdown';
import { homeQuestionStorage } from './homeQuestionStorage';
import type { HostConnection } from './host';
import { Diagram } from './QuestionBankView';
import { startLesson } from './startLesson';
import { MAC_CLIENT, saveLocalLessonDrafts } from './useLessonDraft';

type DueAction = { kind: 'study.start'; goalId: string; activityId: string }
  | { kind: 'study.review'; goalId: string; activityId: string; step: number; fresh: boolean };

export function HomeView({ conn, windowId, plan, planError, revision, visible, colors, scale, onOpen, onSaved, onPlan }: {
  conn: HostConnection;
  windowId: string;
  plan?: StudyPlan | null;
  planError?: string;
  revision: number;
  visible: boolean;
  colors: typeof import('./theme').colors;
  scale: number;
  onOpen(lessonId: string): void;
  onSaved(): void;
  onPlan(goalId: string): void;
}) {
  const styles = makeStyles(colors, scale);
  const storage = useMemo(() => homeQuestionStorage(conn.recentLibrary?.fingerprint, windowId, conn), [conn, windowId]);
  const [question, setQuestionText] = useState<string>();
  const [preview, setPreview] = useState<ContinuePreview>();
  const [previewError, setPreviewError] = useState<string>();
  const [objects, setObjects] = useState<CanvasObject[]>([]);
  const [pending, setPending] = useState<'question' | 'due' | null>(null);
  const [questionError, setQuestionError] = useState<string>();
  const [dueError, setDueError] = useState<string>();
  const mounted = useRef(false);
  const navigation = useRef(0);
  const busy = useRef(false);
  const intents = useRef(new Intents());

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    // Settings covers Home without unmounting it. Opening Settings cancels automatic navigation
    // from an earlier Home action, even if Settings closes before the action completes.
    navigation.current++;
  }, [visible]);

  useEffect(() => {
    let active = true;
    const stop = storage.onClear((text) => setQuestionText((current) => current?.trim() === text ? '' : current));
    void storage.read().then((saved) => {
      if (active) setQuestionText(saved?.text ?? '');
    }, (err) => {
      if (!active) return;
      setQuestionText('');
      setQuestionError(errorText(err));
    });
    return () => { active = false; stop(); };
  }, [storage]);

  const setQuestion = (text: string) => {
    setQuestionText(text);
    setQuestionError(undefined);
    void storage.edit(text).catch((err) => { if (mounted.current) setQuestionError(errorText(err)); });
  };

  useEffect(() => {
    if (!visible) return;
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
  }, [conn, revision, visible]);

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
    if (!question?.trim() || busy.current || !visible) return;
    const startedAt = navigation.current;
    busy.current = true;
    setPending('question');
    setQuestionError(undefined);
    try {
      // Both command IDs must reach disk before the host can commit either command.
      const attempt = await storage.prepare(question);
      const id = await startLesson(conn.api, attempt.text, attempt);
      await storage.clear(attempt);
      if (mounted.current) {
        if (navigation.current === startedAt) onOpen(id);
        else onSaved();
      }
    } catch (err) {
      if (mounted.current) setQuestionError(`${errorText(err)} Your question is still here.`);
    } finally {
      busy.current = false;
      if (mounted.current) setPending(null);
    }
  };

  const openDue = async (lessonId: string | null, command: DueAction) => {
    if (busy.current || !visible) return;
    setDueError(undefined);
    if (lessonId) {
      onOpen(lessonId);
      return;
    }
    const startedAt = navigation.current;
    busy.current = true;
    setPending('due');
    try {
      await intents.current.once(JSON.stringify(command), async (commandId) => {
        const { result } = await conn.api.studyCommand({ ...command, commandId });
        if (mounted.current && result.sessionLessonId) {
          if (navigation.current === startedAt) onOpen(result.sessionLessonId);
          else onSaved();
        }
      });
    } catch (err) {
      if (mounted.current) setDueError(errorText(err));
    } finally {
      busy.current = false;
      if (mounted.current) setPending(null);
    }
  };

  const due = plan ? dueStudyItems(plan) : [];
  const reviews = plan && !plan.archivedAt
    ? plan.reviews.filter(({ status }) => status === 'due' || status === 'overdue') : [];
  const canStart = !!question?.trim() && pending === null;
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent} testID="mac-home">
      <View style={styles.page}>
        <View style={styles.section}>
          <Text style={styles.heading} accessibilityRole="header">What are you curious about?</Text>
          <View style={styles.card}>
            {question !== undefined && <TextInput style={styles.input} autoFocus={visible} multiline maxLength={20_000}
              editable={pending !== 'question'} value={question} onChangeText={setQuestion}
              placeholder="Ask a question or enter a topic…" placeholderTextColor={colors.tertiary}
              accessibilityLabel="Your question" testID="home-question" />}
            {questionError && <Text style={styles.error} accessibilityRole="alert">{questionError}</Text>}
            <Pressable accessibilityRole="button" testID="home-start"
              disabled={!canStart} onPress={() => void ask()}
              style={[styles.primary, !canStart && styles.disabled]}>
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
              {due.length === 0 && reviews.length === 0 && <Text style={styles.meta}>{plan.research === 'ready' ? 'Nothing due today.' : 'Open the study plan to see its progress.'}</Text>}
              {due.map((item) => (
                <View key={item.id} style={[styles.row, styles.dueItem]}>
                  <View style={styles.dueText}>
                    <Text style={styles.body}>{plainProse(item.title)}</Text>
                    <Text style={styles.meta}>{item.date === plan.today ? 'Due today' : `Overdue · ${item.date}`} · {item.minutes} min</Text>
                  </View>
                  <Pressable style={[styles.secondary, pending !== null && styles.disabled]} accessibilityRole="button"
                    accessibilityLabel={`${item.lessonId ? 'Resume' : 'Practice'} ${plainProse(item.title)}`}
                    disabled={pending !== null} testID={`home-due-${item.id}`}
                    onPress={() => void openDue(item.lessonId, { kind: 'study.start', goalId: plan.id, activityId: item.id })}>
                    <Text style={styles.body}>{item.lessonId ? 'Resume' : 'Practice'}</Text>
                  </Pressable>
                </View>
              ))}
              {reviews.map((review) => {
                const title = plainProse(review.title);
                const label = review.needsFresh ? 'Try a fresh problem' : review.lessonId ? 'Resume review' : 'Start review';
                return (
                  <View key={`${review.activityId}:${review.step}`} style={[styles.row, styles.dueItem]}>
                    <View style={styles.dueText}>
                      <Text style={styles.body}>{title}</Text>
                      <Text style={styles.meta}>Spaced review · {studyReviewLabel(review)}{review.status === 'overdue' ? ` · ${review.due}` : ''}</Text>
                    </View>
                    <Pressable style={[styles.secondary, pending !== null && styles.disabled]} accessibilityRole="button"
                      accessibilityLabel={`${label}: ${title}`} disabled={pending !== null}
                      testID={`home-review-${review.activityId}-${review.step}`}
                      onPress={() => void openDue(review.needsFresh ? null : review.lessonId, {
                        kind: 'study.review', goalId: plan.id, activityId: review.activityId, step: review.step, fresh: review.needsFresh,
                      })}>
                      <Text style={styles.body}>{label}</Text>
                    </Pressable>
                  </View>
                );
              })}
              {dueError && <Text style={styles.error} accessibilityRole="alert">{dueError}</Text>}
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
