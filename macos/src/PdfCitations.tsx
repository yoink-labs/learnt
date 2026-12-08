import React, { useState } from 'react';
import { Image, Pressable, Text, View, type StyleProp, type TextStyle } from 'react-native';
import type { PdfCitation } from '@learnt/protocol';
import { AssetImage, type AssetLoader } from './AssetImage';
import type { HostConnection } from './host';

export function PdfCitations({ citations, imageSource, loadAsset, textStyle }: {
  citations: PdfCitation[];
  imageSource?: HostConnection['imageSource'];
  /** Async loads for the paired phone, which may reach the Mac only over the encrypted remote channel. */
  loadAsset?: AssetLoader;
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
          : imageSource ? <Image source={imageSource(citation.hash)} accessibilityLabel={title} resizeMode="contain"
              style={{ width: '100%', height: 420 }} onError={() => setUnavailable(true)} />
          : loadAsset && <AssetImage assetHash={citation.hash} loadAsset={loadAsset} accessibilityLabel={title} resizeMode="contain"
              style={{ width: '100%', height: 420 }} onError={() => setUnavailable(true)} />)}
      </View>;
    })}
  </View>;
}
