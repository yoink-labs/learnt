import { Prose } from "./markdown/Prose";
import React, { useEffect, useRef, useState } from 'react';
import { Clipboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  errorText, FOCUS_BUNDLE_PROMPT_LIMIT, initialFocusBundleSelection, initialSharedStudyTiming, Intents,
  sharedStudyPrompts, STUDY_DAYS, STUDY_SHARE_MAX_BYTES, studyPrerequisiteSummary, studySourceDates, toggleFocusBundleLesson,
  type FocusBundleOptions, type FocusBundleSelection, type StudyShare, type StudyPlan, type StudyTiming,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import type { colors as themeColors } from './theme';

export function StudySharing({ conn, plan, colors, scale, onImport }: {
  conn: Pick<HostConnection, 'api'>;
  plan: StudyPlan | null;
  colors: typeof themeColors;
  scale: number;
  onImport(goalId: string): void;
}) {
  const styles = makeStyles(colors, scale);
  const [mode, setMode] = useState<'import' | 'export' | null>(null);
  const [selection, setSelection] = useState<FocusBundleSelection | null>(null);
  const [options, setOptions] = useState<FocusBundleOptions | null>(null);
  const [optionsError, setOptionsError] = useState('');
  const [share, setShare] = useState<StudyShare | null>(null);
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
    void conn.api.focusBundleOptions(goalId).then(
      (value) => { if (current) setOptions(value); },
      (failure: unknown) => { if (current) setOptionsError(errorText(failure)); },
    );
    return () => { current = false; };
  }, [conn, mode, goalId]);
  useEffect(() => {
    if (mode !== 'export' || !goalId || !selection?.activityIds.length) return;
    let current = true;
    void conn.api.exportFocusBundle(goalId, selection).then(
      (value) => { if (current) setShare(value); },
      (failure: unknown) => { if (current) setError(errorText(failure)); },
    );
    return () => { current = false; };
  }, [conn, mode, goalId, selection]);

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
      if (text.length > STUDY_SHARE_MAX_BYTES) {
        throw new Error('Choose a bundle or plan under 512 KB.');
      }
      const value = await conn.api.previewStudy(JSON.parse(text));
      if (value.timeline.kind === 'flexible') {
        const settings = await conn.api.settings().catch(() => undefined);
        setTiming(initialSharedStudyTiming(value, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', settings));
      }
      setShare(value);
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
        const { result } = await conn.api.studyCommand({ kind: 'study.import', commandId, ...input });
        reset(() => setMode(null));
        onImport(result.goalId);
      });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  const dates = share?.timeline.kind === 'fixed' ? share.timeline.dates : undefined;
  const milestones = share?.version === 2 ? share.milestoneIds : [];
  const activePrompt = share?.version === 2 ? share.activePrompt : 0;
  const button = (title: string, press: () => void, disabled = busy) =>
    <Pressable accessibilityRole="button" disabled={disabled} onPress={press}><Text style={[styles.link, disabled && styles.disabled]}>{title}</Text></Pressable>;
  function choice(title: string, checked: boolean, press: () => void, disabled = false, label = title) {
    return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked, disabled }}
      disabled={disabled} onPress={press}>
      <Text style={[styles.link, disabled && styles.disabled]}>{checked ? '☑' : '☐'} {title}</Text>
    </Pressable>;
  }
  const change = (next: FocusBundleSelection) => reset(() => setSelection(next));

  return <View style={styles.panel}>
    <View style={styles.row}>
      {button('Import bundle', () => reset(() => setMode(mode === 'import' ? null : 'import')))}
      {plan?.proposal && button('Export bundle', () => reset(() => {
        setSelection(initialFocusBundleSelection(plan));
        setOptions(null);
        setOptionsError('');
        setMode(mode === 'export' ? null : 'export');
      }))}
    </View>
    {mode === 'import' && <>
      <Text style={styles.body}>Copy a learnt bundle or study plan to preview it here.</Text>
      {button('Preview from clipboard', () => void preview())}
    </>}
    {mode === 'export' && selection && <>
      <Text style={styles.heading}>Schedule</Text>
      <View style={styles.row}>
        {(['flexible', 'fixed'] as const).map((schedule) => <Pressable key={schedule} accessibilityRole="radio"
          accessibilityState={{ checked: schedule === selection.schedule }} onPress={() => change({ ...selection, schedule })}>
          <Text style={styles.link}>{schedule === selection.schedule ? '◉' : '○'} {schedule === 'fixed' ? 'Fixed dates' : 'Flexible'}</Text>
        </Pressable>)}
      </View>
      {options?.hasGuidance && choice('Include focus guidance', selection.guidance, () => change({ ...selection, guidance: !selection.guidance }))}
      <Text style={styles.heading}>Lessons in plan order</Text>
      {plan?.items.map(({ id, title }) => {
        const included = selection.activityIds.includes(id);
        const milestone = selection.milestoneIds.includes(id);
        return <View key={id} style={styles.lessonChoice}>
          {choice(title, included, () => change(toggleFocusBundleLesson(selection, id)))}
          {choice('Milestone', milestone, () => change({ ...selection, milestoneIds: milestone
            ? selection.milestoneIds.filter((item) => item !== id) : [...selection.milestoneIds, id] }), !included, `Milestone for ${title}`)}
        </View>;
      })}
      <Text style={styles.heading}>Reusable prompts</Text>
      {!!optionsError && <Text accessibilityRole="alert" style={styles.error}>{optionsError}</Text>}
      {!options && !optionsError && <Text style={styles.meta}>Loading prompts…</Text>}
      {options?.prompts.map(({ id, title }) => {
        const included = selection.promptIds.includes(id);
        return <View key={id}>{choice(`${title}${id === options.activePromptId ? ' · Active for this focus' : ''}`,
          included, () => change({ ...selection, promptIds: included
            ? selection.promptIds.filter((item) => item !== id) : [...selection.promptIds, id] }),
          !included && selection.promptIds.length >= FOCUS_BUNDLE_PROMPT_LIMIT)}</View>;
      })}
      {!selection.activityIds.length ? <Text style={styles.meta}>Select at least one lesson.</Text>
        : !share && !error && <Text style={styles.meta}>Loading export preview…</Text>}
    </>}
    {share && <>
      <Text accessibilityRole="header" style={styles.heading}>Preview</Text>
      <Text accessibilityRole="header" style={styles.heading}>{share.target.title}</Text>
      <Text style={styles.meta}>{dates ? `Fixed calendar · Target ${share.target.deadline} · ${share.target.timezone}`
        : 'Flexible schedule · Activities are placed before the recipient’s deadline.'}</Text>
      {share.proposal.activities.map((item, index) => <Text key={item.id} style={styles.body}>
        {index + 1}. {item.title} · {item.minutes} min{dates && ` · ${dates[item.id] ?? 'Unscheduled'}`}{milestones.includes(item.id) && ' · Milestone'}
        {studyPrerequisiteSummary(item, share.proposal.activities, mode === 'export' ? plan?.items : undefined)
          .map((line) => <Text key={line} style={styles.meta}>{'\n'}{line}</Text>)}
        {item.sourceIndexes.map((sourceIndex) => {
          const source = share.proposal.sources[sourceIndex]!;
          return <Text key={sourceIndex} style={styles.meta}>
            {'\n'}{[source.title, studySourceDates(source)].filter(Boolean).join(' · ')}
          </Text>;
        })}
      </Text>)}
      {sharedStudyPrompts(share).map(({ title, text }, index) => <Text key={index} style={styles.body}>
        {title}{index === activePrompt ? ' · Active prompt' : ' · Library prompt'}{details && `\n${text}`}
      </Text>)}
      {share.guidance && <Text style={styles.body}>Focus guidance{details && `\n${share.guidance}`}</Text>}
      {button(details ? 'Hide plan details' : 'Show plan details', () => setDetails(!details))}
      {details && <>
        <Text style={styles.body}>{share.target.description}</Text>
        <Prose style={styles.body} text={share.proposal.summary} />
        {share.proposal.activities.map((item) => <View key={item.id}><Prose style={styles.body} text={item.title} /><Prose style={styles.body} text={item.description} /></View>)}
        {share.proposal.sources.map((source, index) => <Text key={index} style={styles.meta}>
          {[source.title, studySourceDates(source), source.url].filter(Boolean).join(' · ')}
        </Text>)}
      </>}
      {timing && <>
        <Text style={styles.body}>Target date · {timing.timezone}</Text>
        <TextInput accessibilityLabel="Target date" editable={!busy} placeholder="YYYY-MM-DD" placeholderTextColor={colors.tertiary} style={styles.input}
          value={timing.deadline} onChangeText={(deadline) => setTiming({ ...timing, deadline })} />
        <Text style={styles.body}>Minutes available each week</Text>
        <View style={styles.row}>{STUDY_DAYS.map((day, index) => <View key={day}>
          <Text style={styles.meta}>{day}</Text>
          <TextInput accessibilityLabel={`${day} minutes`} editable={!busy} style={styles.input} keyboardType="numeric"
            value={String(timing.availability[index])} onChangeText={(value) => {
              if (/^\d{0,4}$/.test(value)) setTiming({
                ...timing, availability: timing.availability.map((minutes, current) => current === index ? Number(value) : minutes),
              });
            }} />
        </View>)}</View>
      </>}
      <Text style={styles.meta}>The recipient starts with their own learning history.</Text>
      {mode === 'import' ? button('Import into my library', () => void install()) : button('Copy bundle', () => {
        Clipboard.setString(JSON.stringify(share));
        setNotice('Bundle copied.');
      })}
    </>}
    {!!notice && <Text style={styles.meta}>{notice}</Text>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}

function makeStyles(colors: typeof themeColors, scale: number) { return StyleSheet.create({
  panel: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 12, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  lessonChoice: { gap: 4, paddingBottom: 5 },
  heading: { color: colors.text, fontSize: 15 * scale, fontWeight: '600' },
  body: { color: colors.text, fontSize: 13 * scale },
  meta: { color: colors.secondary, fontSize: 12 * scale },
  link: { color: colors.tutorInk, fontSize: 13 * scale },
  disabled: { opacity: 0.55 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 5, padding: 5, color: colors.text, minWidth: 50, alignSelf: 'flex-start' },
  error: { color: colors.errorText, fontSize: 12 * scale },
}); }
