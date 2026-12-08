import React, { useEffect, useState } from 'react';
import { Image, type ImageProps } from 'react-native';

/** An `<Image>` source for a stored asset; `headers` carries the device bearer on LAN routes. */
export type AssetSource = { uri: string; headers?: Record<string, string> };
/** Resolves an asset hash asynchronously, e.g. over the encrypted remote channel. Must be referentially stable. */
export type AssetLoader = (assetHash: string) => Promise<AssetSource>;

/** Render a stored asset once `loadAsset` resolves it; nothing while loading, `onError` if it cannot load. */
export function AssetImage({ assetHash, loadAsset, onError, ...image }: Omit<ImageProps, 'source'> & {
  assetHash: string;
  loadAsset: AssetLoader;
}) {
  const [source, setSource] = useState<AssetSource | null>(null);
  useEffect(() => {
    let active = true;
    setSource(null);
    void loadAsset(assetHash).then((resolved) => {
      if (active) setSource(resolved);
    }).catch((error) => {
      if (active) onError?.({ nativeEvent: { error } } as never);
    });
    return () => { active = false; };
    // onError is a notification only; re-running the load when a parent re-renders would refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetHash, loadAsset]);
  return source ? <Image {...image} source={source} onError={onError} /> : null;
}
