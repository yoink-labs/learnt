/**
 * Search library in the native Mac window (S14): the same host search as the
 * browser. Type words, a remembered description or an equation, filter to
 * lessons, diagrams or cards, recognise a diagram from its preview and open
 * the result where it lives. When nothing matches, the query stays and can be
 * asked as a new question.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  delimit,
  HIT_LABEL,
  newCommandId,
  noMatchText,
  literalDiagramTitle,
  SEARCH_FILTERS,
  SEARCH_QUERY_MAX,
  snippetParts,
  type SearchFilter,
  type SearchResponse,
  type SearchResult,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import { Diagram } from './QuestionBankView';
import { colors } from './theme';
import { MathText } from './math/MathText';
import { startLesson } from './startLesson';

const FILTER_LABEL: Record<SearchFilter, string> = { all: 'All', lessons: 'Lessons', diagrams: 'Diagrams', cards: 'Cards' };

/** Math source shows as written in the Mac window; drop the delimiters. */
const plain = (text: string) => text.replace(/\$\$?/g, '');

function Snippet({ text }: { text: string }) {
  return (
    <Text style={styles.snippet} numberOfLines={2}>
      {snippetParts(text).map((p, i) => (
        <Text key={i} style={p.hit ? styles.hit : undefined}>{p.text}</Text>
      ))}
    </Text>
  );
}

export interface SearchReturn {
  query: string;
  response: SearchResponse;
  selectedKey: string;
  scrollTop: number;
}

export function SearchView({ conn, initialResults, onOpen, onAsked }: {
  conn: HostConnection;
  initialResults?: SearchReturn;
  /** Go to the result's stable location. */
  onOpen(result: SearchResult, search: SearchReturn): void;
  /** A lesson started from an unmatched query. */
  onAsked(lessonId: string): void;
}) {
  const [query, setQuery] = useState(initialResults?.query ?? '');
  const [filter, setFilter] = useState<SearchFilter>(initialResults?.response.filter ?? 'all');
  const [response, setResponse] = useState<SearchResponse | null>(initialResults?.response ?? null);
  const [selectedKey, setSelectedKey] = useState(initialResults?.selectedKey);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const latest = useRef(0);
  const scroller = useRef<ScrollView>(null);
  const scrollTop = useRef(initialResults?.scrollTop ?? 0);
  const pendingScroll = useRef(initialResults?.scrollTop ?? 0);
  /** Stable IDs while asking one query, so a retried Ask starts one lesson. */
  const askIds = useRef<{ text: string; lesson: string; message: string } | null>(null);

  useEffect(() => {
    // Keep the returned list in the same order until the learner edits the search.
    if (selectedKey !== undefined) return;
    const text = query.trim();
    const ticket = ++latest.current;
    setError(null);
    if (!text) {
      setResponse(null);
      return;
    }
    const timer = setTimeout(() => {
      conn.api.search(text, filter).then(
        (r) => ticket === latest.current && setResponse(r),
        (err: Error) => ticket === latest.current && setError(err.message),
      );
    }, 200);
    return () => {
      clearTimeout(timer);
      latest.current++;
    };
  }, [conn, query, filter, selectedKey]);

  const ask = async (text: string) => {
    if (asking) return;
    if (askIds.current?.text !== text) askIds.current = { text, lesson: newCommandId(), message: newCommandId() };
    const ids = askIds.current;
    setAsking(true);
    setError(null);
    try {
      const lessonId = await startLesson(conn.api, text, ids);
      askIds.current = null;
      onAsked(lessonId);
    } catch (err) {
      setError(`${(err as Error).message} Your search is still here — try again.`);
    } finally {
      setAsking(false);
    }
  };

  const current = response?.query === query.trim() && response.filter === filter ? response : null;
  return (
    <View style={styles.root}>
      <View style={styles.head}>
        <Text style={styles.heading}>Search library</Text>
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={(text) => {
            if (text !== query) setSelectedKey(undefined);
            setQuery(text);
          }}
          maxLength={SEARCH_QUERY_MAX}
          autoFocus={!initialResults}
          placeholder="Search lessons, diagrams, or “two overlapping circles”…"
          accessibilityLabel="Search library"
          testID="search-input"
        />
        <View style={styles.chips} accessibilityRole="radiogroup">
          {SEARCH_FILTERS.map((f) => (
            <Pressable key={f} onPress={() => {
              if (f !== filter) setSelectedKey(undefined);
              setFilter(f);
            }} style={[styles.chip, filter === f && styles.chipActive]} accessibilityRole="button" accessibilityState={{ selected: filter === f }} testID={`search-filter-${f}`}>
              <Text style={[styles.chipText, filter === f && styles.chipTextActive]}>{FILTER_LABEL[f]}</Text>
            </Pressable>
          ))}
        </View>
      </View>
      <ScrollView ref={scroller} contentContainerStyle={styles.results} testID="search-results"
        scrollEventThrottle={16}
        onScroll={(event) => {
          if (!pendingScroll.current) scrollTop.current = Math.max(0, event.nativeEvent.contentOffset.y);
        }}
        onContentSizeChange={(_width, height) => {
          if (!pendingScroll.current || height <= 0 || !scroller.current) return;
          scroller.current.scrollTo({ y: pendingScroll.current, animated: false });
          pendingScroll.current = 0;
        }}>
        {error && <Text style={styles.error}>{error}</Text>}
        {!query.trim() && <Text style={styles.muted}>Search lesson titles, chat, captions on diagrams, question cards and equations such as $x^2$.</Text>}
        {current && current.results.length === 0 && (
          <View style={styles.empty} testID="search-no-match">
            <Text style={styles.body}>{noMatchText(current.query)}</Text>
            <Pressable style={styles.primary} disabled={asking} onPress={() => void ask(current.query)} accessibilityRole="button" testID="search-ask">
              <Text style={styles.primaryText}>{asking ? 'Starting…' : `Ask “${current.query}” as a new question`}</Text>
            </Pressable>
          </View>
        )}
        {current?.results.map((r) => (
          <Pressable key={r.key}
            onPress={() => onOpen(r, { query, response: current, selectedKey: r.key, scrollTop: scrollTop.current })}
            style={[styles.hitRow, selectedKey === r.key && styles.hitRowSelected]}
            accessibilityRole="button" accessibilityState={{ selected: selectedKey === r.key }}
            accessibilityLabel={`${HIT_LABEL[r.kind]}: ${r.title}, in ${r.lessonTitle}`} testID="search-hit">
            <View style={styles.hitTop}>
              <Text style={styles.title} numberOfLines={1}>{literalDiagramTitle(r) ? r.title : plain(r.title)}</Text>
              <Text style={styles.badge}>{HIT_LABEL[r.kind]}</Text>
            </View>
            {r.equation
              ? <MathText text={delimit(r.equation.latex, r.equation.display)} style={styles.snippet} />
              : r.kind !== 'lesson' && !!r.snippet && <Snippet text={r.snippet} />}
            <Text style={styles.meta}>{r.kind === 'lesson' ? 'Lesson' : `in ${r.lessonTitle}`}</Text>
            {r.preview && <Diagram objects={r.preview.objects} attempt={null} width={420} maxHeight={150} focusId={r.preview.focusId} testID="search-thumb" />}
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  head: { padding: 16, gap: 10, borderBottomWidth: 1, borderBottomColor: colors.hairline },
  heading: { fontSize: 15, fontWeight: '600', color: colors.text },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, fontSize: 13, backgroundColor: colors.sidebar },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { borderWidth: 1, borderColor: colors.hairline, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, backgroundColor: colors.canvas },
  chipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 11.5, color: colors.secondary },
  chipTextActive: { color: colors.onPrimary },
  results: { padding: 16, gap: 8 },
  hitRow: { borderWidth: 1, borderColor: colors.hairline, borderRadius: 10, padding: 10, gap: 4, backgroundColor: colors.canvas },
  hitRowSelected: { borderColor: colors.primary, backgroundColor: colors.active },
  hitTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flex: 1, fontSize: 13, fontWeight: '500', color: colors.text },
  badge: { fontSize: 11, color: colors.secondary, borderWidth: 1, borderColor: colors.hairline, borderRadius: 4, paddingHorizontal: 6 },
  snippet: { fontSize: 12, color: colors.secondary },
  hit: { backgroundColor: 'rgba(250,204,21,0.35)', color: colors.text },
  meta: { fontSize: 11, color: colors.tertiary },
  muted: { fontSize: 12, color: colors.tertiary },
  body: { fontSize: 13, color: colors.text },
  error: { fontSize: 12, color: colors.errorText },
  empty: { gap: 8, alignItems: 'flex-start' },
  primary: { backgroundColor: colors.primary, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 7 },
  primaryText: { color: colors.onPrimary, fontSize: 12.5, fontWeight: '600' },
});
