import React, { useEffect, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { SET_BY_LABEL } from '@learnt/protocol';
import {
  DEFAULT_MAC_APPEARANCE, DEFAULT_MAC_SHORTCUTS, isMacShortcut, macShortcutLabel,
  type ChangeAppearance, type MacShortcut, type MacShortcuts, type ShortcutCapture,
} from './appearance';
import type { colors } from './theme';

const actions: Record<MacShortcut, [string, string]> = {
  settings: ['Open Settings', 'Global'],
  workspace: ['Switch Canvas / Notebook', 'Classroom'],
  equation: ['Open equation editor', 'Classroom'],
  ask: ['Ask about selection', 'Canvas'],
  search: ['Search library', 'Home and Classroom'],
};

export function ClassroomAppearance({ split, mathKeyboard, shortcuts, change, capture, palette, scale }: {
  split: number;
  mathKeyboard: boolean;
  shortcuts: MacShortcuts;
  change: ChangeAppearance;
  capture: ShortcutCapture;
  palette: typeof colors;
  scale: number;
}) {
  const [rebinding, setRebinding] = useState<MacShortcut | null>(null);
  const [error, setError] = useState('');
  const [splitInput, setSplitInput] = useState<string | null>(null);

  useEffect(() => () => capture(null), [capture]);
  useEffect(() => setSplitInput(null), [split]);
  const cancel = () => {
    capture(null);
    setRebinding(null);
    setError('');
  };
  const rebind = (action: MacShortcut) => {
    setRebinding(action);
    setError('');
    capture((key) => {
      if (key === null) { cancel(); return; }
      if (!isMacShortcut(key)) { setError('Choose an available Command shortcut with a letter, number, or punctuation key.'); return; }
      if ((Object.keys(shortcuts) as MacShortcut[]).some((other) => other !== action && shortcuts[other] === key)) {
        setError('That shortcut already has an action.');
        return;
      }
      change({ shortcuts: { ...shortcuts, [action]: key } });
      cancel();
    });
  };

  const styles = makeStyles(palette, scale);
  const button = (label: string, run: () => void, name = label) =>
    <Pressable accessibilityRole="button" accessibilityLabel={name} style={styles.button} onPress={run}>
      <Text style={styles.text}>{label}</Text>
    </Pressable>;
  const row = (label: string, isDefault: boolean, children: ReactNode, description?: string) =>
    <View key={label} style={styles.row}>
      <View style={styles.controls}>
        <Text style={styles.label}>{label}</Text>
        <Text style={styles.meta}>Per device · {SET_BY_LABEL[isDefault ? 'default' : 'learner']}</Text>
      </View>
      {!!description && <Text style={styles.meta}>{description}</Text>}
      <View style={styles.controls}>{children}</View>
    </View>;

  return <>
    {row('Default chat and canvas split', split === DEFAULT_MAC_APPEARANCE.split, <>
      <TextInput accessibilityLabel="Default chat and canvas split, chat percentage" style={[styles.text, styles.input]}
        keyboardType="number-pad" maxLength={2} value={splitInput ?? String(split)}
        onBlur={() => setSplitInput(null)} onSubmitEditing={() => setSplitInput(null)}
        onChangeText={(value) => {
          setSplitInput(value);
          if (/^\d{2}$/.test(value) && Number(value) >= 25 && Number(value) <= 65) change({ split: Number(value) });
        }} />
      <Text style={styles.text}>{splitInput === null || splitInput === String(split)
        ? `% chat / ${100 - split}% canvas` : '% chat'}</Text>
    </>, 'Enter 25–65% chat width for lessons without a saved split.')}
    {row('On-screen math keyboard', mathKeyboard === DEFAULT_MAC_APPEARANCE.mathKeyboard,
      <Switch accessibilityLabel="On-screen math keyboard" value={mathKeyboard}
        onValueChange={(value) => change({ mathKeyboard: value })} />,
      'Show clickable math keys in the equation editor.')}
    <View style={styles.controls}>
      <Text style={styles.heading} accessibilityRole="header">Keyboard shortcuts</Text>
      {button('Reset all to defaults', () => { cancel(); change({ shortcuts: DEFAULT_MAC_SHORTCUTS }); })}
    </View>
    {(Object.keys(actions) as MacShortcut[]).map((action) => {
      const [label, scope] = actions[action];
      return row(label, shortcuts[action] === DEFAULT_MAC_SHORTCUTS[action], <>
        <Text style={styles.text}>{macShortcutLabel(shortcuts[action])}</Text>
        {rebinding === action
          ? <>{button('Cancel', cancel, `Cancel rebinding ${label}`)}
            <Text style={styles.text} accessibilityLiveRegion="polite">Press shortcut…</Text></>
          : button('Rebind', () => rebind(action), `Rebind ${label}`)}
        {rebinding === action && !!error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}
      </>, scope);
    })}
  </>;
}

function makeStyles(c: typeof colors, scale: number) {
  return StyleSheet.create({
    row: { gap: 6, borderBottomWidth: 1, borderColor: c.hairline, paddingBottom: 8 },
    controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
    heading: { color: c.text, fontWeight: '600', fontSize: 15 * scale, marginVertical: 8 },
    label: { color: c.text, fontWeight: '600', fontSize: 13 * scale },
    meta: { color: c.secondary, fontSize: 11 * scale },
    text: { color: c.text, fontSize: 13 * scale },
    error: { color: c.errorText, fontSize: 13 * scale },
    input: { minWidth: 36, paddingHorizontal: 6, paddingVertical: 3, borderColor: c.border, borderWidth: 1, borderRadius: 6 },
    button: { paddingHorizontal: 8, paddingVertical: 4, borderColor: c.border, borderWidth: 1, borderRadius: 6 },
  });
}
