import React, { memo, useMemo, type ReactNode } from 'react';
import { Linking, Platform, ScrollView, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { parseProse, type ProseNode } from '@learnt/protocol/markdown';
import { colors } from '../theme';
import { Expression } from './Equation';

export type ProseEquation = Extract<ProseNode, { type: 'equation' }>;

export const Prose = memo(function Prose({ text, style, provisional, copy, numberOfLines, onEditEquation, equationEditDisabled }: {
  text: string;
  style?: StyleProp<TextStyle>;
  provisional?: boolean;
  copy?: boolean;
  numberOfLines?: number;
  onEditEquation?: (node: ProseEquation, restoreFocus: () => void) => void;
  equationEditDisabled?: boolean;
}) {
  const doc = useMemo(() => parseProse(text), [text]);
  const appearance = StyleSheet.flatten(style);

  const inline = (node: ProseNode, key: string, format: StyleProp<TextStyle>, href: string | undefined, words: boolean): ReactNode => {
    const children = (next: StyleProp<TextStyle>, link = href) => 'children' in node
      ? node.children.map((child, index) => inline(child, `${key}:${index}`, next, link, words)) : null;
    const label = (value: string, code = false) => {
      const parts = words && !code ? value.match(/\n|[^\S\n]+|[^\s]+[^\S\n]*/gu) ?? [] : [value];
      return parts.map((part, i) => part === '\n' && words ? <View key={`${key}:${i}`} style={styles.lineBreak} /> :
        <Text key={`${key}:${i}`} selectable={!href} accessibilityRole={href ? 'link' : undefined}
          onPress={href ? () => void Linking.openURL(href).catch(() => {}) : undefined}
          style={[style, format, code && styles.code, href && styles.link]}>{part}</Text>);
    };
    switch (node.type) {
      case 'text': case 'html': return label(node.value);
      case 'inlineCode': return label(node.value, true);
      case 'image': case 'imageReference': return label(node.alt ?? '');
      case 'strong': return children([format, styles.strong]);
      case 'emphasis': return children([format, styles.emphasis]);
      case 'link': case 'linkReference': return children(format, doc.link(node));
      case 'break': return label('\n');
      case 'equation': {
        if (provisional && node.unclosed) return label(node.value, true);
        const font = StyleSheet.flatten([style, format]);
        return <View key={key} style={node.display && styles.lineBreak}>
          <Expression latex={node.latex} display={node.display} unfinished={node.unclosed} provisional={provisional}
            size={font?.fontSize ?? 16} ink={typeof font?.color === 'string' ? font.color : colors.text} copy={copy && !provisional}
            onEdit={onEditEquation && !node.unclosed ? (restoreFocus) => onEditEquation(node, restoreFocus) : undefined}
            editDisabled={equationEditDisabled} />
        </View>;
      }
      default: return children(format);
    }
  };
  const paragraph = (nodes: readonly ProseNode[], format?: StyleProp<TextStyle>) => {
    if (nodes.some(hasMath)) {
      return <View style={styles.inline}>{nodes.map((node, i) => inline(node, String(i), format, undefined, true))}</View>;
    }
    return <Text style={[style, format]} selectable numberOfLines={numberOfLines}>
      {nodes.map((node, i) => inline(node, String(i), format, undefined, false))}
    </Text>;
  };
  const block = (node: ProseNode, index: number): ReactNode => {
    switch (node.type) {
      case 'paragraph': return <React.Fragment key={index}>{paragraph(node.children)}</React.Fragment>;
      case 'heading': return <View key={index} accessibilityRole="header">{paragraph(node.children, [styles.strong,
        { fontSize: (appearance?.fontSize ?? 16) * (node.depth === 1 ? 1.35 : node.depth === 2 ? 1.2 : 1.07) }])}</View>;
      case 'code': return <ScrollView key={index} horizontal style={styles.codeBlock}>
        <Text style={[style, styles.code]} selectable>{node.value}</Text>
      </ScrollView>;
      case 'blockquote': return <View key={index} style={styles.quote}>{node.children.map(block)}</View>;
      case 'list': return <View key={index} style={styles.blocks}>{node.children.map((item, i) => (
        <View key={i} style={styles.item}>
          <Text style={style}>{node.ordered ? `${(node.start ?? 1) + i}.` : '•'}</Text>
          <View style={styles.itemBody}>{item.children.map(block)}</View>
        </View>
      ))}</View>;
      case 'table': return <ScrollView key={index} horizontal><View>{node.children.map((row, i) => (
        <View key={i} style={styles.row}>{row.children.map((cell, j) => (
          <View key={j} style={styles.cell}>{paragraph(cell.children, [i === 0 && styles.strong,
            { textAlign: node.align?.[j] ?? 'left' }])}</View>
        ))}</View>
      ))}</View></ScrollView>;
      case 'thematicBreak': return <View key={index} style={styles.rule} />;
      case 'definition': return null;
      default: return <React.Fragment key={index}>{paragraph([node])}</React.Fragment>;
    }
  };
  return <View style={[styles.blocks, !!numberOfLines && {
    maxHeight: numberOfLines * (appearance?.lineHeight ?? (appearance?.fontSize ?? 16) * 1.4), overflow: 'hidden',
  }]}>{doc.children.map(block)}</View>;
});

function hasMath(node: ProseNode): boolean {
  return node.type === 'equation' || ('children' in node && node.children.some(hasMath));
}

const styles = StyleSheet.create({
  blocks: { gap: 6, minWidth: 0, flexShrink: 1 },
  inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
  lineBreak: { width: '100%' },
  strong: { fontWeight: '700' },
  emphasis: { fontStyle: 'italic' },
  link: { textDecorationLine: 'underline' },
  code: { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'Courier' },
  codeBlock: { backgroundColor: colors.subtle, borderRadius: 5, padding: 8 },
  quote: { borderLeftWidth: 2, borderColor: colors.border, paddingLeft: 9, gap: 6 },
  item: { flexDirection: 'row', gap: 7 },
  itemBody: { flex: 1, gap: 4 },
  row: { flexDirection: 'row' },
  cell: { width: 145, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, padding: 6 },
  rule: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
});
