import { Prose } from "./markdown/Prose";
import React, { useState } from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import {
  COACHING_SWITCHES, DELETE_FOCUS_MESSAGE, groupStudyTime, lessonDeletionImpact, intervalText, PACE_LABEL, parseIntervalText, SET_BY_LABEL, settingLabel,
  STUDY_NUMBERS, studyDuration, studyMinutesInput, studyTargetLabel, TEACHING_CHOICES, TOPIC_PACES, type LearningSettings,
  type LearningItem, type LessonDeletionPreview, type ObservationView, type SettingsEdit, type SettingsSnapshot, type TopicLearning,
} from '@learnt/protocol';
import type { colors } from './theme';

type Styles = ReturnType<typeof design>;
type Open = (lesson: string, message?: string, goal?: boolean) => void;
type Save = (edit: SettingsEdit, sequence?: number) => Promise<boolean>;
const topicName = (topic: string) => topic === 'gps' ? 'GPS' : settingLabel(topic);

function Action({ label, act, styles, locked = false }: { label: string; act: () => void; styles: Styles; locked?: boolean }) {
  return <Pressable accessibilityRole="button" disabled={locked} onPress={act} style={[styles.action, locked && styles.disabled]}>
    <Text style={styles.text}>{label}</Text>
  </Pressable>;
}

function Editor({ label, value, version, styles, locked, commit, numeric, button = 'Save' }: {
  label: string; value: string; version: number; styles: Styles; locked: boolean;
  commit: (value: string, base: number) => Promise<boolean>;
  numeric?: boolean; button?: string;
}) {
  const [draft, setDraft] = useState<{ text: string; version: number } | null>(null);
  const [error, setError] = useState('');
  const save = async () => {
    setError('');
    try { if (draft && await commit(draft.text, draft.version)) setDraft(null); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Unable to save.'); }
  };
  return <View style={styles.block}>
    <Text style={styles.meta}>{label}</Text>
    <View style={styles.row}>
      <TextInput accessibilityLabel={label} style={styles.input} value={draft?.text ?? value}
        editable={!locked} keyboardType={numeric ? 'number-pad' : 'default'}
        onChangeText={(text) => setDraft({ text, version: draft?.version ?? version })} onSubmitEditing={() => void save()} />
      <Action label={button} styles={styles} locked={locked || !draft} act={() => void save()} />
    </View>
    {draft && draft.version !== version && <Action label="Reload saved value" styles={styles} locked={locked} act={() => { setDraft(null); setError(''); }} />}
    {error !== '' && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}

function Evidence({ view, open, styles, locked }: { view: ObservationView; open: Open; styles: Styles; locked: boolean }) {
  const [expanded, setExpanded] = useState(false);
  return <View style={styles.block}>
    <Action label={expanded ? 'Hide evidence' : `View evidence · ${view.lessonTitle}`} styles={styles} act={() => setExpanded(!expanded)} />
    {expanded && <>
      {view.evidence.map((item) => <Prose key={item.ref.id} style={styles.text} text={item.summary} />)}
      {view.exchanges.map(({ turnId, learner, tutor }) => <View key={turnId} style={styles.block}>
        {learner && <Text style={styles.text}>You · {learner.text}</Text>}
        {tutor && <View><Text style={styles.meta}>Tutor</Text><Prose style={styles.text} text={tutor.text} /></View>}
      </View>)}
      {!!view.history.length && <View><Text style={styles.meta}>Earlier interpretations</Text>{view.history.map((note, i) => <Prose key={i} style={styles.meta} text={note.interpretation} />)}</View>}
      <Action label="Open supporting lesson" styles={styles} locked={locked}
        act={() => open(view.current.lessonId, view.current.messageId ?? view.exchanges[0]?.learner?.id ?? undefined)} />
    </>}
  </View>;
}

function Topic({ data, save, sequence, locked, open, styles }: {
  data: TopicLearning; save: Save; sequence: number; locked: boolean; open: Open; styles: Styles;
}) {
  const [pace, setPace] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  return <View style={styles.block}>
    <View style={[styles.card, data.setBy === 'tutor' && styles.tutor]}>
      <Text style={styles.title}>{topicName(data.topic)} pace · {data.pace ? PACE_LABEL[data.pace] : 'Unknown'}</Text>
      <Text style={styles.meta}>Topic · {SET_BY_LABEL[data.setBy]}</Text>
      {data.paceEvidence && <Evidence view={data.paceEvidence} open={open} styles={styles} locked={locked} />}
      <View style={styles.row}>
        <Action label={pace ? 'Close pace editor' : 'Edit pace'} styles={styles} locked={locked} act={() => setPace(!pace)} />
        {data.pace && <Action label="Revert pace" styles={styles} locked={locked} act={() =>
          void save({ kind: 'learning.pace_revert', topic: data.topic, evidenceId: data.setBy === 'tutor' ? data.paceEvidence?.current.id ?? null : null })} />}
        {(data.pace || data.observations.length > 0) && <Action label="Reset topic" styles={styles} locked={locked}
          act={() => void save({ kind: 'learning.topic_reset', topic: data.topic })} />}
      </View>
      {pace && <View style={styles.row}>{TOPIC_PACES.map((value) => <Action key={value} label={PACE_LABEL[value]} styles={styles} locked={locked}
        act={() => void save({ kind: 'learning.pace', topic: data.topic, pace: value }).then((ok) => { if (ok) setPace(false); })} />)}</View>}
    </View>
    {data.observations.map((view) => {
      const note = view.current;
      const by = view.settingsEdited || note.kind === 'correction' ? 'learner' : 'tutor';
      return <View key={note.id} style={[styles.card, by === 'tutor' && styles.tutor]}>
        <Text style={styles.title}>{note.skill.label}</Text>
        <Text style={styles.meta}>Topic · {SET_BY_LABEL[by]}</Text>
        {editing === note.id ? <Editor label="Observation" value={note.interpretation} version={sequence} styles={styles} locked={locked}
          commit={(interpretation, base) => save({ kind: 'learning.observation_edit', id: note.id, interpretation }, base)} /> :
          <Prose style={styles.text} text={note.interpretation} />}
        <Evidence view={view} open={open} styles={styles} locked={locked} />
        <View style={styles.row}>
          <Action label={editing === note.id ? 'Close observation editor' : 'Edit observation'} styles={styles} locked={locked}
            act={() => setEditing(editing === note.id ? null : note.id)} />
          <Action label="Revert observation" styles={styles} locked={locked} act={() => void save({ kind: 'learning.observation_revert', id: note.id })} />
        </View>
      </View>;
    })}
  </View>;
}

export interface LessonDeletion {
  preview(id: string): Promise<LessonDeletionPreview>;
  remove(id: string, confirmation: string): Promise<boolean>;
}

function LifecycleRow({ item, kind, save, locked, open, styles, deletion }: {
  item: LearningItem; kind: 'lesson' | 'focus'; save: Save; locked: boolean; open: Open; styles: Styles; deletion: LessonDeletion;
}) {
  const [preview, setPreview] = useState<LessonDeletionPreview | null>(null);
  const [confirmFocus, setConfirmFocus] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const lesson = kind === 'lesson';
  const confirming = !!preview || confirmFocus;
  const startDelete = async () => {
    setError('');
    if (!lesson) {
      setConfirmFocus(true);
      return;
    }
    setLoading(true);
    try { setPreview(await deletion.preview(item.id)); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not check this lesson.'); }
    finally { setLoading(false); }
  };
  const remove = async () => {
    if (preview) {
      await deletion.remove(item.id, preview.confirmation);
      setPreview(null);
    } else if (await save({ kind: 'learning.focus_delete', topic: item.id })) {
      setConfirmFocus(false);
    }
  };
  return <View style={styles.card}>
    <Text style={styles.title}>{lesson ? item.title : topicName(item.title)}</Text>
    <Text style={styles.meta}>{item.archived ? 'Archived' : 'Active'} {kind}</Text>
    <View style={styles.row}>
      {lesson && <Action label="Open" styles={styles} locked={locked} act={() => open(item.id)} />}
      <Action label={item.archived ? 'Restore' : 'Archive'} styles={styles} locked={locked || loading || confirming} act={() =>
        void save(lesson ? { kind: 'learning.lesson_archive', id: item.id, archived: !item.archived }
          : { kind: 'learning.focus_archive', topic: item.id, archived: !item.archived })} />
      {!confirming && <Action label={loading ? 'Checking lesson…' : 'Delete'} styles={styles} locked={locked || loading}
        act={() => void startDelete()} />}
    </View>
    {confirming && <View style={styles.block}>
      <Text style={styles.text}>{preview ? preview.blocked ?? lessonDeletionImpact(preview) : DELETE_FOCUS_MESSAGE}</Text>
      <View style={styles.row}>
        {!preview?.blocked && <Action label={lesson ? 'Delete lesson permanently' : 'Delete focus'} styles={styles} locked={locked}
          act={() => void remove()} />}
        <Action label="Cancel" styles={styles} locked={locked} act={() => { setPreview(null); setConfirmFocus(false); }} />
      </View>
    </View>}
    {error !== '' && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}

export function LearningSettingsView({ snapshot, section, save, correct, locked, open, palette, scale, deletion }: {
  snapshot: SettingsSnapshot; section: 'learning' | 'study-time'; save: Save; locked: boolean; open: Open;
  correct: (id: string, revision: number, minutes: number) => Promise<boolean>;
  palette: typeof colors; scale: number; deletion?: LessonDeletion;
}) {
  const styles = design(palette, scale);
  const [group, setGroup] = useState<'goal' | 'topic' | 'day'>('goal');
  const [lesson, setLesson] = useState<string | null>(null);
  const [choosingLesson, setChoosingLesson] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const data = snapshot.learning;
  if (!data) return <Text style={styles.meta}>These settings are unavailable on this host.</Text>;
  const attribution = (key: keyof LearningSettings['preferences']) => SET_BY_LABEL[data.preferenceSetBy[key] ?? 'default'];
  const toggle = (key: 'tracking' | 'reminders' | keyof typeof COACHING_SWITCHES, label: string) =>
    <View key={key} style={styles.row}>
      <Text style={styles.text}>{label} · {attribution(key)}</Text>
      <Switch accessibilityLabel={label} value={data.preferences[key]} disabled={locked}
        onValueChange={(value) => void save({ kind: 'learning.preference', key, value })} />
    </View>;
  const entry = data.time.find((item) => item.lessonId === lesson);

  if (section === 'learning') return <>
    <Text style={styles.title}>Per-topic pace & tutor observations</Text>
    {!data.topics.length && <Text style={styles.meta}>Topics appear after you start a lesson with an exercise.</Text>}
    {data.topics.map((item) => <Topic key={item.topic} data={item} save={save} sequence={snapshot.sequence} locked={locked} open={open} styles={styles} />)}
    <View style={styles.card}>
      <Text style={styles.title}>Coaching & preferences</Text>
      {toggle('watchAlong', COACHING_SWITCHES.watchAlong)}
      {toggle('hardPauses', COACHING_SWITCHES.hardPauses)}
      {(Object.keys(TEACHING_CHOICES) as (keyof typeof TEACHING_CHOICES)[]).map((key) => <View key={key} style={styles.block}>
        <Text style={styles.text}>{TEACHING_CHOICES[key].title} · {attribution(key)} · {settingLabel(data.preferences[key])}</Text>
        <View style={styles.row}>{TEACHING_CHOICES[key].choices.filter((value) => value !== data.preferences[key]).map((value) =>
          <Action key={value} label={settingLabel(value)} styles={styles} locked={locked}
            act={() => void save({ kind: 'learning.preference', key, value } as SettingsEdit)} />)}</View>
      </View>)}
    </View>
    <Text style={styles.title}>Study goals</Text>
    {data.goals.map((goal) => <View style={styles.card} key={goal.id}>
      <Text style={styles.title}>{goal.title} · {goal.archived ? 'Archived' : 'Active'}</Text>
      <View style={styles.row}>
        <Action label="Open goal" styles={styles} locked={locked} act={() => open(goal.id, undefined, true)} />
        <Action label={goal.archived ? 'Restore' : 'Archive'} styles={styles} locked={locked} act={() =>
          void save({ kind: 'learning.goal_archive', id: goal.id, revision: goal.revision, archived: !goal.archived })} />
        <Action label="Delete" styles={styles} locked={locked} act={() => setDeleting(goal.id)} />
      </View>
      {deleting === goal.id && <View style={styles.block}>
        <Text style={styles.text}>Remove this goal from planning? Its lessons and attempts stay in the library.</Text>
        <View style={styles.row}>
          <Action label="Delete goal" styles={styles} locked={locked} act={() =>
            void save({ kind: 'learning.goal_delete', id: goal.id, revision: goal.revision }).then((ok) => { if (ok) setDeleting(null); })} />
          <Action label="Cancel" styles={styles} act={() => setDeleting(null)} />
        </View>
      </View>}
    </View>)}
    {deletion && data.focuses && <>
      <Text style={styles.title}>Topic focuses</Text>
      {!data.focuses.length && <Text style={styles.meta}>No topic focuses yet.</Text>}
      {data.focuses.map((item) => <LifecycleRow key={item.id} kind="focus" item={item}
        save={save} open={open} locked={locked} styles={styles} deletion={deletion} />)}
    </>}
    <Text style={styles.title}>Lessons</Text>
    {deletion && data.lessons ? <>
      {!data.lessons.length && <Text style={styles.meta}>No lessons yet.</Text>}
      {data.lessons.map((item) => <LifecycleRow key={item.id} kind="lesson" item={item}
        save={save} open={open} locked={locked} styles={styles} deletion={deletion} />)}
    </> : data.time.filter((item) => !item.goalId).map((item) => <Action key={item.lessonId} styles={styles} locked={locked}
      label={`Open ${item.title}`} act={() => open(item.lessonId)} />)}
  </>;

  return <>
    <View style={styles.card}>
      <Text style={styles.title}>Tracking, targets & intervals</Text>
      {data.preferences.tracking ? toggle('tracking', 'Time tracking') : <>
        <Text style={styles.text}>Time tracking is off</Text>
        <Action styles={styles} label="Turn on" locked={locked} act={() => void save({ kind: 'learning.preference', key: 'tracking', value: true })} />
      </>}
      {(Object.keys(STUDY_NUMBERS) as (keyof typeof STUDY_NUMBERS)[]).map((key) => <Editor key={key}
        label={`${STUDY_NUMBERS[key].title} · ${attribution(key)}`} value={String(data.preferences[key])} version={snapshot.sequence}
        styles={styles} locked={locked} numeric commit={(value, base) =>
          save({ kind: 'learning.preference', key, value: value.trim() === '' ? null : Number(value) }, base)} />)}
      {toggle('reminders', 'Study reminders')}
      {data.goals.filter((goal) => !goal.archived).map((goal) => <Editor key={goal.id}
        label={`Review intervals · ${goal.title}`} value={intervalText(goal.intervals)} version={goal.revision} styles={styles}
        locked={locked} commit={(text, revision) => save({ kind: 'learning.review_intervals', id: goal.id, revision, intervals: parseIntervalText(text) })} />)}
    </View>
    <View style={styles.card}>
      <Text style={styles.title}>Recorded study time</Text>
      <Text style={styles.text}>{studyDuration(data.time.reduce((ms, item) => ms + item.activeMs, 0))} total · minutes:seconds</Text>
      {[studyTargetLabel(data.targetProgress.daily, 'Daily'), studyTargetLabel(data.targetProgress.weekly, 'Weekly')].map((label) =>
        label && <Text key={label} style={styles.meta}>{label}</Text>)}
      <View style={styles.row}>{(['goal', 'topic', 'day'] as const).map((key) =>
        <Action key={key} styles={styles} label={`By ${key}`} locked={key === group} act={() => setGroup(key)} />)}</View>
      {groupStudyTime(data.time.filter((item) => item.activeMs > 0), group, data.goals).map(([label, ms]) =>
        <Text key={label} style={styles.text}>{label} · {studyDuration(ms)}</Text>)}
      <Action label={entry ? `Change lesson · ${entry.title}` : 'Choose a lesson to correct'} styles={styles} locked={locked}
        act={() => setChoosingLesson(!choosingLesson)} />
      {choosingLesson && <View style={styles.row}>{data.time.map((item) =>
        <Action key={item.lessonId} label={item.title} styles={styles} locked={locked} act={() => { setLesson(item.lessonId); setChoosingLesson(false); }} />)}</View>}
      {entry && <Editor key={entry.lessonId} label={`Recorded minutes for ${entry.title}`} value={String(Math.floor(entry.activeMs / 60_000))}
        version={entry.revision} styles={styles} locked={locked} numeric button="Save correction"
        commit={(text, revision) => correct(entry.lessonId, revision, studyMinutesInput(text))} />}
    </View>
  </>;
}

const design = (c: typeof colors, scale: number) => StyleSheet.create({
  block: { gap: 6 },
  card: { borderWidth: 1, borderColor: c.hairline, borderRadius: 6, padding: 10, gap: 7, backgroundColor: c.subtle },
  tutor: { borderLeftWidth: 3, borderLeftColor: c.tutorInk },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  text: { color: c.text, fontSize: 13 * scale },
  title: { color: c.text, fontSize: 14 * scale, fontWeight: '600' },
  meta: { color: c.secondary, fontSize: 11 * scale },
  error: { color: c.errorText, fontSize: 12 * scale },
  input: { borderWidth: 1, borderColor: c.border, borderRadius: 6, padding: 5, flex: 1, minWidth: 120, color: c.text, fontSize: 13 * scale },
  action: { borderWidth: 1, borderColor: c.border, borderRadius: 6, alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 5, backgroundColor: c.canvas },
  disabled: { opacity: 0.5 },
});
