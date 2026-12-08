import { Prose } from "../../markdown/Prose";
import React, { useMemo } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import {
  pairwiseIntersections, ringCircle, worldToScreen, type PlacedObject, type Point, type Viewport,
} from '@learnt/protocol';
import { AssetImage, type AssetLoader } from '../../AssetImage';
import type { HostConnection } from '../../host';
import { colors } from '../../theme';
import { MathText } from '../math/MathText';

export const objectName = (object: PlacedObject) => object.text.trim() || ({
  text: object.anchorId ? 'Attached label' : 'Note',
  rect: 'Box', ellipse: 'Ellipse', ring: 'Ring', mark: 'Candidate mark', image: 'Photo', pen: 'Stroke', arrow: 'Arrow',
  chess: 'Chess board',
})[object.kind];

const accent = '#155e75';
const selectedInk = '#047f98';
const box = (x: number, y: number, width: number, height: number) =>
  ({ position: 'absolute' as const, left: x, top: y, width, height });

export function CanvasDrawing({ objects, viewport, selected, highlight, trail, arrow, imageSource, loadAsset, crossings, graded }: {
  objects: PlacedObject[];
  viewport: Viewport;
  selected: string | null;
  highlight?: string | null;
  trail: Point[];
  arrow: boolean;
  /** Synchronous image URLs (Mac host, offline copies). */
  imageSource?: HostConnection['imageSource'];
  /** Asynchronous asset loads (paired phone, including the encrypted remote channel). */
  loadAsset?: AssetLoader;
  crossings?: boolean;
  graded?: Record<string, boolean>;
}) {
  const points = useMemo(() => crossings ? canvasCrossings(objects) : [], [crossings, objects]);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} accessibilityElementsHidden>
      {objects.map((object) => (
        <Shape
          key={object.id}
          object={object}
          viewport={viewport}
          selected={object.id === selected}
          highlighted={object.id === highlight}
          imageSource={imageSource}
          loadAsset={loadAsset}
          correct={graded?.[object.id]}
        />
      ))}
      {points.map((position, index) => {
        const { x, y } = worldToScreen(viewport, position);
        return <View key={index} style={[box(x - 3, y - 3, 6, 6), styles.crossing]} />;
      })}
      {arrow && trail.length === 2
        ? <Arrow start={worldToScreen(viewport, trail[0]!)} end={worldToScreen(viewport, trail[1]!)} ink={accent} width={2} />
        : <Stroke points={trail.map((p) => worldToScreen(viewport, p))} ink={accent} width={2} />}
    </View>
  );
}

export function canvasCrossings(objects: readonly PlacedObject[]): Point[] {
  return pairwiseIntersections(objects.filter((object) => object.kind === 'ring').slice(0, 16).map(ringCircle), .5)
    .flatMap((entry) => entry.points);
}

function Shape({ object, viewport, selected, highlighted, imageSource, loadAsset, correct }: {
  object: PlacedObject;
  viewport: Viewport;
  selected: boolean;
  highlighted: boolean;
  imageSource?: HostConnection['imageSource'];
  loadAsset?: AssetLoader;
  correct?: boolean;
}) {
  const start = worldToScreen(viewport, object);
  const width = object.width * viewport.zoom;
  const height = object.height * viewport.zoom;
  const frame = box(start.x, start.y, width, height);
  const tutor = object.createdBy === 'tutor' || object.author === 'tutor';
  const ink = correct !== undefined ? (correct ? '#177346' : '#aa411a')
    : selected ? selectedInk : tutor ? colors.tutorInk : colors.secondary;
  const lineWidth = selected ? 3 : 1.8;
  const labelSize = Math.max(8, Math.min(28, 14 * viewport.zoom));
  let shape: React.ReactNode;
  switch (object.kind) {
    case 'pen':
      shape = <Stroke points={(object.points ?? []).map((p) => worldToScreen(viewport, { x: object.x + p.x, y: object.y + p.y }))} ink={ink} width={lineWidth} />;
      break;
    case 'arrow':
      if (object.ends) shape = <Arrow start={worldToScreen(viewport, object.ends[0])} end={worldToScreen(viewport, object.ends[1])} ink={ink} width={lineWidth} />;
      break;
    case 'ring':
    case 'ellipse': {
      // Transform a circle around its centre to draw an ellipse with the stored bounds.
      const diameter = Math.max(1, Math.min(width, height));
      shape = (
        <>
          <View style={[
            box(start.x + (width - diameter) / 2, start.y + (height - diameter) / 2, diameter, diameter),
            { borderRadius: diameter / 2, borderWidth: lineWidth, borderColor: ink, transform: [{ scaleX: width / diameter }, { scaleY: height / diameter }] },
            object.kind === 'ellipse' && { backgroundColor: tutor ? '#eff5ff' : '#f5f5f5' },
          ]} />
          {object.kind === 'ring' && <View style={[box(start.x + width / 2 - 3, start.y + height / 2 - 3, 6, 6), { borderRadius: 3, backgroundColor: ink }]} />}
        </>
      );
      break;
    }
    case 'mark':
      shape = (
        <>
          <View style={[frame, { borderColor: ink, borderWidth: lineWidth, borderRadius: Math.min(width, height) / 2,
            backgroundColor: correct === false ? '#fce7d6' : '#e5f7ee' }]} />
          <Line a={{ x: start.x + width * .25, y: start.y + height * .25 }} b={{ x: start.x + width * .75, y: start.y + height * .75 }} ink={ink} width={lineWidth} />
          <Line a={{ x: start.x + width * .25, y: start.y + height * .75 }} b={{ x: start.x + width * .75, y: start.y + height * .25 }} ink={ink} width={lineWidth} />
        </>
      );
      break;
    case 'image':
      shape = object.assetHash && (imageSource
        ? <Image resizeMode="contain" style={[frame, styles.image]} source={imageSource(object.assetHash)} />
        : loadAsset && <AssetImage resizeMode="contain" style={[frame, styles.image]} assetHash={object.assetHash} loadAsset={loadAsset} />);
      break;
    case 'chess':
      shape = object.chess && <ChessPosition fen={object.chess.fen} left={start.x} top={start.y} size={Math.min(width, height)} />;
      break;
    case 'text':
    case 'rect':
      shape = <View style={[frame, { borderRadius: 5, borderColor: ink, borderWidth: lineWidth, backgroundColor: tutor ? '#eff5ff' : '#fffdf3' }]} />;
      break;
  }

  // Text belongs inside its note/box, or beside the outline for a diagram primitive.
  const label = object.kind === 'chess' && object.chess ? '' : object.text;
  const labelStyle = { fontSize: labelSize, color: tutor ? colors.tutorInk : colors.text };
  const labelLeft = object.kind === 'ring' ? start.x + width / 2 + 7 : start.x + 5;
  const labelTop = object.kind === 'ring' ? start.y + height / 2 - labelSize - 2 : start.y + 4;
  return (
    <>
      {shape}
      {(selected || highlighted) && <View style={[frame, styles.outline, { borderColor: selected ? selectedInk : '#bf7b13' }]} />}
      {!!label && (
        <View style={[styles.label, {
          left: labelLeft,
          top: labelTop,
          width: object.kind === 'ring' ? Math.max(72, width / 2) : Math.max(16, width - 10),
          maxHeight: object.kind === 'ring' ? undefined : height,
        }]}>
          {object.transcription?.format === 'text' ? <Text style={labelStyle} selectable>{label}</Text>
            : (tutor || object.sourceMessageId) && !object.transcription ? <Prose text={label} style={labelStyle} />
            : <MathText text={label} style={{ ...labelStyle, fontWeight: '600' }} />}
        </View>
      )}
    </>
  );
}

const chessGlyphs: Record<string, string> = {
  k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
  K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
};

function ChessPosition({ fen, left, top, size }: { fen: string; left: number; top: number; size: number }) {
  const placement = fen.split(' ')[0] ?? '';
  const squares = placement.replace(/[1-8]/g, (count) => '.'.repeat(Number(count))).replaceAll('/', '');
  const side = size / 8;
  return Array.from(squares, (piece, index) => {
    const row = Math.floor(index / 8);
    const col = index % 8;
    return (
      <View key={index} style={[box(left + col * side, top + row * side, side, side), styles.chessSquare,
        { backgroundColor: (row + col) % 2 ? '#829981' : '#e7e7d0' }]}>
        {chessGlyphs[piece] && <Text style={{ color: '#18231d', fontSize: side * .85 }}>{chessGlyphs[piece]}</Text>}
      </View>
    );
  });
}

function Line({ a, b, ink, width }: { a: Point; b: Point; ink: string; width: number }) {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  return <View style={[
    box((a.x + b.x - length) / 2, (a.y + b.y - width) / 2, length, width),
    { backgroundColor: ink, borderRadius: width / 2, transform: [{ rotate: `${angle}rad` }] },
  ]} />;
}

function Stroke({ points, ink, width }: { points: Point[]; ink: string; width: number }) {
  return points.slice(1).map((point, i) => <Line key={i} a={points[i]!} b={point} ink={ink} width={width} />);
}

function Arrow({ start, end, ink, width }: { start: Point; end: Point; ink: string; width: number }) {
  const direction = Math.atan2(end.y - start.y, end.x - start.x);
  const size = Math.min(11, Math.hypot(end.x - start.x, end.y - start.y) * .35);
  return (
    <>
      <Line a={start} b={end} ink={ink} width={width} />
      {[-.5, .5].map((angle) => (
        <Line key={angle} a={end} b={{ x: end.x - size * Math.cos(direction + angle), y: end.y - size * Math.sin(direction + angle) }} ink={ink} width={width} />
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  chessSquare: { alignItems: 'center', justifyContent: 'center' },
  image: { backgroundColor: colors.subtle, borderRadius: 4 },
  outline: { borderWidth: 1.5, borderStyle: 'dashed', borderRadius: 5 },
  label: { position: 'absolute', overflow: 'hidden' },
  crossing: { borderWidth: 1, borderColor: '#a15c16', borderRadius: 3, backgroundColor: '#fbedcc' },
});
