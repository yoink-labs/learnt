import React, { useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { delimit, insertAt, readDerivation, structures, writeDerivation } from '@learnt/protocol';
import { colors } from '../../theme';
import { MathText } from './MathText';

const symbols = [
  { label: 'Pi', glyph: 'π', latex: '\\pi ' }, { label: 'Theta', glyph: 'θ', latex: '\\theta ' },
  { label: 'Alpha', glyph: 'α', latex: '\\alpha ' }, { label: 'Less than or equal', glyph: '≤', latex: '\\le ' },
  { label: 'Greater than or equal', glyph: '≥', latex: '\\ge ' }, { label: 'Times', glyph: '×', latex: '\\times ' },
];

const fields = [
  { match: /^\\frac\{([^{}]*)\}\{([^{}]*)\}$/, names: ['Numerator', 'Denominator'], build: (a: string, b: string) => `\\frac{${a}}{${b}}` },
  { match: /^([^{}]*)\^\{([^{}]*)\}$/, names: ['Base', 'Exponent'], build: (a: string, b: string) => `${a}^{${b}}` },
  { match: /^([^{}]*)_\{([^{}]*)\}$/, names: ['Base', 'Subscript'], build: (a: string, b: string) => `${a}_{${b}}` },
  { match: /^\\sqrt\{([^{}]*)\}$/, names: ['Radicand'], build: (a: string) => `\\sqrt{${a}}` },
  { match: /^\\int_\{([^{}]*)\}\^\{([^{}]*)\} (.*)\\,d([^{}]*)$/, names: ['Lower limit', 'Upper limit', 'Integrand', 'Variable'],
    build: (a: string, b: string, c: string, d: string) => `\\int_{${a}}^{${b}} ${c}\\,d${d}` },
  { match: /^\\sum_\{([^{}]*)\}\^\{([^{}]*)\} (.*)$/, names: ['Lower index', 'Upper index', 'Summand'],
    build: (a: string, b: string, c: string) => `\\sum_{${a}}^{${b}} ${c}` },
  { match: /^\\begin\{pmatrix\}([^{}&]*)&([^{}&]*)\\\\([^{}&]*)&([^{}&]*)\\end\{pmatrix\}$/,
    names: ['Row 1 column 1', 'Row 1 column 2', 'Row 2 column 1', 'Row 2 column 2'],
    build: (a: string, b: string, c: string, d: string) => `\\begin{pmatrix}${a}&${b}\\\\${c}&${d}\\end{pmatrix}` },
];

export function EquationEditor({ initial, initialDisplay = false, answer = false, embedded = false, maxLength, onCancel, onInsert }: {
  initial: string;
  initialDisplay?: boolean;
  answer?: boolean;
  embedded?: boolean;
  maxLength?: number;
  onCancel: () => void;
  onInsert: (text: string) => void;
}) {
  const [latex, setLatex] = useState(initial);
  const [display, setDisplay] = useState(initialDisplay);
  const [showSource, setShowSource] = useState(false);
  const [lineEditor, setLineEditor] = useState(readDerivation(initial).lines.length > 1);
  const selection = useRef({ start: initial.length, end: initial.length });
  const input = useRef<TextInput>(null);
  const [override, setOverride] = useState<{ start: number; end: number }>();
  const structured = fields.find(({ match }) => match.test(latex));
  const values = structured?.match.exec(latex)?.slice(1) ?? [];
  const visual = structured && !showSource && !lineEditor;
  const derivation = readDerivation(latex);
  const nonemptyLines = derivation.lines.filter((line) => line.trim());
  const source = lineEditor ? writeDerivation(derivation, nonemptyLines) : latex;
  const result = answer ? source : delimit(source, display);

  const insert = (template: string, slot?: readonly [number, number]) => {
    const structure = !latex && fields.find(({ match }) => match.test(template));
    if (structure) {
      setLatex(structure.build('', '', '', ''));
      return setShowSource(false);
    }
    const { text, start, end } = insertAt(latex, selection.current.start, selection.current.end, template, slot);
    setLineEditor(false);
    setShowSource(true);
    selection.current = { start, end };
    setLatex(text);
    setOverride({ start, end });
    input.current?.focus();
  };

  const setField = (index: number, value: string) => {
    if (!structured) return;
    const nextValues = [...values];
    nextValues[index] = value.replace(/[{}\r\n]/g, '');
    const next = structured.build(nextValues[0] ?? '', nextValues[1] ?? '', nextValues[2] ?? '', nextValues[3] ?? '');
    setLatex(next);
    selection.current = { start: next.length, end: next.length };
  };

  const contents = (
      <KeyboardAvoidingView behavior="padding" style={styles.overlay}>
        <View style={styles.sheet} accessibilityViewIsModal>
          <Text style={styles.heading}>Equation editor</Text>
          <ScrollView horizontal keyboardShouldPersistTaps="always" contentContainerStyle={styles.keys}>
            {structures.map(({ label, glyph, latex: template, slot }) => (
              <Key key={label} label={label} glyph={glyph} onPress={() => insert(template, slot)} />
            ))}
          </ScrollView>
          <ScrollView horizontal keyboardShouldPersistTaps="always" contentContainerStyle={styles.keys}>
            {symbols.map(({ label, glyph, latex: template }) => <Key key={label} label={label} glyph={glyph} onPress={() => insert(template)} />)}
          </ScrollView>
          {lineEditor ? (
            <ScrollView keyboardShouldPersistTaps="handled" style={styles.derivation} contentContainerStyle={styles.lines}>
              {derivation.lines.map((line, index) => <TextInput key={index} accessibilityLabel={`Equation line ${index + 1}`}
                value={line} onChangeText={(value) => setLatex(writeDerivation(derivation,
                  derivation.lines.map((item, i) => i === index ? value : item)))}
                placeholder={`Line ${index + 1}`} autoCapitalize="none" autoCorrect={false} style={styles.line} />)}
            </ScrollView>
          ) : visual ? (
            <View style={styles.fractionFields}>
              {structured.names.map((name, index) => (
                <TextInput key={name} autoFocus={index === 0} accessibilityLabel={name}
                  testID={`equation-${name.toLowerCase().replace(/ /g, '-')}`} placeholder={name}
                  value={values[index]} onChangeText={(value) => setField(index, value)}
                  autoCorrect={false} keyboardType={answer ? 'numbers-and-punctuation' : 'default'} style={[styles.input, styles.field]} />
              ))}
            </View>
          ) : (
            <TextInput ref={input} autoFocus multiline value={latex} accessibilityLabel="LaTeX" testID="equation-source"
              onChangeText={(text) => { setOverride(undefined); setLatex(text); }}
              onSelectionChange={(event) => { selection.current = event.nativeEvent.selection; }}
              selection={override} autoCapitalize="none" autoCorrect={false} spellCheck={false}
              placeholder="Enter LaTeX or choose a structure" style={styles.input} />
          )}
          {!!latex && <MathText text={delimit(latex, display)} style={styles.preview} copy />}
          <View style={styles.actions}>
            {structured && !lineEditor && <Key label={showSource ? 'Edit equation fields' : 'Edit LaTeX source'}
              glyph={showSource ? 'Fields' : 'LaTeX'} onPress={() => setShowSource(!showSource)} />}
            {!answer && <Key label="Add equation line" glyph="+ Line" onPress={() => {
              setDisplay(true);
              setLineEditor(true);
              setLatex(writeDerivation(derivation, [...derivation.lines, '']));
            }} />}
            {!answer && !lineEditor && <Key label={display ? 'Use inline equation' : 'Use block equation'} glyph={display ? 'Block' : 'Inline'}
              onPress={() => setDisplay(!display)} />}
            <Key label="Cancel equation" glyph="Cancel" onPress={onCancel} />
            <Key label="Insert equation" glyph="Insert"
              disabled={!nonemptyLines.length || (!!visual && values.some((value) => !value.trim())) || (maxLength !== undefined && result.length > maxLength)}
              onPress={() => onInsert(result)} />
          </View>
        </View>
      </KeyboardAvoidingView>
  );
  return embedded ? contents : <Modal transparent visible animationType="fade" onRequestClose={onCancel}>{contents}</Modal>;
}

export function Key({ label, glyph = label, disabled, onPress }: {
  label: string; glyph?: string; disabled?: boolean; onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
      disabled={disabled} onPress={onPress} style={[styles.key, disabled && styles.disabled]}>
      <Text style={styles.keyText}>{glyph}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, padding: 18, justifyContent: 'center', backgroundColor: '#1116' },
  sheet: { borderRadius: 14, padding: 14, rowGap: 8, backgroundColor: colors.canvas },
  heading: { color: colors.text, fontSize: 18, fontWeight: '700' },
  keys: { gap: 6 },
  input: { minHeight: 60, maxHeight: 120, padding: 8, borderRadius: 8, borderWidth: 1, borderColor: colors.border,
    fontFamily: 'Courier', color: colors.text, fontSize: 16 },
  fractionFields: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  field: { flexGrow: 1, flexBasis: '45%', minHeight: 44, textAlign: 'center' },
  derivation: { maxHeight: 140 },
  lines: { rowGap: 5 },
  line: { minHeight: 42, paddingHorizontal: 8, borderRadius: 7, borderWidth: 1, borderColor: colors.border,
    fontFamily: 'Courier', color: colors.text, fontSize: 16 },
  preview: { fontSize: 16, color: colors.tutorInk },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 6 },
  key: { minHeight: 44, minWidth: 42, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center',
    borderRadius: 8, backgroundColor: colors.subtle },
  keyText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  disabled: { opacity: .38 },
});
