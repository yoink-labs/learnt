import React, { useImperativeHandle, useRef, useState, type Ref, type RefObject } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type TextStyle } from 'react-native';
import { delimit, equationAt, insertAt, readDerivation, structures, tokenizeMath, writeDerivation } from '@learnt/protocol';
import { colors } from '../theme';
import { MathText } from './MathText';

export type Selection = { start: number; end: number };

export interface EquationEditorHandle { open: () => void }

export function EquationTools({ ref, text, selection, limit, onChange, onClose, disabled, previewStyle, mathKeyboard = true }: {
  ref?: Ref<EquationEditorHandle>;
  mathKeyboard?: boolean;
  text: string;
  selection: RefObject<Selection | null>;
  limit: number;
  onChange: (text: string) => void;
  onClose: () => void;
  disabled?: boolean;
  previewStyle?: StyleProp<TextStyle>;
}) {
  const [target, setTarget] = useState<(ReturnType<typeof equationAt> & { text: string }) | null>(null);
  const open = () => {
    if (disabled || target) return;
    const { start, end } = selection.current ?? { start: text.length, end: text.length };
    setTarget({ ...equationAt(text, Math.min(start, text.length), Math.min(end, text.length)), text });
  };
  useImperativeHandle(ref, () => ({ open }));
  const close = () => {
    setTarget(null);
    onClose();
  };
  return <>
    {text.includes('$') && !target && <ScrollView style={styles.preview}>
      <MathText text={text} style={previewStyle} provisional />
    </ScrollView>}
    {target ? <EquationEditor latex={target.latex} display={target.display} mathKeyboard={mathKeyboard}
      limit={limit - target.text.length + target.end - target.start}
      disabled={disabled || target.text !== text}
      onCancel={close} onSave={(equation) => {
        onChange(insertAt(text, target.start, target.end, equation).text);
        close();
      }} />
      : <Key label="Equation editor" disabled={disabled} onPress={open} />}
  </>;
}

export function EquationEditor({ latex, display, limit, disabled, saving, mathKeyboard = true, numericAnswer = false, format = delimit, onCancel, onSave }: {
  latex: string;
  mathKeyboard?: boolean;
  numericAnswer?: boolean;
  display: boolean;
  limit: number;
  disabled?: boolean;
  saving?: boolean;
  format?: typeof delimit;
  onCancel: () => void;
  onSave: (equation: string) => void;
}) {
  const [original] = useState(() => readDerivation(numericAnswer ? '' : latex));
  const [lines, setLines] = useState(numericAnswer ? [latex] : original.lines);
  const [active, setActive] = useState(0);
  const [block, setBlock] = useState(display);
  const [selectionOverride, setSelectionOverride] = useState<Selection>();
  const field = useRef<TextInput>(null);
  const caret = useRef<Selection | null>(null);
  const line = lines[active] ?? '';
  const source = writeDerivation(original, lines);
  const multi = lines.length > 1 || !!original.prefix;
  const needsBlock = multi || /^\s|\s$|\n/.test(source);
  const equation = numericAnswer ? source : format(source, block || needsBlock);
  const preview = numericAnswer && tokenizeMath(source).some(({ kind }) => kind === 'math')
    ? source : delimit(source, block || needsBlock);
  const tooLong = equation.length > limit;
  const change = (value: string) => setLines((previous) => previous.map((entry, index) => index === active ? value : entry));

  const select = (index: number, value: string) => {
    setActive(index);
    caret.current = { start: value.length, end: value.length };
    setSelectionOverride(caret.current);
    field.current?.focus();
  };

  return <View style={styles.editor} accessibilityLabel="Equation editor">
    {mathKeyboard && <View accessibilityLabel="On-screen math keyboard" style={styles.row}>
      {structures.map(({ label, glyph, latex: template, slot }) => (
        <Key key={label} label={label} glyph={glyph} disabled={saving} onPress={() => {
          const { start, end } = caret.current ?? { start: line.length, end: line.length };
          const edit = insertAt(line, start, end, template, slot);
          change(edit.text);
          caret.current = { start: edit.start, end: edit.end };
          setSelectionOverride(caret.current);
          field.current?.focus();
        }} />
      ))}
    </View>}
    {multi && <ScrollView style={styles.lines}>
      {lines.map((value, index) => <Key key={index} label={`Line ${index + 1}`}
        glyph={`Line ${index + 1} · ${value || 'Empty'}`} selected={index === active} disabled={saving} onPress={() => select(index, value)} />)}
    </ScrollView>}
    <TextInput ref={field} accessibilityLabel={multi ? `LaTeX for line ${active + 1}` : 'LaTeX'}
      autoFocus multiline={!numericAnswer} editable={!saving} value={line} placeholder="Enter LaTeX" style={styles.source}
      autoCorrect={false} spellCheck={false} autoCapitalize="none" maxLength={limit}
      selection={selectionOverride} onSelectionChange={({ nativeEvent }) => { caret.current = nativeEvent.selection; }}
      onChangeText={(value) => { setSelectionOverride(undefined); change(value); }} />
    {!!source.trim() && <ScrollView style={styles.preview}><MathText text={preview} style={styles.text} provisional /></ScrollView>}
    {tooLong && <Text style={styles.error} accessibilityRole="alert">This equation is too long for the text field.</Text>}
    <View style={styles.row}>
      {!numericAnswer && <>
        <Key label={multi ? `Insert after line ${active + 1}` : 'Add line'} disabled={saving} onPress={() => {
          const index = active + 1;
          setLines((previous) => [...previous.slice(0, index), '', ...previous.slice(index)]);
          select(index, '');
        }} />
        <Key label="Block equation" selected={block || needsBlock} disabled={saving || needsBlock} onPress={() => setBlock(!block)} />
      </>}
      <Key label="Cancel equation" disabled={saving} onPress={onCancel} />
      <Key label={numericAnswer ? 'Use equation' : latex ? 'Save equation' : 'Insert equation'}
        disabled={disabled || tooLong || !lines.some((value) => value.trim())} onPress={() => onSave(equation)} />
    </View>
  </View>;
}

function Key({ label, glyph = label, disabled, selected, onPress }: {
  label: string; glyph?: string; disabled?: boolean; selected?: boolean; onPress: () => void;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={[styles.key, selected && styles.selected, disabled && styles.disabled]}>
    <Text style={styles.text} numberOfLines={1}>{glyph}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  editor: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  key: { alignSelf: 'flex-start', maxWidth: '100%', backgroundColor: colors.subtle, borderRadius: 5, paddingHorizontal: 9, paddingVertical: 5 },
  selected: { borderWidth: 1, borderColor: colors.text },
  disabled: { opacity: .45 },
  text: { color: colors.text, fontSize: 14 },
  lines: { maxHeight: 100 },
  preview: { maxHeight: 100 },
  source: { borderWidth: 1, borderColor: colors.border, borderRadius: 5, minHeight: 48, maxHeight: 90,
    padding: 7, color: colors.text, fontFamily: 'Courier', fontSize: 14 },
  error: { color: colors.warnText },
});
