import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { errorText, HttpError, type StudyGoalSummary, type StudyPlan } from '@learnt/protocol';
import type { HostConnection } from '../host';
import { StudySharing } from '../StudySharing';
import { colors } from '../theme';

export function StudySharingScreen({ conn, scale, onBack, onRevoked }: {
  conn: Pick<HostConnection, 'api'>;
  scale: number;
  onBack(): void;
  onRevoked(): void;
}) {
  const [goals, setGoals] = useState<StudyGoalSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [plan, setPlan] = useState<StudyPlan | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError('');
    void (async () => {
      const library = await conn.api.studyLibrary();
      const next = selected && library.active?.id !== selected ? await conn.api.studyPlan(selected) : library.active;
      if (current) {
        setGoals(library.goals);
        setPlan(next);
      }
    })().catch((failure: unknown) => {
      if (!current) return;
      if (failure instanceof HttpError && failure.status === 401) onRevoked();
      else setError(errorText(failure));
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [conn, selected, refresh, onRevoked]);

  const link = [styles.link, { fontSize: 15 * scale }];
  const meta = [styles.meta, { fontSize: 14 * scale }];
  return <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
    <Pressable accessibilityRole="button" onPress={onBack}><Text style={link}>‹ Home</Text></Pressable>
    <Text accessibilityRole="header" style={[styles.heading, { fontSize: 22 * scale }]}>Study plans</Text>
    {(goals.length > 1 || (!plan && goals.length > 0)) && <Pressable accessibilityRole="button" accessibilityState={{ expanded: choosing }}
      onPress={() => setChoosing(!choosing)}><Text style={link}>{choosing ? 'Close plan list' : 'Choose a plan'}</Text></Pressable>}
    {choosing && goals.map((goal) => <Pressable key={goal.id} accessibilityRole="button"
      accessibilityState={{ selected: plan?.id === goal.id }} onPress={() => { setSelected(goal.id); setChoosing(false); }}>
      <Text style={link}>{goal.title}{goal.archivedAt ? ' · Archived' : ''}</Text>
    </Pressable>)}
    {loading && <Text style={meta}>Opening study plan…</Text>}
    {!!error && <View>
      <Text accessibilityRole="alert" style={meta}>{error}</Text>
      <Pressable accessibilityRole="button" onPress={() => setRefresh((value) => value + 1)}><Text style={link}>Retry</Text></Pressable>
    </View>}
    {!loading && !error && <>
      {plan && <Text accessibilityRole="header" style={[styles.heading, { fontSize: 18 * scale }]}>{plan.title}</Text>}
      <StudySharing key={plan?.id ?? 'empty'} conn={conn} plan={plan} colors={colors} scale={scale}
        onImport={(id) => { setSelected(id); setChoosing(false); }} />
      {plan?.items.map(({ id, title, date, sharedWith, minutes }) => <View key={id} style={styles.item}>
        <Text style={[styles.heading, { fontSize: 15 * scale }]}>{title}</Text>
        <Text style={meta}>{date ?? sharedWith?.date ?? 'Unscheduled'} · {minutes} min{plan.milestoneIds?.includes(id) && ' · Milestone'}</Text>
      </View>)}
    </>}
  </ScrollView>;
}

const styles = StyleSheet.create({
  page: { padding: 16, gap: 12 },
  heading: { color: colors.text, fontWeight: '600' },
  link: { color: colors.tutorInk, paddingVertical: 5 },
  meta: { color: colors.secondary },
  item: { borderBottomWidth: 1, borderColor: colors.border, paddingVertical: 8, gap: 4 },
});
