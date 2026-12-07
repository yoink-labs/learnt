import React, { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Clipboard, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { delimit, tokenizeMath } from '@learnt/protocol';
import { colors } from '../theme';
import { mathLayout, type MathNode } from './mathLayout';

interface Props {
  text: string;
  style?: StyleProp<TextStyle>;
  provisional?: boolean;
  copy?: boolean;
  numberOfLines?: number;
}

export const MathText = memo(function MathText({ text, style, provisional, copy, numberOfLines }: Props) {
  const tokens = useMemo(() => tokenizeMath(text, provisional), [text, provisional]);
  if (tokens.every((token) => token.kind === 'text')) {
    return <Text style={style} selectable numberOfLines={numberOfLines}>{tokens.map((token) => token.text).join('')}</Text>;
  }
  const appearance = StyleSheet.flatten(style);
  const size = appearance?.fontSize ?? 16;
  const ink = typeof appearance?.color === 'string' ? appearance.color : colors.text;
  const rows: React.ReactNode[][] = [[]];
  const nextRow = () => rows.push([]);
  const add = (node: React.ReactNode) => rows.at(-1)!.push(node);

  for (const [index, token] of tokens.entries()) {
    if (token.kind === 'text') {
      for (const [line, content] of token.text.split('\n').entries()) {
        if (line) nextRow();
        // Give Yoga word boundaries around inline formulae. Keep ordinary prose
        // as one text element when it occupies a row by itself.
        for (const [part, word] of (content.match(/\S+\s*|^\s+/gu) ?? []).entries()) {
          add(<Text key={`${index}:${line}:${part}`} style={style} selectable>{word}</Text>);
        }
      }
    } else {
      if (token.display && rows.at(-1)!.length) nextRow();
      add(<Expression key={index} latex={token.latex} display={token.display} unfinished={token.kind === 'unclosed'}
        provisional={provisional} size={size} ink={ink} copy={copy} />);
      if (token.display) nextRow();
    }
  }
  if (!rows.at(-1)!.length) rows.pop();
  const shown = numberOfLines ? rows.slice(0, numberOfLines) : rows;
  return <View>{shown.map((row, i) => <View key={i} style={styles.paragraph}>
    {row.length ? row : <Text style={style}>{' '}</Text>}
  </View>)}</View>;
});

export const Expression = memo(function Expression({ latex, display, size, ink, copy, unfinished, provisional, onEdit, editDisabled }: {
  latex: string; display: boolean; size: number; ink: string; copy?: boolean; unfinished: boolean; provisional?: boolean;
  onEdit?: (restoreFocus: () => void) => void;
  editDisabled?: boolean;
}) {
  const trigger = useRef<View>(null);
  const root = useMemo(() => unfinished ? null : mathLayout(latex, display), [latex, display, unfinished]);
  const marker = display ? '$$' : '$';
  const source = unfinished ? marker + latex : delimit(latex, display);
  const formula = root ? (
    <View accessible={!onEdit} accessibilityLabel={onEdit ? undefined : latex} style={styles.expression}>
      <Formula node={root} size={size} ink={ink} />
    </View>
  ) : (
    <Text selectable={!onEdit} style={[styles.fallback, { fontSize: size, color: ink }]}>
      {source}{provisional ? '' : unfinished ? ' · Unclosed equation' : ' · Invalid equation'}
    </Text>
  );
  const content = onEdit ? (
    <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel={`Edit equation: ${latex}`}
      disabled={editDisabled} style={styles.edit}
      onPress={() => onEdit(() => trigger.current?.focus())}>
      {formula}
    </Pressable>
  ) : formula;
  const rendered = display ? <ScrollView horizontal style={styles.display}>{content}</ScrollView> : content;
  if (!root || !copy || provisional) return rendered;
  return (
    <View style={[styles.copyable, !display && styles.inlineCopy]}>
      {rendered}
      <CopyLatex key={latex} latex={latex} display={display} size={size} ink={ink} />
    </View>
  );
});

function CopyLatex({ latex, display, size, ink }: { latex: string; display: boolean; size: number; ink: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => {
    if (timer.current !== undefined) clearTimeout(timer.current);
  }, []);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="Copy LaTeX" accessibilityValue={copied ? { text: 'Copied' } : undefined}
      style={[styles.copyButton, display && styles.blockCopyButton]} onPress={() => {
        Clipboard.setString(latex);
        setCopied(true);
        if (timer.current !== undefined) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      }}>
      <Text style={[styles.copyLabel, { fontSize: Math.max(11, size * .75), color: ink }]}>{copied ? 'Copied' : 'Copy LaTeX'}</Text>
    </Pressable>
  );
}

function Formula({ node, size, ink }: { node: MathNode; size: number; ink: string }) {
  if (node.kind === 'annotation' || node.kind === 'annotation-xml') return null;
  const child = (index: number, scale = 1) => node.children[index]
    ? <Formula node={node.children[index]!} size={size * scale} ink={ink} />
    : null;
  const children = node.children.map((n, i) => <Formula key={i} node={n} size={size} ink={ink} />);
  const glyph = (text: string, extra?: TextStyle) => (
    <Text style={[styles.glyph, { color: ink, fontSize: size }, extra]}>{text}</Text>
  );

  switch (node.kind) {
    case 'mfrac':
      return (
        <View style={styles.fraction}>
          <View style={[styles.numerator, { borderBottomColor: ink }]}>{child(0, .82)}</View>
          <View style={styles.denominator}>{child(1, .82)}</View>
        </View>
      );
    case 'msqrt':
    case 'mroot':
      return (
        <View style={styles.row}>
          {node.kind === 'mroot' && child(1, .58)}
          {glyph('√')}
          <View style={[styles.radicand, { borderTopColor: ink }]}>{node.kind === 'msqrt' ? children : child(0)}</View>
        </View>
      );
    case 'msup':
    case 'msub':
    case 'msubsup':
      return (
        <View style={styles.row}>
          {child(0)}
          <View style={styles.scripts}>
            {node.kind !== 'msub' && <View style={{ marginTop: -size * .24 }}>{child(node.kind === 'msubsup' ? 2 : 1, .65)}</View>}
            {node.kind !== 'msup' && <View style={{ marginBottom: -size * .2 }}>{child(1, .65)}</View>}
          </View>
        </View>
      );
    case 'munder':
    case 'mover':
    case 'munderover':
      return (
        <View style={styles.scripts}>
          {node.kind !== 'munder' && child(node.kind === 'munderover' ? 2 : 1, .65)}
          {child(0)}
          {node.kind !== 'mover' && child(1, .65)}
        </View>
      );
    case 'mtable':
      return <FormulaTable node={node} size={size} ink={ink} />;
    case 'mtd':
      return <View style={[styles.row, styles.cell, node.alignment === 'right' && styles.right]}>{children}</View>;
    case 'mi':
      return glyph(node.text, node.text.length === 1 ? { fontStyle: 'italic' } : undefined);
    case 'mspace':
      return <View style={{ width: size * .24 }} />;
    case 'mo':
      return glyph(node.text, { paddingHorizontal: size * .09 });
    default:
      return node.children.length ? <View style={styles.row}>{children}</View> : glyph(node.text);
  }
}

function FormulaTable({ node, size, ink }: { node: MathNode; size: number; ink: string }) {
  const [columns, setColumns] = React.useState<{ node: MathNode; widths: number[] }>({ node, widths: [] });
  const widths = columns.node === node ? columns.widths : [];
  const alignment = node.alignment?.split(/\s+/u) ?? [];
  return (
    <View style={styles.table}>
      {node.children.map((row, rowIndex) => (
        <View key={rowIndex} style={styles.row}>
          {row.children.map((cell, index) => (
            <View key={index} style={[styles.cell, { width: widths[index] }, (cell.alignment ?? alignment[index]) === 'right' && styles.right]}>
              <View style={styles.row} onLayout={(event) => {
                const width = Math.ceil(event.nativeEvent.layout.width) + 8;
                setColumns((previous) => {
                  const known = previous.node === node ? previous.widths : [];
                  if ((known[index] ?? 0) >= width) return previous;
                  const next = [...known];
                  next[index] = width;
                  return { node, widths: next };
                });
              }}>
                {cell.children.map((n, i) => <Formula key={i} node={n} size={size} ink={ink} />)}
              </View>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  paragraph: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  expression: { flexShrink: 0, maxWidth: '100%', paddingHorizontal: 1 },
  display: { flexGrow: 0, maxWidth: '100%', marginVertical: 5 },
  edit: { alignSelf: 'flex-start', borderRadius: 4, paddingHorizontal: 2, backgroundColor: colors.subtle },
  copyable: { maxWidth: '100%' },
  inlineCopy: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4 },
  copyButton: { paddingHorizontal: 4, paddingVertical: 2 },
  blockCopyButton: { alignSelf: 'flex-start' },
  copyLabel: { textDecorationLine: 'underline' },
  row: { flexDirection: 'row', alignItems: 'center' },
  glyph: { fontFamily: 'Times New Roman', includeFontPadding: false },
  fraction: { alignItems: 'stretch', marginHorizontal: 1.5 },
  numerator: { alignItems: 'center', borderBottomWidth: 1, paddingHorizontal: 2, paddingBottom: 1 },
  denominator: { alignItems: 'center', paddingHorizontal: 2, paddingTop: 1 },
  radicand: { flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, paddingHorizontal: 2 },
  scripts: { alignItems: 'center' },
  table: { alignItems: 'stretch', paddingHorizontal: 4, rowGap: 3 },
  cell: { paddingHorizontal: 4, alignItems: 'flex-start' },
  right: { alignItems: 'flex-end' },
  fallback: { fontFamily: 'Courier' },
});
