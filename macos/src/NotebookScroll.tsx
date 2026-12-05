import React, { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

interface Restore {
  desired: number;
  requested?: number;
  staleOffsets?: number[];
}

export function NotebookScroll({ active, offset, onPosition, children }: {
  active: boolean;
  offset?: number;
  onPosition: (scrollTop: number) => void;
  children: ReactNode;
}) {
  const scroll = useRef<ScrollView>(null);
  const visible = useRef(false);
  const restore = useRef<Restore | null>(null);
  const nativeTop = useRef(0);
  const [viewport, setViewport] = useState(0);
  const [height, setHeight] = useState<number>();

  useLayoutEffect(() => {
    visible.current = active;
    return () => {
      visible.current = false;
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active || offset === undefined || !viewport || height === undefined) return;
    const current = restore.current ??= { desired: Math.max(0, Math.round(offset)) };
    const previous = current.requested;
    if (previous === undefined) onPosition(current.desired);
    if (previous === current.desired && !current.staleOffsets) return;

    const requested = Math.max(0, Math.min(current.desired, Math.floor(height - viewport)));
    if (previous === requested) return;
    current.requested = requested;
    // The keyed native view keeps its offset while hidden. A scrollTo at that
    // offset is a no-op in AppKit and does not produce an onScroll callback.
    if (requested === nativeTop.current && !current.staleOffsets) return;

    // Remember layout echoes and intermediate clamps while the restore moves
    // toward its saved destination. Native events can arrive after layout grows.
    const stale = current.staleOffsets ??= [0, nativeTop.current];
    if (previous !== undefined) stale.push(previous);
    scroll.current?.scrollTo({ y: requested, animated: false });
  }, [active, offset, viewport, height, onPosition]);

  return (
    <ScrollView ref={scroll} style={styles.content} scrollEventThrottle={16}
      onLayout={({ nativeEvent }) => setViewport(nativeEvent.layout.height)}
      onScroll={({ nativeEvent }) => {
        const current = restore.current;
        if (!visible.current || current?.requested === undefined) return;
        const top = Math.max(0, Math.round(nativeEvent.contentOffset.y));
        if (height === undefined || top > Math.max(0, Math.ceil(height - viewport))) return;
        if (current.staleOffsets) {
          if (Math.abs(top - current.requested) <= 1) {
            // AppKit can round the requested offset. Keep the saved position.
            nativeTop.current = top;
            current.staleOffsets = undefined;
            return;
          }
          if (current.staleOffsets.some((stale) => Math.abs(top - stale) <= 1)) return;
          // The requested echo can be coalesced with the learner's first scroll.
          // An offset outside the obsolete positions can be recorded immediately.
          current.staleOffsets = undefined;
        }
        if (top === nativeTop.current) return;
        nativeTop.current = top;
        current.desired = top;
        current.requested = top;
        onPosition(top);
      }}>
      <View style={styles.document} onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)}>
        {children}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { flex: 1 },
  document: { padding: 20, gap: 16 },
});
