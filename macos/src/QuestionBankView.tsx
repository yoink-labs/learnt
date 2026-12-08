import { Prose } from "./markdown/Prose";
/**
 * The question bank in the native Mac window (S13): the same cards, Revisit and
 * Practice as the browser, over the same host API and shared helpers.
 * Revisit draws the diagram frozen when asked with plain views
 * (rings as circles, marks with how they were graded).
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  bankTopics,
  cardBadge,
  cardFoot,
  cardKind,
  diagramBounds,
  filterBank,
  firstAnswerHelp,
  firstAnswerText,
  gradedMarks,
  layoutObjects,
  newCommandId,
  SKILL_STATUS_TEXT,
  type BankEntry,
  type CanvasObject,
  type CardRevisit,
  type QuestionBank,
  type Attempt,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import { colors } from './theme';

const topicName = (topic: string | null) => (topic === 'gps' ? 'GPS' : topic ? topic.charAt(0).toUpperCase() + topic.slice(1) : 'General');
/** Math source shows as written in the Mac window (no renderer here); drop the delimiters. */
const plain = (text: string) => text.replace(/\$\$?/g, '');

const TONE: Record<ReturnType<typeof cardBadge>['tone'], { bg: string; fg: string }> = {
  good: { bg: '#dcfce7', fg: '#15803d' },
  help: { bg: colors.warnBg, fg: colors.warnText },
  due: { bg: colors.errorBg, fg: colors.errorText },
  neutral: { bg: colors.subtle, fg: colors.secondary },
};

/** The frozen diagram with views: rings and marks scaled into `width`. S14 search previews outline `focusId`. */
export function Diagram({ objects, attempt, width, maxHeight = 320, focusId, testID = 'frozen-diagram', points = [], onMark, imageSource, accessibilityLabel }: {
  objects: CanvasObject[];
  attempt: Attempt | null;
  width: number;
  maxHeight?: number;
  focusId?: string;
  testID?: string;
  accessibilityLabel?: string;
  points?: readonly import('@learnt/protocol').Point[]; onMark?: (point: import('@learnt/protocol').Point) => void;
  imageSource?: HostConnection['imageSource'];
}) {
  const placed = layoutObjects(objects.filter((o) => !o.deleted));
  const box = diagramBounds(placed);
  const scale = width / box.width;
  const height = Math.min(maxHeight, box.height * scale);
  const fit = Math.min(scale, maxHeight / box.height);
  const dx = (width - box.width * fit) / 2;
  const grades = gradedMarks(attempt);
  const at = (x: number, y: number) => ({ left: dx + (x - box.x) * fit, top: (y - box.y) * fit });
  let n = 0;
  return (
    <View style={[styles.diagram, { width, height }]} testID={testID}
      accessibilityLabel={accessibilityLabel ?? (focusId ? 'Preview of the diagram that matched' : 'The diagram as it was when the question was asked')}>
      {placed.map((o) => {
        const focus = o.id === focusId ? styles.focus : null;
        const p = at(o.x, o.y);
        if (o.kind === 'ring' || o.kind === 'ellipse') {
          return (
            <View key={o.id} style={[styles.ring, { ...p, width: o.width * fit, height: o.height * fit, borderRadius: (o.width * fit) / 2 }, focus]}>
              <Text style={styles.ringName}>{o.text}</Text>
            </View>
          );
        }
        if (o.kind === 'mark') {
          const grade = grades.get(o.id);
          const size = Math.max(14, o.width * fit);
          const color = grade === undefined ? '#ea580c' : grade ? '#16a34a' : '#dc2626';
          return (
            <View key={o.id} style={[styles.mark, { ...p, width: size, height: size, borderRadius: size / 2, borderColor: color }]}>
              <Text style={[styles.markName, { color }]}>
                P{++n}
                {grade === undefined ? '' : grade ? ' ✓' : ' ✗'}
              </Text>
            </View>
          );
        }
        if (o.kind === 'text') {
          return (
            <Text key={o.id} style={[styles.diagramText, { ...p, width: o.width * fit }, focus]} numberOfLines={2}>
              {o.transcription?.format === 'text' ? o.text : plain(o.text)}
            </Text>
          );
        }
        if (o.kind === 'image' && o.assetHash && imageSource) {
          return <Image key={o.id} source={imageSource(o.assetHash)} resizeMode="contain" accessibilityLabel="Saved diagram image"
            style={{ position: 'absolute', ...p, width: o.width * fit, height: o.height * fit }} />;
        }
        return <View key={o.id} style={[styles.box, { ...p, width: o.width * fit, height: o.height * fit }, focus]} />;
      })}
      {points.map(({ x, y }, index) => <Text pointerEvents="none" key={index} style={{ position: 'absolute',
        ...at(x - 7 / fit, y - 7 / fit), color: '#c2410c', fontWeight: '700' }}>✚</Text>)}
      {onMark && <Pressable accessibilityLabel="Place a mark on the assessment diagram" style={StyleSheet.absoluteFill}
        onPress={({ nativeEvent: { locationX, locationY } }) => {
          if (locationX >= dx && locationX <= width - dx) onMark({ x: box.x + (locationX - dx) / fit, y: box.y + locationY / fit });
        }} />}
    </View>
  );
}

function Detail({ data, onOpenExchange, onOpenDiagram, onPractice, practicing, error, imageSource }: {
  onOpenExchange(): void; onOpenDiagram(): void; data: CardRevisit; onPractice(): void; practicing: boolean;
  error: string | null; imageSource: HostConnection['imageSource'];
}) {
  const { card, question, firstAttempt, correction, practice } = data;
  const attempts = practice.reduce((k, p) => k + p.attempts.length, 0);
  return (
    <ScrollView contentContainerStyle={styles.detail} testID="card-detail">
      <Text style={styles.kicker}>
        {topicName(question.topic)} · {card.savedBy === 'tutor' ? 'Saved automatically by Tutor' : 'Saved by you'} · “{data.lessonTitle}”
      </Text>
      <View style={styles.detailHead}>
        <Prose style={styles.title} text={question.prompt} />
        <Pressable onPress={onPractice} disabled={practicing} accessibilityRole="button" testID="detail-practice" style={[styles.primary, practicing && styles.disabled]}>
          <Text style={styles.primaryText}>{practicing ? 'Starting…' : 'Practice'}</Text>
        </Pressable>
      </View>
      <Pressable accessibilityRole="link" onPress={onOpenExchange}>
        <Text style={styles.secondaryText}>Open original exchange in browser</Text>
      </Pressable>
      {card.reason && <Prose style={styles.muted} text={card.reason} />}
      {error && <Text style={styles.error}>{error}</Text>}

      <Text style={styles.label}>
        ORIGINAL DIAGRAM (FROZEN AS ASKED, VERSION {data.canvasSequence})
      </Text>
      {data.objects.some((o) => !o.deleted && !['ring', 'ellipse', 'mark', 'text', 'rect', 'image'].includes(o.kind)) ? (
        <Pressable accessibilityRole="link" onPress={onOpenDiagram}>
          <Text style={styles.secondaryText}>View complete frozen diagram in browser</Text>
        </Pressable>
      ) : <Diagram objects={data.objects} attempt={firstAttempt} width={560} imageSource={imageSource} />}

      <Text style={styles.label}>FIRST ANSWER (PRESERVED)</Text>
      <View style={styles.answer} testID="first-answer">
        <Text style={styles.meta}>
          You · Initial submission{firstAttempt ? ` (${firstAnswerHelp(firstAttempt)})` : ''}
        </Text>
        {firstAttempt && (question.kind === 'code' || question.kind === 'open_text')
          ? <Text selectable style={[styles.body, question.kind === 'code' && styles.code]}>{firstAttempt.answer}</Text>
          : <Text style={styles.body}>{firstAttempt ? `“${plain(firstAnswerText(firstAttempt))}”` : firstAnswerText(null)}</Text>}
        {firstAttempt && <Prose style={styles.meta} text={firstAttempt.result.feedback} />}
      </View>

      {correction && (
        <>
          <Text style={styles.label}>CORRECTION</Text>
          <View style={styles.correction} testID="correction">
            <Text style={styles.badge}>Tutor</Text>
            <Prose style={styles.body} text={correction.text} />
          </View>
        </>
      )}

      <Text style={styles.label}>
        PRACTICE HISTORY ({attempts} LINKED ATTEMPT{attempts === 1 ? '' : 'S'})
      </Text>
      {practice.length === 0 && <Text style={styles.muted}>No practice yet. Practice gives you a fresh question; this card stays as it is.</Text>}
      {practice.map((p) => (
        <View key={p.question.id} style={styles.practiceRow}>
          <View style={styles.flex}>
            <Prose style={styles.body} text={p.question.prompt} />
            <Text style={styles.meta}>{p.attempts.length ? `${p.attempts.length} attempt(s) · ${firstAnswerHelp(p.attempts[0]!)}` : 'Not answered yet'}</Text>
          </View>
          <Text style={styles.meta}>{p.status.status === 'independent' ? 'Passed independently' : SKILL_STATUS_TEXT[p.status.status]}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

export function QuestionBankView({ conn, onOpenLesson, cardId }: { conn: HostConnection; onOpenLesson(lessonId: string): void; cardId?: string }) {
  const [bank, setBank] = useState<QuestionBank | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [topic, setTopic] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(cardId ?? null);
  const [revisit, setRevisit] = useState<CardRevisit | null>(null);
  const [practicing, setPracticing] = useState<string | null>(null);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  /** One command ID per card until Practice succeeds, so a retried click starts one turn. */
  const [practiceIds] = useState(() => new Map<string, string>());

  const load = useCallback(() => {
    conn.api.bank().then((b) => (setBank(b), setError(null)), (err: Error) => setError(err.message));
  }, [conn]);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const cards = bank?.cards ?? [];
  const selected = useMemo(() => cards.find((c) => c.card.id === selectedId) ?? cards[0] ?? null, [cards, selectedId]);
  const selectedPracticeAttempts = selected?.practice.reduce((n, p) => n + p.attempts.length, 0) ?? 0;
  useEffect(() => {
    setPracticeError(null);
  }, [selected?.card.id]);
  useEffect(() => {
    if (!selected) return setRevisit(null);
    let live = true;
    conn.api.revisitCard(selected.card.lessonId, selected.card.id).then((r) => live && setRevisit(r), (err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [conn, selected?.card.id, selected?.practice.length, selectedPracticeAttempts, selected?.attempts, selected?.correction?.text, selected?.exchange.messageId]);

  const practice = (c: BankEntry) => {
    if (practicing) return;
    setPracticing(c.card.id);
    setPracticeError(null);
    const commandId = practiceIds.get(c.card.id) ?? newCommandId();
    practiceIds.set(c.card.id, commandId);
    conn.api
      .command(c.card.lessonId, { commandId, kind: 'card.practice', cardId: c.card.id })
      .then(
        () => {
          practiceIds.delete(c.card.id);
          onOpenLesson(c.card.lessonId);
        },
        (err: Error) => setPracticeError(err.message),
      )
      .finally(() => setPracticing(null));
  };

  const shown = filterBank(cards, query, topic);
  return (
    <View style={styles.root}>
      <View style={styles.list}>
        <TextInput style={styles.search} value={query} onChangeText={setQuery} placeholder="Filter by topic, lesson or goal…" testID="bank-search" />
        <View style={styles.chips}>
          {[null, ...bankTopics(cards)].map((t) => (
            <Pressable key={t ?? 'all'} onPress={() => setTopic(t)} style={[styles.chip, topic === t && styles.chipActive]} accessibilityRole="button">
              <Text style={[styles.chipText, topic === t && styles.chipTextActive]}>{t === null ? `All (${cards.length})` : topicName(t)}</Text>
            </Pressable>
          ))}
        </View>
        <ScrollView contentContainerStyle={styles.cards}>
          {shown.map((c) => {
            const badge = cardBadge(c);
            return (
              <View key={c.card.id} style={[styles.card, selected?.card.id === c.card.id && styles.cardSelected]} testID="bank-card">
                <View style={styles.cardTop}>
                  <Text style={styles.meta}>
                    {topicName(c.question.topic)} · {cardKind(c.question)}
                  </Text>
                  <Text style={[styles.chipBadge, { backgroundColor: TONE[badge.tone].bg, color: TONE[badge.tone].fg }]}>{badge.text}</Text>
                </View>
                <Prose style={styles.prompt} text={c.question.prompt} />
                <View style={styles.cardFoot}>
                  <Text style={[styles.meta, styles.flex]}>{cardFoot(c)}</Text>
                  <Pressable onPress={() => setSelectedId(c.card.id)} style={styles.secondary} accessibilityRole="button" testID="revisit">
                    <Text style={styles.secondaryText}>Revisit</Text>
                  </Pressable>
                  <Pressable onPress={() => practice(c)} disabled={practicing !== null} style={styles.secondary} accessibilityRole="button" testID="practice">
                    <Text style={styles.secondaryText}>{practicing === c.card.id ? 'Starting…' : 'Practice'}</Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
          {bank && cards.length === 0 && <Text style={styles.muted}>No saved cards yet. Save a question from its card in the classroom.</Text>}
          {cards.length > 0 && shown.length === 0 && <Text style={styles.muted}>No saved card matches “{query}”.</Text>}
          {error && <Text style={styles.error}>{error}</Text>}
        </ScrollView>
      </View>
      <View style={styles.flex}>
        {revisit && selected && revisit.card.id === selected.card.id ? (
          <Detail data={revisit} imageSource={conn.imageSource} onOpenDiagram={() => {
            Linking.openURL(`${conn.hostUrl}/#/bank/${encodeURIComponent(revisit.card.id)}`).catch((err: Error) => setError(err.message));
          }} onOpenExchange={() => {
            const message = revisit.exchange.messageId;
            const route = `#/lessons/${encodeURIComponent(revisit.card.lessonId)}${message ? `?message=${encodeURIComponent(message)}` : ''}`;
            Linking.openURL(`${conn.hostUrl}/${route}`).catch((err: Error) => setError(err.message));
          }} practicing={practicing === revisit.card.id} onPractice={() => practice(selected)} error={practiceError} />
        ) : (
          <View style={styles.center}>
            <Text style={styles.muted}>{bank ? (selected ? 'Opening the card…' : 'Choose a card to revisit it.') : 'Loading the question bank…'}</Text>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', backgroundColor: colors.canvas },
  flex: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  list: { width: 380, borderRightWidth: 1, borderRightColor: colors.hairline, backgroundColor: colors.sidebar, padding: 12, gap: 10 },
  search: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, fontSize: 13, backgroundColor: colors.canvas },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { borderWidth: 1, borderColor: colors.hairline, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, backgroundColor: colors.canvas },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 11.5, color: colors.secondary },
  chipTextActive: { color: colors.onPrimary },
  cards: { gap: 10, paddingBottom: 24 },
  card: { borderWidth: 1, borderColor: colors.hairline, borderRadius: 12, backgroundColor: colors.canvas, padding: 12, gap: 8 },
  cardSelected: { borderColor: colors.text },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  chipBadge: { fontSize: 11, paddingHorizontal: 8, paddingVertical: 1, borderRadius: 999, overflow: 'hidden' },
  prompt: { fontSize: 13.5, fontWeight: '500', color: colors.text, lineHeight: 19 },
  cardFoot: { flexDirection: 'row', alignItems: 'center', gap: 6, borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 6 },
  secondary: { borderWidth: 1, borderColor: colors.border, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 3 },
  secondaryText: { fontSize: 12.5, color: colors.text },
  primary: { backgroundColor: colors.primary, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 5 },
  primaryText: { color: colors.onPrimary, fontSize: 13 },
  disabled: { opacity: 0.5 },
  detail: { padding: 24, gap: 10, maxWidth: 720 },
  detailHead: { flexDirection: 'row', gap: 16, alignItems: 'flex-start' },
  kicker: { fontSize: 12, color: colors.tertiary },
  title: { flex: 1, fontSize: 18, fontWeight: '600', color: colors.text, lineHeight: 25 },
  label: { fontSize: 11, fontWeight: '600', color: colors.tertiary, marginTop: 12, letterSpacing: 0.4 },
  diagram: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.canvas, overflow: 'hidden' },
  ring: { position: 'absolute', borderWidth: 2, borderColor: '#0f766e', backgroundColor: 'rgba(13,148,136,0.06)', alignItems: 'center', justifyContent: 'center' },
  ringName: { fontSize: 11, fontWeight: '600', color: colors.text },
  mark: { position: 'absolute', borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginLeft: -2, marginTop: -2 },
  markName: { position: 'absolute', top: -16, width: 60, textAlign: 'center', fontSize: 11, fontWeight: '600' },
  diagramText: { position: 'absolute', fontSize: 12, color: colors.text },
  box: { position: 'absolute', borderWidth: 1, borderColor: colors.secondary, borderRadius: 4 },
  focus: { borderWidth: 3, borderColor: '#ea580c', borderStyle: 'dashed' },
  answer: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, backgroundColor: colors.sidebar, padding: 12, gap: 6 },
  correction: { borderWidth: 1, borderColor: '#9ab7e3', borderLeftWidth: 3, borderLeftColor: colors.tutorInk, borderRadius: 8, backgroundColor: colors.tutorBadgeBg, padding: 12, gap: 6 },
  badge: { alignSelf: 'flex-start', fontSize: 11, fontWeight: '600', color: colors.tutorBadgeText },
  practiceRow: { flexDirection: 'row', gap: 12, alignItems: 'center', borderWidth: 1, borderColor: colors.hairline, borderRadius: 8, padding: 12 },
  body: { fontSize: 13.5, color: colors.text, lineHeight: 20 },
  code: { fontFamily: 'Menlo' },
  meta: { fontSize: 11.5, color: colors.tertiary },
  muted: { fontSize: 12.5, color: colors.secondary, padding: 4 },
  error: { fontSize: 12.5, color: colors.errorText, padding: 4 },
});
