import React, { useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View, type GestureResponderEvent, type NativeTouchEvent } from 'react-native';
import {
  API_PREFIX, hitCanvasObject, layoutObjects, panBy, screenToWorld, zoomAt,
  type CanvasObject, type PlacedObject, type Point, type Viewport,
} from '@learnt/protocol';
import { CanvasDrawing } from './CanvasDrawing';

export type Tool = 'select' | 'text' | 'pen' | 'arrow' | 'mark';
export type CanvasSize = { width: number; height: number };
const point = (touch: NativeTouchEvent): Point => ({ x: touch.locationX, y: touch.locationY });
const FALLBACK_OFFSET = { x: 0, y: 0 };
const length = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

type Gesture =
  | { kind: 'single'; start: Point; last: Point; view: Viewport; tool: Tool; hit?: PlacedObject; stored?: CanvasObject; path: Point[] }
  | { kind: 'pinch'; view: Viewport; anchor: Point; distance: number };

interface Props {
  objects: CanvasObject[];
  selected: string | null;
  highlighted?: string | null;
  viewport: Viewport;
  tool: Tool;
  readOnly: boolean;
  hostUrl: string;
  authorization: string;
  crossings?: boolean;
  graded?: Record<string, boolean>;
  onLayout: (size: CanvasSize) => void;
  onView: (viewport: Viewport) => void;
  onTap: (point: Point, hit?: PlacedObject) => void;
  onMove: (object: CanvasObject, offset: Point) => void;
  onDraw: (tool: 'pen' | 'arrow', points: Point[], fromId?: string, toId?: string) => void;
}

export function CanvasBoard(props: Props) {
  const { objects, selected, highlighted, viewport, tool, readOnly, hostUrl, authorization } = props;
  const gesture = useRef<Gesture | null>(null);
  const draftView = useRef<Viewport | null>(null);
  const [preview, setPreview] = useState<{ view?: Viewport; id?: string; offset?: Point; path?: Point[] }>({});
  const laidOut = useMemo(() => layoutObjects(objects), [objects]);

  const clear = () => {
    gesture.current = null;
    draftView.current = null;
    setPreview({});
  };

  const sample = (event: GestureResponderEvent) => {
    const current = gesture.current;
    if (!current) return;
    const touches = event.nativeEvent.touches;
    if (touches.length >= 2) {
      const a = point(touches[0]!);
      const b = point(touches[1]!);
      const anchor = midpoint(a, b);
      const distance = Math.max(1, length(a, b));
      if (current.kind === 'single') {
        gesture.current = { kind: 'pinch', view: draftView.current ?? viewport, anchor, distance };
        setPreview({ view: draftView.current ?? viewport });
        return;
      }
      const zoomed = zoomAt(current.view, distance / current.distance, current.anchor);
      const view = panBy(zoomed, anchor.x - current.anchor.x, anchor.y - current.anchor.y);
      draftView.current = view;
      setPreview({ view });
      return;
    }
    if (current.kind !== 'single' || !touches.length) return;
    current.last = point(touches[0]!);
    if (current.tool !== 'pen' && length(current.start, current.last) < 5) return;

    const { view, start, last, hit } = current;
    const offset = { x: (last.x - start.x) / view.zoom, y: (last.y - start.y) / view.zoom };
    if (current.tool === 'pen') {
      const world = screenToWorld(view, last);
      if (current.path.length < 1000 && length(current.path[current.path.length - 1]!, world) * view.zoom >= 2) current.path.push(world);
      setPreview({ path: [...current.path] });
    } else if (current.tool === 'arrow') {
      setPreview({ path: [current.path[0]!, screenToWorld(view, last)] });
    } else if (current.tool === 'select') {
      if (hit && !readOnly) setPreview({ id: hit.id, offset });
      else {
        const next = panBy(view, last.x - start.x, last.y - start.y);
        draftView.current = next;
        setPreview({ view: next });
      }
    }
  };

  const finish = (event: GestureResponderEvent) => {
    const current = gesture.current;
    const transformed = draftView.current;
    clear();
    if (!current) return;
    if (current.kind === 'pinch') {
      if (transformed) props.onView(transformed);
      return;
    }
    const end = event.nativeEvent.changedTouches[0];
    const last = end ? point(end) : current.last;
    const { view, start, hit, path } = current;
    const world = screenToWorld(view, last);
    const moved = Math.max(length(start, last), length(start, current.last)) >= 5;
    if (current.tool === 'select' && moved) {
      if (current.stored && !readOnly) {
        const offset = { x: (last.x - start.x) / view.zoom, y: (last.y - start.y) / view.zoom };
        props.onMove(current.stored, offset);
      } else {
        props.onView(panBy(view, last.x - start.x, last.y - start.y));
      }
    } else if (!readOnly && current.tool === 'pen' && (path.length > 1 || length(start, last) >= 2)) {
      props.onDraw('pen', [...path, world]);
    } else if (!readOnly && current.tool === 'arrow' && moved) {
      const target = hitCanvasObject(laidOut, world, 12 / view.zoom);
      props.onDraw('arrow', [path[0]!, world], hit?.kind === 'arrow' ? undefined : hit?.id,
        target?.id !== hit?.id && target?.kind !== 'arrow' ? target?.id : undefined);
    } else if (!moved) {
      props.onTap(world, hit);
    }
  };

  const shown = preview.id
    ? layoutObjects(objects.map((object) => object.id === preview.id
        ? { ...object, x: object.x + (preview.offset ?? FALLBACK_OFFSET).x, y: object.y + (preview.offset ?? FALLBACK_OFFSET).y }
        : object))
    : laidOut;

  return (
    <View
      testID="canvas-board"
      style={styles.board}
      onLayout={(event) => props.onLayout(event.nativeEvent.layout)}
      onStartShouldSetResponder={() => true}
      onResponderGrant={(event) => {
        const start = point(event.nativeEvent);
        const world = screenToWorld(viewport, start);
        const hit = hitCanvasObject(laidOut, world, 12 / viewport.zoom);
        const stored = hit && objects.find((object) => object.id === hit.id);
        gesture.current = { kind: 'single', start, last: start, view: viewport, tool: readOnly ? 'select' : tool, hit, stored, path: [world] };
      }}
      onResponderMove={sample}
      onResponderRelease={finish}
      onResponderTerminate={clear}
      onResponderTerminationRequest={() => false}>
      {!objects.length && (
        <View pointerEvents="none" style={styles.empty}>
          <Text style={styles.emptyText}>{readOnly ? 'There are no objects in this view.' : 'Add text, draw, or ask your tutor for a diagram.'}</Text>
        </View>
      )}
      <CanvasDrawing objects={shown} viewport={preview.view ?? viewport} selected={preview.id ?? selected} highlight={highlighted}
        imageSource={(hash) => ({ uri: `${hostUrl}${API_PREFIX}/assets/${encodeURIComponent(hash)}`, headers: { authorization } })}
        trail={preview.path ?? []} arrow={tool === 'arrow'}
        crossings={props.crossings} graded={props.graded} />
    </View>
  );
}

const styles = StyleSheet.create({
  board: { flex: 1, overflow: 'hidden', backgroundColor: '#fbfbf9' },
  empty: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', padding: 36 },
  emptyText: { fontSize: 15, color: '#52525b', textAlign: 'center' },
});
