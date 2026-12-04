import React, { useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { assessmentReadiness, errorText, Intents, SKILL_STATUS_TEXT, STUDY_SOURCE_LABEL, type StudyPlan } from '@learnt/protocol';
import { StudySharing } from './StudySharing';
import type { HostConnection } from './host';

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
  const [error, setError] = useState<string | null>(null);

  const sharing = <StudySharing key={plan?.id ?? 'empty'} conn={conn} plan={plan} colors={colors} scale={scale} onImport={refresh} />;
  if (!plan) return <ScrollView contentContainerStyle={styles.page}>
    {sharing}<Text style={styles.meta}>Create a study goal in the browser to see it here.</Text>
  </ScrollView>;

  const readiness = assessmentReadiness(plan);
  const start = (lessonId: string | null, activityId?: string) => {
    if (lessonId) return onOpen(lessonId);
    const intent = JSON.stringify([plan.id, activityId]);
    if (intents.current.busy(intent)) return;
    setBusy(true);
    setError(null);
    void intents.current.once(intent, async (commandId) => {
      const receipt = await conn.api.studyCommand({ kind: 'study.start', goalId: plan.id, activityId, commandId });
      if (receipt.result.sessionLessonId) onOpen(receipt.result.sessionLessonId);
    }).catch((err: unknown) => setError(errorText(err))).finally(() => setBusy(false));
  };

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Text accessibilityRole="header" style={styles.title}>{plan.title}</Text>
      <Text style={styles.meta}>Target {plan.deadline} · {plan.timezone}{plan.sharedSchedule === 'fixed' && ' · Fixed calendar'}</Text>
      {sharing}
      {plan.proposal ? <>
        <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.heading}>Research and sources</Text>
          <Text style={styles.body}>{plan.proposal.summary}</Text>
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
          {plan.sharedSchedule !== 'fixed' && <Text style={styles.meta}>{readiness.remainingMinutes} min planned · {plan.availableMinutes} min available before the deadline</Text>}
          {!!readiness.missing.length && <Text style={styles.meta}>Still untested: {readiness.missing.join(', ')}</Text>}
          {plan.items.map((item) => (
            <View key={item.id} style={styles.item}>
              <Text style={styles.body}>{item.title}</Text>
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
  item: { borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 7, gap: 2 },
  button: { alignSelf: 'flex-start', backgroundColor: colors.primary, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 8 },
  buttonText: { color: colors.onPrimary, fontWeight: '600' },
  busy: { opacity: 0.55 },
  error: { color: colors.errorText, fontSize: 12 * scale },
}); }
