import React, { useState } from 'react';
import { Image, Pressable, Text, View, type StyleProp, type TextStyle } from 'react-native';
import type { PdfCitation } from '@learnt/protocol';
import type { HostConnection } from './host';

export function PdfCitations({ citations, imageSource, textStyle }: {
  citations: PdfCitation[];
  imageSource: HostConnection['imageSource'];
  textStyle: StyleProp<TextStyle>;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  return <View accessibilityLabel="PDF sources">
    {citations.map((citation) => {
      const title = `${citation.name} · page ${citation.page}`;
      const key = JSON.stringify([citation.hash, citation.page, citation.name]);
      const selected = open === key;
      return <View key={key}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: selected }} onPress={() => {
          setUnavailable(false);
          setOpen(selected ? null : key);
        }}>
          <Text style={textStyle}>{title}</Text>
        </Pressable>
        {selected && (unavailable ? <Text style={textStyle}>This saved page is unavailable.</Text>
          : <Image source={imageSource(citation.hash)} accessibilityLabel={title} resizeMode="contain"
              style={{ width: '100%', height: 420 }} onError={() => setUnavailable(true)} />)}
      </View>;
    })}
  </View>;
}
