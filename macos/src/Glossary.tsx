import React, { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { GlossaryExchange } from '@learnt/protocol';
import { Prose } from './markdown/Prose';
import { colors as defaultColors } from './theme';

type Props = {
  exchanges: GlossaryExchange[];
  onSource: (lessonId: string, messageId: string) => void;
  colors?: typeof defaultColors;
  scale?: number;
};

export function GlossaryEntries({ exchanges, onSource, colors = defaultColors, scale = 1 }: Props) {
  const body = { color: colors.text, fontSize: 14 * scale };
  const meta = { color: colors.secondary, fontSize: 12 * scale };
  return <View>
    {exchanges.flatMap(({ lessonId, messageId, terms }) => terms.map(({ term, definition, example }) =>
      <View key={`${messageId}/${term}`} style={{ gap: 4, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
        <Text style={[body, { fontWeight: '600' }]}>{term}</Text>
        <Prose style={body} text={definition} />
        <Text style={meta}>Example</Text>
        <Prose style={body} text={example} />
        <Pressable accessibilityRole="link" onPress={() => onSource(lessonId, messageId)}>
          <Text style={[body, { color: colors.tutorInk, textDecorationLine: 'underline' }]}>Original exchange</Text>
        </Pressable>
      </View>,
    ))}
  </View>;
}

export function LessonGlossary({ exchanges, onSource, colors = defaultColors, scale = 1 }: Props) {
  const [open, setOpen] = useState(false);
  if (!exchanges.length) return null;
  return <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
      <Text style={{ color: colors.tutorInk, fontSize: 14 * scale }}>{open ? 'Hide glossary' : 'Glossary'}</Text>
    </Pressable>
    {open && <ScrollView style={{ maxHeight: 245 }}>
      <GlossaryEntries {...{ exchanges, colors, scale }} onSource={(lessonId, messageId) => {
        setOpen(false);
        onSource(lessonId, messageId);
      }} />
    </ScrollView>}
  </View>;
}
