import { Prose } from "./markdown/Prose";
import React, { useEffect, useRef, useState } from 'react';
import { Clipboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  errorText, initialSharedStudyTiming, Intents, STUDY_DAYS, STUDY_SHARE_MAX_BYTES,
  type SharedStudyPlan, type StudyPlan, type StudySchedule, type StudyTiming,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import type { colors as themeColors } from './theme';

export function StudySharing({ conn, plan, colors, scale, onImport }: {
  conn: HostConnection;
  plan: StudyPlan | null;
  colors: typeof themeColors;
  scale: number;
  onImport(): void;
}) {
  const styles = makeStyles(colors, scale);
  const [mode, setMode] = useState<'import' | 'export' | null>(null);
  const [schedule, setSchedule] = useState<StudySchedule>(plan?.sharedSchedule ?? 'flexible');
  const [prompt, setPrompt] = useState(false);
  const [guidance, setGuidance] = useState(false);
  const [share, setShare] = useState<SharedStudyPlan | null>(null);
  const [timing, setTiming] = useState<StudyTiming | null>(null);
  const [details, setDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const intents = useRef(new Intents());
  const goalId = plan?.id;

  useEffect(() => {
    if (mode !== 'export' || !goalId) return;
    let current = true;
    void conn.api.exportStudy(goalId, schedule, prompt, guidance).then(
      (value) => { if (current) setShare(value); },
      (failure: unknown) => { if (current) setError(errorText(failure)); },
    );
    return () => { current = false; };
  }, [conn, mode, goalId, schedule, prompt, guidance]);

  function reset(update: () => void) {
    setShare(null);
    setTiming(null);
    setError('');
    setNotice('');
    update();
  }
  async function preview() {
    setBusy(true);
    setShare(null);
    setTiming(null);
    setError('');
    try {
      const text = await Clipboard.getString();
      if (text.length > STUDY_SHARE_MAX_BYTES || new Blob([text]).size > STUDY_SHARE_MAX_BYTES) {
        throw new Error('Choose a plan under 512 KB.');
      }
      const value = await conn.api.previewStudy(JSON.parse(text));
      setShare(value);
      if (value.timeline.kind === 'flexible') {
        setTiming(initialSharedStudyTiming(value, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'));
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  async function install() {
    if (!share || busy) return;
    const input = { share, timing: timing ?? undefined };
    setBusy(true);
    setError('');
    try {
      await intents.current.once(JSON.stringify(input), async (commandId) => {
        await conn.api.studyCommand({ kind: 'study.import', commandId, ...input });
        reset(() => setMode(null));
        onImport();
      });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const dates = share?.timeline.kind === 'fixed' ? share.timeline.dates : undefined;
  const button = (title: string, press: () => void, disabled = busy) =>
    <Pressable accessibilityRole="button" disabled={disabled} onPress={press}><Text style={[styles.link, disabled && styles.disabled]}>{title}</Text></Pressable>;

  return <View style={styles.panel}>
    <View style={styles.row}>
      {button('Import plan', () => reset(() => setMode(mode === 'import' ? null : 'import')))}
      {plan?.proposal && button('Export plan', () => reset(() => {
        setPrompt(false);
        setGuidance(false);
        setSchedule(plan.sharedSchedule ?? 'flexible');
        setMode(mode === 'export' ? null : 'export');
      }))}
    </View>
    {mode === 'import' && <>
      <Text style={styles.body}>Copy a learnt plan’s JSON to preview it here.</Text>
      {button('Preview plan from clipboard', () => void preview())}
    </>}
    {mode === 'export' && <>
      <Text style={styles.body}>Schedule · {schedule === 'flexible' ? 'Flexible' : 'Fixed dates'}</Text>
      <View style={styles.row}>
        {button('Flexible', () => reset(() => setSchedule('flexible')), schedule === 'flexible')}
        {button('Fixed dates', () => reset(() => setSchedule('fixed')), schedule === 'fixed')}
        {button(prompt ? 'Remove active prompt' : 'Include active prompt', () => reset(() => setPrompt(!prompt)))}
        {button(guidance ? 'Remove focus guidance' : 'Include focus guidance', () => reset(() => setGuidance(!guidance)))}
      </View>
      {guidance && share && !share.guidance && <Text style={styles.meta}>This focus has no saved guidance.</Text>}
    </>}
    {share && <>
      <Text accessibilityRole="header" style={styles.heading}>{share.target.title}</Text>
      <Text style={styles.meta}>{dates ? `Fixed calendar · Target ${share.target.deadline} · ${share.target.timezone}` : 'Flexible schedule'}</Text>
      {share.proposal.activities.map((item, index) => <Text key={item.id} style={styles.body}>
        {index + 1}. {item.title} · {item.minutes} min{dates && ` · ${dates[item.id] ?? 'Unscheduled'}`}
      </Text>)}
      {button(details ? 'Hide plan details' : 'Show plan details', () => setDetails(!details))}
      {details && <>
        <Text style={styles.body}>{share.target.description}</Text>
        <Prose style={styles.body} text={share.proposal.summary} />
        {share.proposal.activities.map((item) => <View key={item.id}><Prose style={styles.body} text={item.title} /><Prose style={styles.body} text={item.description} /></View>)}
        {share.proposal.sources.map((source) => <Text key={source.url} style={styles.meta}>{source.title} · {source.url}</Text>)}
        {share.prompt && <Text style={styles.body}>Prompt · {share.prompt.title}{'\n'}{share.prompt.text}</Text>}
        {share.guidance && <Text style={styles.body}>Focus guidance{'\n'}{share.guidance}</Text>}
      </>}
      {timing && <>
        <Text style={styles.body}>Target date · {timing.timezone}</Text>
        <TextInput accessibilityLabel="Target date" placeholder="YYYY-MM-DD" placeholderTextColor={colors.tertiary} style={styles.input}
          value={timing.deadline} onChangeText={(deadline) => setTiming({ ...timing, deadline })} />
        <Text style={styles.body}>Minutes available each week</Text>
        <View style={styles.row}>{STUDY_DAYS.map((day, index) => <View key={day}>
          <Text style={styles.meta}>{day}</Text>
          <TextInput accessibilityLabel={`${day} minutes`} style={styles.input} keyboardType="numeric"
            value={String(timing.availability[index])} onChangeText={(value) => {
              if (/^\d{0,4}$/.test(value)) setTiming({
                ...timing, availability: timing.availability.map((minutes, current) => current === index ? Number(value) : minutes),
              });
            }} />
        </View>)}</View>
      </>}
      <Text style={styles.meta}>The recipient starts with fresh attempts and tutor notes.</Text>
      {mode === 'import' ? button('Import into my library', () => void install()) : button('Copy plan JSON', () => {
        Clipboard.setString(JSON.stringify(share, null, 2));
        setNotice('Plan copied.');
      })}
    </>}
    {!!notice && <Text style={styles.meta}>{notice}</Text>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}

function makeStyles(colors: typeof themeColors, scale: number) { return StyleSheet.create({
  panel: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 12, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  heading: { color: colors.text, fontSize: 15 * scale, fontWeight: '600' },
  body: { color: colors.text, fontSize: 13 * scale },
  meta: { color: colors.secondary, fontSize: 12 * scale },
  link: { color: colors.tutorInk, fontSize: 13 * scale },
  disabled: { opacity: 0.55 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 5, padding: 5, color: colors.text, minWidth: 50, alignSelf: 'flex-start' },
  error: { color: colors.errorText, fontSize: 12 * scale },
}); }
