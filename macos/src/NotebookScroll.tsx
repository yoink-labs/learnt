import React, { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

interface Restore {
  desired: number;
  requested?: number;
  confirmed: boolean;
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
  const [viewport, setViewport] = useState(0);
  const [height, setHeight] = useState<number>();

  useLayoutEffect(() => {
    visible.current = active;
    return () => {
      visible.current = false;
      restore.current = null;
    };
  }, [active]);

  useLayoutEffect(() => {
    if (!active || offset === undefined || !viewport || height === undefined) return;
    const current = restore.current ??= { desired: Math.max(0, Math.round(offset)), confirmed: false };
    if (current.requested === undefined) onPosition(current.desired);
    if (current.confirmed && current.requested === current.desired) return;

    const requested = Math.max(0, Math.min(current.desired, Math.floor(height - viewport)));
    if (current.requested === requested) return;
    current.requested = requested;
    // A fresh scroll view starts at zero and may emit no callback for a zero request.
    current.confirmed = requested === 0;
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
        if (!current.confirmed) {
          // AppKit can deliver layout events before the async scrollTo command takes effect.
          if (top === current.requested) current.confirmed = true;
          return;
        }
        if (top === current.requested) return;
        // A later scroll after the restore reached its bound takes precedence over a
        // pending deeper offset. Until then, let additional content grow into that offset.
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
