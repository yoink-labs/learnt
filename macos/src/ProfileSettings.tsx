import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SET_BY_LABEL, type ProfileKey, type SetBy, type SettingsEdit, type SettingsSnapshot } from '@learnt/protocol';
import type { colors } from './theme';

const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
type Save = (edit: SettingsEdit, sequence: number, reportError: (message: string) => void) => Promise<boolean>;
type Styles = ReturnType<typeof makeStyles>;

function Action({ label, disabled, run, styles }: { label: string; disabled: boolean; run: () => void; styles: Styles }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
    onPress={run} style={[styles.button, disabled && styles.disabled]}><Text style={styles.text}>{label}</Text></Pressable>;
}

function Attribution({ name, by, styles }: { name: string; by: SetBy; styles: Styles }) {
  return <View style={styles.row}>
    <Text style={styles.label}>{name}</Text><Text style={styles.pill}>Library</Text><Text style={styles.meta}>{SET_BY_LABEL[by]}</Text>
  </View>;
}

function Field({ label, value, sequence, commit, styles, locked, readOnly, help, by, reset, multiline, studyMinutes }: {
  label: string; value: string; sequence: number; styles: Styles; locked: boolean; readOnly: boolean;
  commit: (text: string, base: number, reportError: (message: string) => void) => Promise<boolean>;
  help?: string; by?: SetBy; reset?: (reportError: (message: string) => void) => void; multiline?: boolean; studyMinutes?: boolean;
}) {
  const [draft, setDraft] = useState<{ text: string; sequence: number } | null>(null);
  const [error, setError] = useState('');
  const stale = draft !== null && draft.sequence !== sequence;
  const save = async () => {
    if (!draft || locked || stale) return;
    setError('');
    if (await commit(draft.text, draft.sequence, setError)) setDraft(null);
  };

  return <View style={styles.field}>
    {by ? <Attribution name={label} by={by} styles={styles} /> : <Text style={styles.label}>{label}</Text>}
    {help && <Text style={styles.meta}>{help}</Text>}
    <TextInput accessibilityLabel={studyMinutes ? `${label} study minutes` : label}
      value={readOnly ? value : draft?.text ?? value} editable={!locked} keyboardType={studyMinutes ? 'number-pad' : 'default'}
      accessibilityState={{ disabled: locked }} multiline={multiline} style={[styles.input, multiline && styles.multiline]}
      onChangeText={(text) => {
        if (locked) return;
        setError('');
        setDraft(text === value ? null : { text, sequence: draft?.sequence ?? sequence });
      }}
      onBlur={() => void save()} />
    {!readOnly && stale && <>
      <Text accessibilityRole="alert" style={styles.error}>Settings changed while you were editing. Reload the saved value to edit again.</Text>
      <Action label={`Reload ${label.toLowerCase()}`} disabled={locked} styles={styles} run={() => { setDraft(null); setError(''); }} />
    </>}
    {!readOnly && !stale && draft && <Action label={`Save ${label.toLowerCase()}`} disabled={locked} styles={styles} run={() => void save()} />}
    {reset && !draft && <Action label={`Reset ${label.toLowerCase()}`} disabled={locked} styles={styles}
      run={() => { setError(''); reset(setError); }} />}
    {error !== '' && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}

export function ProfileSettings({ snapshot, save, locked, readOnly, palette, scale }: {
  snapshot: SettingsSnapshot; save: Save; locked: boolean; readOnly: boolean; palette: typeof colors; scale: number;
}) {
  const { profile, profileSetBy, sequence } = snapshot;
  const [availabilityError, setAvailabilityError] = useState('');
  const styles = makeStyles(palette, scale);
  const fieldProps = { sequence, styles, locked, readOnly };
  const field = (key: 'displayName' | 'timezone' | 'description', label: string, help: string, multiline = false) =>
    <Field {...fieldProps} label={label} help={help} multiline={multiline} value={profile[key]} by={profileSetBy[key]}
      commit={(value, base, reportError) => save({ kind: 'profile.set', key, value }, base, reportError)}
      reset={profileSetBy[key] === 'default' ? undefined : (reportError) => void save({ kind: 'profile.set', key, value: null }, sequence, reportError)} />;
  const setDay = (index: number, text: string, base: number, reportError: (message: string) => void) => {
    const minutes = Number(text);
    if (!/^\d+$/.test(text.trim()) || minutes > 1440) {
      reportError('Enter a whole number from 0 to 1440.');
      return Promise.resolve(false);
    }
    const value = profile.availability.map((current, day) => day === index ? minutes : current);
    return save({ kind: 'profile.set', key: 'availability', value }, base, reportError);
  };

  return <>
    {field('displayName', 'Display name', 'The name the tutor can use in a lesson.')}
    {field('timezone', 'Timezone', 'Use a timezone name such as America/New_York or UTC.')}
    {field('description', 'About you', 'A short description the tutor can use in any lesson.', true)}
    <View style={styles.field}>
      <Attribution name="Weekly availability" by={profileSetBy.availability} styles={styles} />
      <Text style={styles.meta}>Enter study minutes for each day. A zero marks a day off.</Text>
      <View style={styles.row}>
        {days.map((day, index) => <Field key={day} {...fieldProps} label={day} value={String(profile.availability[index])} studyMinutes
          commit={(text, base, reportError) => setDay(index, text, base, reportError)} />)}
      </View>
      {profileSetBy.availability !== 'default' && <Action label="Reset availability" disabled={locked} styles={styles} run={() => {
        setAvailabilityError('');
        void save({ kind: 'profile.set', key: 'availability', value: null }, sequence, setAvailabilityError);
      }} />}
      {availabilityError !== '' && <Text accessibilityRole="alert" style={styles.error}>{availabilityError}</Text>}
    </View>
  </>;
}

function makeStyles(c: typeof colors, scale: number) {
  return StyleSheet.create({
    field: { gap: 6, paddingBottom: 8 },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' },
    label: { color: c.text, fontWeight: '600', fontSize: 13 * scale },
    meta: { color: c.secondary, fontSize: 11 * scale },
    pill: { color: c.secondary, fontSize: 10 * scale, backgroundColor: c.subtle, borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
    text: { color: c.text, fontSize: 13 * scale },
    error: { color: c.errorText, fontSize: 13 * scale },
    input: { color: c.text, backgroundColor: c.canvas, borderColor: c.border, borderWidth: 1, borderRadius: 6, padding: 7, fontSize: 13 * scale },
    multiline: { minHeight: 80 * scale },
    button: { borderColor: c.border, borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4, alignSelf: 'flex-start' },
    disabled: { opacity: 0.45 },
  });
}
