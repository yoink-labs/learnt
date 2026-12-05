import { Prose } from "./markdown/Prose";
import React, { useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  assessmentReadiness, errorText, formatReviewIntervals, Intents, parseReviewIntervals, REVIEW_INTERVAL_HELP,
  SKILL_STATUS_TEXT, STUDY_SOURCE_LABEL, studyDuration, studyReviewLabel, type StudyCommand, type StudyPlan,
} from '@learnt/protocol';
import { StudySharing } from './StudySharing';
import type { HostConnection } from './host';

type WithoutId<T> = T extends unknown ? Omit<T, 'commandId'> : never;

export function StudyPlanView({ conn, plan, onOpen, onAssessment, refresh, colors, scale }: {
  conn: HostConnection;
  plan: StudyPlan | null;
  onOpen: (lessonId: string) => void;
  refresh(): void;
  colors: typeof import('./theme').colors;
  scale: number;
  onAssessment: (target: { runId: string; index: number }) => void;
}) {
  const styles = makeStyles(colors, scale);
  const intents = useRef(new Intents());
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<{ value: string; revision: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sharing = <StudySharing key={plan?.id ?? 'empty'} conn={conn} plan={plan} colors={colors} scale={scale} onImport={refresh} />;
  if (!plan) return <ScrollView contentContainerStyle={styles.page}>
    {sharing}<Text style={styles.meta}>Create a study goal in the browser to see it here.</Text>
  </ScrollView>;

  const readiness = assessmentReadiness(plan);
  const intervals = edit ? parseReviewIntervals(edit.value) : null;
  const run = (command: WithoutId<StudyCommand>) => {
    const intent = JSON.stringify(command);
    if (intents.current.busy(intent)) return;
    setBusy(true);
    setError(null);
    void intents.current.once(intent, async (commandId) => {
      const receipt = await conn.api.studyCommand({ ...command, commandId });
      if (receipt.result.sessionLessonId) onOpen(receipt.result.sessionLessonId);
      if (command.kind === 'study.review_intervals') setEdit(null);
    }).catch((err: unknown) => setError(errorText(err))).finally(() => {
      setBusy(false);
      refresh();
    });
  };

  const start = (lessonId: string | null, activityId?: string) => {
    if (lessonId) onOpen(lessonId);
    else run({ kind: 'study.start', goalId: plan.id, activityId });
  };

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text accessibilityRole="header" style={styles.title}>{plan.title}</Text>
      <Text style={styles.meta}>Target {plan.deadline} · {plan.timezone}{plan.sharedSchedule === 'fixed' && ' · Fixed calendar'}</Text>
      {sharing}
      {plan.proposal ? <>
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Research and sources</Text>
          <Prose style={styles.body} text={plan.proposal.summary} />
          {plan.proposal.sources.map((source, index) => (
            <Pressable key={index} accessibilityRole="link" onPress={() => {
              void Linking.openURL(source.url).catch(() => setError('The source link could not be opened.'));
            }}>
              <Text style={styles.link}>{source.title}</Text>
              <Text style={styles.meta}>{STUDY_SOURCE_LABEL[source.kind]}</Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>{plan.sharedSchedule === 'fixed' ? 'Shared calendar' : 'Study capacity'}</Text>
          <Text style={styles.body}>{readiness.judgment}</Text>
          <Text style={styles.meta}>{studyDuration(plan.activeStudyMs)} active study (min:sec)</Text>
          {plan.sharedSchedule !== 'fixed' && <Text style={styles.meta}>{readiness.remainingMinutes} min planned · {plan.availableMinutes} min available before the deadline</Text>}
          {!!readiness.missing.length && <Text style={styles.meta}>Still untested: {readiness.missing.join(', ')}</Text>}
          {plan.items.map((item) => (
            <View key={item.id} style={styles.item}>
              <Prose style={styles.body} text={item.title} />
              <Prose style={styles.meta} text={item.description} />
              <Text style={styles.meta}>
                {item.completed ? 'Completed' : item.date ?? 'Beyond capacity'} · {item.minutes} min · {SKILL_STATUS_TEXT[item.evidence.status]}
              </Text>
              {item.evidence.assessment && <Pressable accessibilityRole="link" onPress={() => onAssessment(item.evidence.assessment!)}>
                <Text style={styles.link}>View assessment submission</Text>
              </Pressable>}
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => start(item.lessonId, item.id)}>
                <Text style={styles.link}>{item.lessonId ? 'Open lesson' : 'Practice'}</Text>
              </Pressable>
            </View>
          ))}
        </View>
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Spaced reviews</Text>
          <Text style={styles.meta}>Review intervals · {formatReviewIntervals(plan.reviewIntervals)}</Text>
          {edit ? <>
            <TextInput style={styles.input} accessibilityLabel="Review intervals" value={edit.value}
              onChangeText={(value) => setEdit({ ...edit, value })} />
            <Text style={styles.meta}>{REVIEW_INTERVAL_HELP}</Text>
            {edit.revision !== plan.revision && <Text style={styles.error}>The plan changed. Reopen the editor for its current intervals.</Text>}
            <Pressable accessibilityRole="button" disabled={busy || !intervals || edit.revision !== plan.revision}
              onPress={() => intervals && run({ kind: 'study.review_intervals', goalId: plan.id, expectedRevision: edit.revision, intervals })}>
              <Text style={styles.link}>Save intervals</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy} onPress={() => setEdit(null)}><Text style={styles.link}>Cancel</Text></Pressable>
          </> : <Pressable accessibilityRole="button"
            onPress={() => setEdit({ value: formatReviewIntervals(plan.reviewIntervals), revision: plan.revision })}>
            <Text style={styles.link}>Edit intervals</Text>
          </Pressable>}
          {!plan.reviews.length && <Text style={styles.meta}>A graded practice, diagnostic, or assessment answer schedules your first review.</Text>}
          {plan.reviews.map((review) => <View style={styles.item} key={`${review.activityId}:${review.step}`}>
            <Prose style={styles.body} text={review.title} />
            <Text style={styles.meta}>{studyReviewLabel(review)} · {review.due}</Text>
            {review.lessonId && <Pressable accessibilityRole="link" onPress={() => {
              if (review.attemptId) {
                void Linking.openURL(`${conn.hostUrl}/#/lessons/${encodeURIComponent(review.lessonId!)}?attempt=${encodeURIComponent(review.attemptId)}`)
                  .catch((err: unknown) => setError(errorText(err)));
              } else onOpen(review.lessonId!);
            }}>
              <Text style={styles.link}>{review.attemptId ? 'View review attempt in browser' : 'Open review'}</Text>
            </Pressable>}
            {((!review.lessonId && (review.status === 'due' || review.status === 'overdue')) || review.needsFresh) &&
              <Pressable accessibilityRole="button" disabled={busy}
                onPress={() => run({ kind: 'study.review', goalId: plan.id, activityId: review.activityId, step: review.step, fresh: review.needsFresh })}>
                <Text style={styles.link}>{review.needsFresh ? 'Try a fresh problem' : 'Start review'}</Text>
              </Pressable>}
          </View>)}
        </View>
        <Pressable accessibilityRole="button" testID="study-diagnostic" onPress={() => start(plan.diagnosticLessonId)} disabled={busy}
          style={[styles.button, busy && styles.busy]}>
          <Text style={styles.buttonText}>{plan.diagnosticLessonId ? 'Open diagnostic' : busy ? 'Starting…' : 'Start diagnostic'}</Text>
        </Pressable>
      </> : <Text style={styles.body}>
        {plan.research === 'working' ? 'The tutor is researching your goal…' : 'Open the study plan in the browser to retry research.'}
      </Text>}
      {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    </ScrollView>
  );
}

function makeStyles(colors: typeof import('./theme').colors, scale: number) { return StyleSheet.create({
  page: { padding: 24, gap: 10 },
  title: { color: colors.text, fontSize: 24 * scale, fontWeight: '600' },
  heading: { color: colors.text, fontSize: 15 * scale, fontWeight: '600' },
  body: { color: colors.text, fontSize: 13 * scale },
  meta: { color: colors.secondary, fontSize: 12 * scale },
  link: { color: colors.tutorInk, fontSize: 13 * scale },
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 14, gap: 8 },
  input: { color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 4, padding: 6 },
  item: { borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 7, gap: 2 },
  button: { alignSelf: 'flex-start', backgroundColor: colors.primary, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 8 },
  buttonText: { color: colors.onPrimary, fontWeight: '600' },
  busy: { opacity: 0.55 },
  error: { color: colors.errorText, fontSize: 12 * scale },
}); }
