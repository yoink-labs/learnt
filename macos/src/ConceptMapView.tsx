import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  conceptSourceKey, type CanvasObject, type ConceptConnection, type ConceptEvidence, type ConceptGraph, type ConceptSource,
  type Point, type SearchLocation,
} from '@learnt/protocol';
import type { HostConnection, MacHostConnection } from './host';
import { Prose } from './markdown/Prose';
import { Diagram } from './QuestionBankView';

type Palette = typeof import('./theme').colors;
type Styles = ReturnType<typeof makeStyles>;
// Photos address a live canvas placement in libraries serving the newer protocol.
type AppearanceSource = ConceptSource | { kind: 'photo'; lessonId: string; objectId: string };
type OpenSource = (location: SearchLocation) => void;
const rowHeight = 206;
const nodeRadius = (references: number) => Math.min(78, 48 + 10 * Math.sqrt(Math.max(0, references - 1)));
const references = (count: number) => `${count} ${count === 1 ? 'reference' : 'references'}`;

function Line({ from, to, ink }: { from: Point; to: Point; ink: string }) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  return <View style={{
    position: 'absolute', width: length, height: 1.5, backgroundColor: ink,
    left: (from.x + to.x - length) / 2, top: (from.y + to.y) / 2,
    transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }],
  }} />;
}

function Edge({ from, to, label, bend, ink, styles }: {
  from: Point & { r: number }; to: Point & { r: number };
  label: ConceptConnection['relation']; bend: number; ink: string; styles: Styles;
}) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const mid = { x: (from.x + to.x) / 2 - dy * bend / length, y: (from.y + to.y) / 2 + dx * bend / length };
  const away = (center: Point & { r: number }) => {
    const angle = Math.atan2(mid.y - center.y, mid.x - center.x);
    return { x: center.x + (center.r + 3) * Math.cos(angle), y: center.y + (center.r + 3) * Math.sin(angle) };
  };
  const start = away(from);
  const end = away(to);
  const angle = Math.atan2(mid.y - end.y, mid.x - end.x);
  return <>
    <Line from={start} to={mid} ink={ink} />
    <Line from={mid} to={end} ink={ink} />
    {[-.55, .55].map((wing) => <Line key={wing} from={end}
      to={{ x: end.x + 8 * Math.cos(angle + wing), y: end.y + 8 * Math.sin(angle + wing) }} ink={ink} />)}
    <Text style={[styles.edgeLabel, { left: mid.x - 60, top: mid.y - 26, color: ink }]}>{label}</Text>
  </>;
}

function Graph({ graph, width, selected, onSelect, colors, styles }: {
  graph: ConceptGraph; width: number; selected?: string; onSelect: (id: string) => void; colors: Palette; styles: Styles;
}) {
  const columns = graph.concepts.length === 1 ? 1 : 2;
  const points = graph.concepts.map((node, index) => ({
    ...node, x: (width / columns) * (index % columns + .5),
    y: rowHeight * (Math.floor(index / columns) + .5), r: nodeRadius(node.referenceCount),
  }));
  const byId = new Map(points.map((node) => [node.id, node]));
  const pairs = new Map<string, Map<string, ConceptConnection>>();
  for (const edge of graph.connections) {
    const key = JSON.stringify([edge.from, edge.to].sort());
    const relations = pairs.get(key) ?? new Map<string, ConceptConnection>();
    relations.set(JSON.stringify([edge.from, edge.to, edge.relation]), edge);
    pairs.set(key, relations);
  }

  return <ScrollView style={styles.graph} contentContainerStyle={styles.graphContent} testID="concept-graph">
    <View style={{ width, height: Math.ceil(points.length / columns) * rowHeight }}>
      <View pointerEvents="none" accessibilityElementsHidden style={StyleSheet.absoluteFill}>
        {[...pairs.values()].flatMap((relations) => [...relations.values()].map((edge, index) => {
          const from = byId.get(edge.from), to = byId.get(edge.to);
          if (!from || !to || from === to) return null;
          const parallel = (index - (relations.size - 1) / 2) * Math.min(30, 90 / relations.size);
          const longColumn = from.x === to.x && Math.abs(from.y - to.y) > rowHeight;
          const bend = (parallel + (longColumn ? (from.x < width / 2 ? 84 : -84) : 0)) * (from.id < to.id ? -1 : 1);
          const related = selected === from.id || selected === to.id;
          return <Edge key={edge.id} from={from} to={to} label={edge.relation} styles={styles}
            bend={bend} ink={related ? colors.tutorInk : colors.secondary} />;
        }))}
      </View>
      {points.map((node) => <Pressable key={node.id} testID={`concept-node-${node.id}`} accessibilityRole="button"
        accessibilityLabel={`${node.name}, ${references(node.referenceCount)}`} accessibilityState={{ selected: node.id === selected }}
        onPress={() => onSelect(node.id)}
        style={[styles.node, node.id === selected && styles.selectedNode,
          { width: 2 * node.r, height: 2 * node.r, left: node.x - node.r, top: node.y - node.r, borderRadius: node.r }]}>
        <Text style={styles.nodeName} numberOfLines={3}>{node.name}</Text>
        <Text style={styles.meta}>{references(node.referenceCount)}</Text>
      </Pressable>)}
    </View>
  </ScrollView>;
}

export function conceptSourceLocation(source: ConceptSource): SearchLocation {
  if (source.kind === 'notebook') return {
    kind: 'notebook', lessonId: source.lessonId, pageId: source.pageId,
    blockId: source.blockId, passageRevision: source.revision,
  };
  if (source.kind === 'photo') return { kind: 'object', lessonId: source.lessonId, objectId: source.objectId };
  return source;
}

export function CanvasAppearance({ conn, lessonId, objectId, revision, width, textStyle, errorStyle }: {
  conn: HostConnection; lessonId: string; objectId: string; revision: number; width: number;
  textStyle: React.ComponentProps<typeof Text>['style']; errorStyle: React.ComponentProps<typeof Text>['style'];
}) {
  const [result, setResult] = useState<CanvasObject[] | string>();
  useEffect(() => {
    let active = true;
    const load = async () => {
      const { revisions } = await conn.api.objectRevisions(lessonId, objectId);
      const cited = revisions.find((entry) => entry.revision === revision);
      if (!cited) throw new Error('The cited canvas revision is unavailable.');
      const { objects } = await conn.api.canvasAt(lessonId, cited.sequence);
      const object = objects.find((entry) => entry.id === objectId && !entry.deleted);
      if (!object) throw new Error('The cited canvas object is unavailable.');
      const anchor = object.anchorId ?? object.id;
      return objects.filter((entry) => entry.id === anchor || entry.anchorId === anchor);
    };
    load().then(
      (objects) => { if (active) setResult(objects); },
      (error: Error) => { if (active) setResult(error.message); },
    );
    return () => { active = false; };
  }, [conn, lessonId, objectId, revision]);
  return Array.isArray(result)
    ? <Diagram objects={result} attempt={null} focusId={objectId} width={width} maxHeight={180}
      imageSource={conn.imageSource} accessibilityLabel={`Canvas object at revision ${revision}`} />
    : <Text style={typeof result === 'string' ? errorStyle : textStyle}>{result ?? 'Loading canvas object…'}</Text>;
}

function Appearance({ conn, evidence, onOpen, width, styles, testID }: {
  conn: HostConnection; evidence: Omit<ConceptEvidence, 'source'> & { source: AppearanceSource }; onOpen: OpenSource; width: number; styles: Styles; testID: string;
}) {
  const [preview, setPreview] = useState(false);
  const { source, lessonTitle, quote, available } = evidence;
  const label = source.kind === 'notebook' ? 'Notebook passage' : source.kind === 'message' ? 'Chat passage' : source.kind === 'photo' ? 'Photo' : 'Canvas object';
  const action = source.kind === 'notebook' ? 'Open in notebook' : source.kind === 'message' ? 'Open in chat'
    : source.kind === 'photo' ? 'Open photo' : preview ? 'Hide canvas object' : 'View canvas object';
  return <View style={styles.evidence} testID={testID}>
    <Text style={styles.evidenceTitle}>{lessonTitle}</Text>
    <Text style={styles.meta}>{source.kind === 'object' ? `${label} · Revision ${source.revision}` : label}</Text>
    <Prose text={quote} style={styles.body} />
    {available ? <Pressable accessibilityRole="button" accessibilityLabel={`${action}, ${lessonTitle}`}
      testID={`${testID}-open`} style={styles.action} onPress={() => {
        if (source.kind === 'object') setPreview(!preview);
        else onOpen(conceptSourceLocation(source));
      }}>
      <Text style={styles.actionText}>{action}</Text>
    </Pressable> : <Text style={styles.meta}>{label} unavailable</Text>}
    {available && preview && source.kind === 'object' &&
      <CanvasAppearance conn={conn} {...source} width={width} textStyle={styles.meta} errorStyle={styles.error} />}
  </View>;
}

export function ConceptMapView({ conn, colors, scale, initialConceptId, onOpen }: {
  conn: MacHostConnection; colors: Palette; scale: number; initialConceptId?: string; onOpen: OpenSource;
}) {
  const styles = makeStyles(colors, scale);
  const [load, setLoad] = useState<ConceptGraph | string>();
  const [attempt, setAttempt] = useState(0);
  const [selected, select] = useState(initialConceptId);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  useEffect(() => {
    let active = true;
    conn.api.concepts().then(
      (graph) => { if (active) setLoad(graph); },
      (error: Error) => { if (active) setLoad(error.message); },
    );
    return () => { active = false; };
  }, [conn, attempt]);

  const graph = typeof load === 'object' ? load : undefined;
  const node = graph?.concepts.find((concept) => concept.id === selected);
  const wide = workspaceWidth >= 660;
  const detailWidth = wide ? Math.max(280, Math.min(360, Math.round(workspaceWidth * .38))) : workspaceWidth;
  const graphWidth = Math.min(600, (wide ? workspaceWidth - detailWidth : workspaceWidth) || 400);
  const previewWidth = Math.max(120, Math.min(300, detailWidth - 66));

  return <View style={styles.root} testID="concept-map">
    <View style={styles.header}><Text accessibilityRole="header" style={styles.title}>Concept map</Text></View>
    {graph && selected && !node && <Text accessibilityRole="alert" style={[styles.meta, styles.status]}>This concept is no longer available.</Text>}
    {typeof load === 'string' ? <View style={styles.status}>
      <Text accessibilityRole="alert" style={styles.error}>{load}</Text>
      <Pressable accessibilityRole="button" style={styles.action} onPress={() => { setLoad(undefined); setAttempt(attempt + 1); }}>
        <Text style={styles.actionText}>Retry</Text>
      </Pressable>
    </View> : !graph ? <Text style={[styles.meta, styles.status]}>Loading concepts…</Text>
      : !graph.concepts.length ? <Text style={[styles.meta, styles.status]}>Connect two passages in a lesson to start your concept map.</Text>
        : <View style={[styles.root, wide && styles.wide]} onLayout={({ nativeEvent }) => setWorkspaceWidth(nativeEvent.layout.width)}>
          <Graph graph={graph} width={graphWidth} selected={selected} onSelect={select} colors={colors} styles={styles} />
          {node && <ScrollView key={node.id} testID="concept-details"
            style={[styles.details, wide ? { width: detailWidth, borderLeftWidth: 1 } : { flex: 1, borderTopWidth: 1 }]}
            contentContainerStyle={styles.detailContent}>
            <View style={styles.detailHead}>
              <View style={styles.detailTitle}>
                <Text accessibilityRole="header" style={styles.subtitle}>{node.name}</Text>
                <Text style={styles.meta}>{node.referenceCount} distinct {node.referenceCount === 1 ? 'reference' : 'references'}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Close concept details" style={styles.action} onPress={() => select(undefined)}>
                <Text style={styles.actionText}>Close</Text>
              </Pressable>
            </View>
            <Text accessibilityRole="header" style={styles.section}>Appearances</Text>
            {node.appearances.map((evidence) => <Appearance key={conceptSourceKey(evidence.source)} conn={conn} evidence={evidence}
              onOpen={onOpen} width={previewWidth} styles={styles} testID="concept-appearance" />)}
            {(['Connections', 'Backlinks'] as const).map((heading) => {
              const incoming = heading === 'Backlinks';
              const edges = graph.connections.filter((edge) => (incoming ? edge.to : edge.from) === node.id);
              if (!edges.length) return null;
              return <View key={heading} style={styles.relations}>
                <Text accessibilityRole="header" style={styles.section}>{heading}</Text>
                {edges.map((edge) => {
                  const from = graph.concepts.find((concept) => concept.id === edge.from)?.name;
                  const to = graph.concepts.find((concept) => concept.id === edge.to)?.name;
                  return <View key={edge.id} style={styles.connection}>
                    <Text style={styles.evidenceTitle}>{from} {edge.relation} {to}</Text>
                    <Prose text={edge.explanation} style={styles.meta} />
                    <Appearance conn={conn} evidence={incoming ? edge.source : edge.target} onOpen={onOpen}
                      width={previewWidth} styles={styles} testID={incoming ? 'concept-backlink' : 'concept-connection'} />
                  </View>;
                })}
              </View>;
            })}
          </ScrollView>}
        </View>}
  </View>;
}

export function LessonConnections({ conn, lessonId, colors, scale, onOpen, onClose }: {
  conn: HostConnection; lessonId: string; colors: Palette; scale: number; onOpen: OpenSource; onClose: () => void;
}) {
  const styles = makeStyles(colors, scale);
  const [load, setLoad] = useState<ConceptGraph | string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    conn.api.concepts(lessonId).then(
      (graph) => { if (active) setLoad(graph); },
      (error: Error) => { if (active) setLoad(error.message); },
    );
    return () => { active = false; };
  }, [conn, lessonId, attempt]);

  return <View style={styles.root} testID="lesson-connections">
    <View style={[styles.header, styles.detailHead]}>
      <Text accessibilityRole="header" style={styles.title}>Lesson connections</Text>
      <Pressable accessibilityRole="button" testID="close-lesson-connections" style={styles.action} onPress={onClose}>
        <Text style={styles.actionText}>Close</Text>
      </Pressable>
    </View>
    {typeof load === 'string' ? <View style={styles.status}>
      <Text accessibilityRole="alert" style={styles.error}>{load}</Text>
      <Pressable accessibilityRole="button" style={styles.action} onPress={() => { setLoad(undefined); setAttempt(attempt + 1); }}>
        <Text style={styles.actionText}>Retry</Text>
      </Pressable>
    </View> : !load ? <Text style={[styles.meta, styles.status]}>Loading connections…</Text> :
      <ScrollView contentContainerStyle={styles.detailContent}>
        {(['From this lesson', 'Backlinks'] as const).map((heading) => {
          const incoming = heading === 'Backlinks';
          const edges = load.connections.filter((edge) => (incoming ? edge.target : edge.source).source.lessonId === lessonId);
          const side = incoming ? 'incoming' : 'outgoing';
          return <View key={heading} style={styles.relations} testID={`lesson-connections-${side}`}>
            <Text accessibilityRole="header" style={styles.section}>{heading}</Text>
            {!edges.length && <Text style={styles.meta}>{incoming ? 'No links to this lesson yet.' : 'No links from this lesson yet.'}</Text>}
            {edges.map((edge) => {
              const from = load.concepts.find((node) => node.id === edge.from)?.name;
              const to = load.concepts.find((node) => node.id === edge.to)?.name;
              return <View key={edge.id} style={styles.connection} testID="lesson-connection">
                <Text style={styles.evidenceTitle}>{from} {edge.relation} {to}</Text>
                <Prose text={edge.explanation} style={styles.body} />
                <View style={styles.evidencePair}>
                  {[edge.source, edge.target].map((evidence, index) => {
                    const endpoint = index === 0 ? 'source' : 'target';
                    return <View key={endpoint} style={styles.endpoint}>
                      <Appearance conn={conn} evidence={evidence} onOpen={onOpen} width={240} styles={styles}
                        testID={`lesson-connection-${side}-${endpoint}`} />
                    </View>;
                  })}
                </View>
              </View>;
            })}
          </View>;
        })}
      </ScrollView>}
  </View>;
}

function makeStyles(colors: Palette, scale: number) {
  return StyleSheet.create({
    root: { flex: 1 },
    wide: { flexDirection: 'row' },
    header: { paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderColor: colors.hairline },
    title: { color: colors.text, fontSize: 20 * scale, fontWeight: '600' },
    subtitle: { color: colors.text, fontSize: 18 * scale, fontWeight: '600' },
    status: { padding: 20, gap: 8 },
    meta: { color: colors.secondary, fontSize: 12 * scale },
    body: { color: colors.text, fontSize: 13 * scale },
    error: { color: colors.errorText, fontSize: 13 * scale },
    graph: { flex: 1, backgroundColor: colors.sidebar },
    graphContent: { alignItems: 'center' },
    node: { position: 'absolute', alignItems: 'center', justifyContent: 'center', gap: 3, padding: 8,
      backgroundColor: colors.canvas, borderWidth: 1, borderColor: colors.border },
    selectedNode: { borderWidth: 2, borderColor: colors.tutorInk, backgroundColor: colors.tutorBadgeBg },
    nodeName: { color: colors.text, fontSize: 12 * scale, fontWeight: '600', textAlign: 'center' },
    edgeLabel: { position: 'absolute', width: 120, color: colors.secondary, fontSize: 11 * scale, textAlign: 'center',
      backgroundColor: colors.sidebar },
    details: { borderColor: colors.hairline, backgroundColor: colors.canvas },
    detailContent: { padding: 16, gap: 10 },
    detailHead: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 },
    detailTitle: { flex: 1, gap: 4 },
    section: { color: colors.text, fontSize: 14 * scale, fontWeight: '600', marginTop: 8 },
    evidence: { padding: 10, gap: 5, backgroundColor: colors.subtle, borderRadius: 6 },
    evidencePair: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    endpoint: { flexGrow: 1, flexBasis: 240, minWidth: 0 },
    evidenceTitle: { color: colors.text, fontSize: 13 * scale, fontWeight: '600' },
    relations: { gap: 10 },
    connection: { borderTopWidth: 1, borderColor: colors.hairline, paddingTop: 9, gap: 6 },
    action: { alignSelf: 'flex-start', minHeight: 30, justifyContent: 'center', paddingHorizontal: 5, borderRadius: 4 },
    actionText: { color: colors.tutorInk, fontSize: 12 * scale, fontWeight: '600' },
  });
}
