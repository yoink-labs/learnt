import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { errorText, initialStudySchedule, Intents, STUDY_DAYS, studyDate } from '@learnt/protocol';
import type { HostConnection } from './host';
import type { colors as themeColors } from './theme';

export function StudyGoalForm({ conn, colors, scale, onSaved }: {
  conn: HostConnection;
  colors: typeof themeColors;
  scale: number;
  onSaved(goalId: string): void;
}) {
  const styles = makeStyles(colors, scale);
  const [schedule, setSchedule] = useState<{ timezone: string; availability: string[] }>();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [deadline, setDeadline] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const intents = useRef(new Intents());

  useEffect(() => {
    let current = true;
    void conn.api.settings().catch(() => undefined).then((settings) => {
      if (!current) return;
      const deviceTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const { timezone, availability } = initialStudySchedule(deviceTimezone, settings);
      setSchedule({ timezone, availability: availability.map(String) });
    });
    return () => { current = false; };
  }, [conn]);

  if (!schedule) return <Text style={styles.meta}>Loading your study schedule…</Text>;

  const submit = async () => {
    if (savingRef.current) return;
    const goal = title.trim();
    const date = deadline.trim();
    const dateMs = Date.parse(`${date}T00:00:00Z`);
    const availability = schedule.availability.map(Number);
    if (!goal) return setError('Enter a goal.');
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(dateMs)
      || new Date(dateMs).toISOString().slice(0, 10) !== date || date < studyDate(schedule.timezone)) {
      return setError('Enter a deadline today or later in YYYY-MM-DD format.');
    }
    if (schedule.availability.some((value, day) => !/^\d+$/.test(value.trim()) || availability[day]! > 1440)) {
      return setError('Enter whole minutes from 0 to 1440 for each day.');
    }
    const target = { title: goal, description: description.trim() || goal, deadline: date, timezone: schedule.timezone, availability };
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      await intents.current.once(JSON.stringify(target), async (commandId) => {
        const { result } = await conn.api.studyCommand({ kind: 'study.create', commandId, target });
        onSaved(result.goalId);
      });
    } catch (err) {
      setError(errorText(err));
      savingRef.current = false;
      setSaving(false);
    }
  };

  return <View style={styles.card}>
    <Text accessibilityRole="header" style={styles.title}>Create a study goal</Text>
    <Text style={styles.body}>Goal</Text>
    <TextInput accessibilityLabel="Goal" style={styles.input} editable={!saving} maxLength={120} value={title}
      onChangeText={(value) => { setError(''); setTitle(value); }} />
    <Text style={styles.body}>Goal details (optional)</Text>
    <TextInput accessibilityLabel="Goal details" style={[styles.input, styles.details]} editable={!saving} multiline maxLength={2400} value={description}
      onChangeText={(value) => { setError(''); setDescription(value); }} />
    <Text style={styles.body}>Deadline (YYYY-MM-DD)</Text>
    <TextInput accessibilityLabel="Deadline (YYYY-MM-DD)" style={styles.input} editable={!saving} value={deadline}
      onChangeText={(value) => { setError(''); setDeadline(value); }} />
    <Text accessibilityRole="header" style={styles.body}>Weekly availability</Text>
    <Text style={styles.meta}>Minutes you can study each day · {schedule.timezone}</Text>
    <View style={styles.days}>{[1, 2, 3, 4, 5, 6, 0].map((day) => <View key={day} style={styles.day}>
      <Text style={styles.body}>{STUDY_DAYS[day]}</Text>
      <TextInput accessibilityLabel={`${STUDY_DAYS[day]} study minutes`} style={styles.input} editable={!saving} keyboardType="number-pad"
        value={schedule.availability[day]} onChangeText={(value) => {
          setError('');
          setSchedule((previous) => previous && { ...previous, availability: previous.availability.map((minutes, index) => index === day ? value : minutes) });
        }} />
    </View>)}</View>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: saving, busy: saving }} disabled={saving}
      style={[styles.button, saving && styles.busy]} onPress={submit}>
      <Text style={styles.buttonText}>{saving ? 'Starting research…' : 'Research and build plan'}</Text>
    </Pressable>
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
  </View>;
}

function makeStyles(colors: typeof themeColors, scale: number) { return StyleSheet.create({
  card: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 14, gap: 8 },
  title: { color: colors.text, fontSize: 24 * scale, fontWeight: '600' },
  body: { color: colors.text, fontSize: 13 * scale },
  meta: { color: colors.secondary, fontSize: 12 * scale },
  input: { color: colors.text, fontSize: 13 * scale, borderColor: colors.border, borderWidth: 1, borderRadius: 4, padding: 6 },
  details: { minHeight: 56 * scale },
  days: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  day: { minWidth: 56 * scale, gap: 4 },
  button: { alignSelf: 'flex-start', backgroundColor: colors.primary, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 8 },
  buttonText: { color: colors.onPrimary, fontSize: 13 * scale, fontWeight: '600' },
  busy: { opacity: 0.55 },
  error: { color: colors.errorText, fontSize: 12 * scale },
}); }
