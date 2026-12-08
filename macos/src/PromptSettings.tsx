import React, { useEffect, useRef, useState } from 'react';
import { Clipboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  errorText, MAX_PROMPT_SHARE_BYTES, newCommandId, readPromptShare, SET_BY_LABEL,
  type EffectiveInstructions, type SettingsEdit, type SettingsSnapshot,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import type { colors as themeColors } from './theme';

export function PromptSettings({ conn, snapshot, locked, colors, scale, save, choosePromptFile }: {
  conn: Pick<HostConnection, 'api'> | null;
  snapshot: SettingsSnapshot;
  locked: boolean;
  colors: typeof themeColors;
  scale: number;
  save(edit: SettingsEdit, expectedSequence?: number): Promise<boolean>;
  choosePromptFile?: () => Promise<string | null>;
}) {
  const styles = makeStyles(colors, scale);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(snapshot.defaultPromptId);
  const [draft, setDraft] = useState<{ title: string; text: string; sequence: number } | null>(null);
  const [preview, setPreview] = useState<{ promptId: string; version: number } | null>(null);
  const [focus, setFocus] = useState('');
  const [guidance, setGuidance] = useState<{ text: string; sequence: number } | null>(null);
  const [effective, setEffective] = useState<{
    focus: string; sequence: number; result: EffectiveInstructions | { error: string };
  } | null>(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);
  const pendingImport = useRef(false);
  const prompt = snapshot.prompts.find(({ id }) => id === selected) ?? snapshot.prompts[0]!;
  const setting = snapshot.focusInstructions[focus];
  const fields = draft ?? { title: prompt.current.title, text: prompt.current.text, sequence: snapshot.sequence };
  const history = prompt.history.filter(({ version }) => version !== prompt.current.version);
  const historical = preview?.promptId === prompt.id ? history.find(({ version }) => version === preview.version) : undefined;
  const instructions = effective?.focus === focus && effective.sequence === snapshot.sequence ? effective.result : null;

  useEffect(() => {
    if (!conn || locked) return;
    let current = true;
    const target = { focus, sequence: snapshot.sequence };
    void conn.api.effectiveInstructions(undefined, focus || undefined).then(
      (result) => { if (current) setEffective({ ...target, result }); },
      (failure: unknown) => { if (current) setEffective({ ...target, result: { error: errorText(failure) } }); },
    );
    return () => { current = false; };
  }, [conn, focus, locked, snapshot.sequence]);

  const button = (title: string, press: () => void, disabled = locked, active = false) =>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled, selected: active }} disabled={disabled} onPress={press}>
      <Text style={[styles.link, active && styles.active, disabled && styles.disabled]}>{title}</Text>
    </Pressable>;

  async function importPrompts(read: () => Promise<string | null>) {
    if (locked || pendingImport.current) return;
    pendingImport.current = true;
    setImporting(true);
    setNotice('');
    setError('');
    try {
      const text = await read();
      if (text === null) return;
      if (text.length > MAX_PROMPT_SHARE_BYTES) throw new Error('Choose a prompt export of 250 KB or smaller.');
      const prompts = readPromptShare(text).map((entry) => ({ ...entry, id: newCommandId() }));
      if (await save({ kind: 'prompt.import', prompts })) {
        setSelected(prompts[0]!.id);
        setDraft(null);
        setPreview(null);
        setQuery('');
        setNotice(prompts.length === 1 ? 'Prompt imported.' : `${prompts.length} prompts imported.`);
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      pendingImport.current = false;
      setImporting(false);
    }
  }

  return <View style={styles.container}>
    <Text style={styles.heading}>Prompt library</Text>
    <TextInput accessibilityLabel="Search prompts" placeholder="Search prompts…" placeholderTextColor={colors.tertiary} style={styles.input}
      value={query} onChangeText={setQuery} />
    <View style={styles.row}>{snapshot.prompts
      .filter(({ current }) => `${current.title} ${current.text}`.toLowerCase().includes(query.trim().toLowerCase()))
      .map((entry) => <React.Fragment key={entry.id}>{button(entry.current.title, () => {
        setSelected(entry.id); setDraft(null); setPreview(null); setNotice('');
      }, false, entry.id === prompt.id)}</React.Fragment>)}</View>
    <View style={styles.row}>
      {button('New prompt', () => {
        const id = newCommandId();
        void save({ kind: 'prompt.save', id, title: 'Untitled prompt', text: prompt.current.text }).then((saved) => {
          if (saved) { setSelected(id); setDraft(null); setPreview(null); setQuery(''); }
        });
      })}
      {button('Copy selected prompt', () => {
        Clipboard.setString(JSON.stringify({ prompts: [{ title: prompt.current.title, text: prompt.current.text }] }, null, 2));
        setNotice('Prompt copied.');
      }, false)}
      {button('Import prompts from clipboard', () => void importPrompts(() => Clipboard.getString()), locked || importing)}
      {choosePromptFile && button('Import prompts from file', () => void importPrompts(choosePromptFile), locked || importing)}
    </View>
    <Text style={styles.heading}>Edit prompt</Text>
    <TextInput accessibilityLabel="Prompt name" style={styles.input} value={fields.title} editable={!locked}
      maxLength={120} onChangeText={(title) => setDraft({ ...fields, title })} />
    <TextInput accessibilityLabel="Prompt instructions" style={styles.input} value={fields.text} editable={!locked}
      multiline maxLength={12000} onChangeText={(text) => setDraft({ ...fields, text })} />
    <View style={styles.row}>
      {button('Save prompt', () => {
        void save({ kind: 'prompt.save', id: prompt.id, title: fields.title, text: fields.text }, fields.sequence).then((saved) => {
          if (saved) setDraft(null);
        });
      }, locked || !draft || !fields.title.trim() || !fields.text.trim())}
      {draft && button('Discard edits', () => setDraft(null), false)}
      {prompt.id !== snapshot.defaultPromptId && button('Set as library default', () => void save({ kind: 'prompt.default', id: prompt.id }))}
    </View>
    <Text style={styles.meta}>Version {prompt.current.version} · Changes apply wherever this library prompt is used.</Text>
    <Text style={styles.heading}>Version history</Text>
    {history.length ? <View style={styles.row}>{history.map(({ version }) =>
      <React.Fragment key={version}>{button(version === 0 ? 'Original app default' : `Version ${version}`, () => {
        setPreview({ promptId: prompt.id, version });
      }, false, historical?.version === version)}</React.Fragment>)}</View> :
      <Text style={styles.meta}>No earlier versions.</Text>}
    {historical && <View style={styles.preview}>
      <Text style={styles.heading}>{historical.title}</Text>
      <Text style={styles.meta}>
        Version {historical.version} · {SET_BY_LABEL[historical.setBy]}
        {historical.savedAt ? ` · ${new Date(historical.savedAt).toLocaleString()}` : ''}
      </Text>
      <Text selectable style={styles.body}>{historical.text}</Text>
      <Text style={styles.meta}>{draft ? 'Save or discard prompt edits to revert.' : 'Reverting saves this title and text as a new version.'}</Text>
      <View style={styles.row}>
        {button('Revert to this version', () => {
          void save({ kind: 'prompt.revert', id: prompt.id, version: historical.version }, snapshot.sequence).then((saved) => {
            if (saved) setPreview((current) => current === preview ? null : current);
          });
        }, locked || !conn || !!draft)}
        {button('Close version preview', () => setPreview(null), false)}
      </View>
    </View>}
    <Text style={styles.heading}>Effective instructions</Text>
    <View style={styles.row}>
      {button('Library default', () => { setFocus(''); setGuidance(null); }, locked, !focus)}
      {snapshot.focuses.map((target) => <React.Fragment key={target.id}>{button(target.label, () => {
        setFocus(target.id); setGuidance(null);
      }, locked, focus === target.id)}</React.Fragment>)}
    </View>
    {!!focus && <>
      <View style={styles.row}>
        {button('Use library default', () => void save({ kind: 'focus.set', id: focus, promptId: null, override: setting?.override ?? '' }))}
        {button(`Use ${prompt.current.title}`, () => void save({ kind: 'focus.set', id: focus, promptId: prompt.id, override: setting?.override ?? '' }))}
      </View>
      <TextInput accessibilityLabel="Focus guidance" style={styles.input} value={guidance?.text ?? setting?.override ?? ''} editable={!locked}
        multiline maxLength={12000} placeholder="Focus guidance…" placeholderTextColor={colors.tertiary}
        onChangeText={(text) => setGuidance({ text, sequence: guidance?.sequence ?? snapshot.sequence })} />
      <View style={styles.row}>
        {button('Save focus guidance', () => {
          if (!guidance) return;
          void save({ kind: 'focus.set', id: focus, promptId: setting?.promptId ?? null, override: guidance.text }, guidance.sequence).then((saved) => {
            if (saved) setGuidance(null);
          });
        }, locked || !guidance)}
        {guidance && button('Discard guidance edits', () => setGuidance(null), false)}
      </View>
    </>}
    {instructions && 'parts' in instructions ? instructions.parts.map((part) => <View key={part.title + part.source} style={styles.part}>
      <Text style={styles.meta}>{part.source} · {part.title}</Text><Text selectable style={styles.body}>{part.text}</Text>
    </View>) : instructions ? <Text accessibilityRole="alert" style={styles.error}>{instructions.error}</Text> :
      <Text style={styles.meta}>{locked ? 'No instructions are available for this focus.' : 'Loading effective instructions…'}</Text>}
    {!!notice && <Text style={styles.meta}>{notice}</Text>}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}

function makeStyles(colors: typeof themeColors, scale: number) { return StyleSheet.create({
  container: { gap: 10 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  heading: { color: colors.text, fontSize: 15 * scale, fontWeight: '600' },
  body: { color: colors.text, fontSize: 13 * scale },
  meta: { color: colors.secondary, fontSize: 12 * scale },
  link: { color: colors.tutorInk, fontSize: 13 * scale },
  active: { fontWeight: '700' },
  disabled: { opacity: 0.55 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 5, padding: 7, color: colors.text },
  preview: { backgroundColor: colors.subtle, borderRadius: 5, padding: 10, gap: 6 },
  part: { borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 6 },
  error: { color: colors.errorText, fontSize: 12 * scale },
}); }
