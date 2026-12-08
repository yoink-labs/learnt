import React, { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Intents, SEARCH_QUERY_MAX, errorText, snippetParts, type ConceptSource, type SearchResult } from '@learnt/protocol';
import type { HostConnection } from './host';
import { MathText } from './math/MathText';
import { Prose } from './markdown/Prose';

export interface ConnectionPassage {
  source: Extract<ConceptSource, { kind: 'notebook' | 'message' }>;
  title: string;
  text: string;
  lessonTitle?: string;
}

function passageFromHit(hit: SearchResult): ConnectionPassage | undefined {
  const location = hit.location;
  let source: ConnectionPassage['source'];
  if (location.kind === 'message') source = location;
  else if (location.kind === 'notebook' && location.blockId && location.passageRevision !== undefined) {
    source = { kind: 'notebook', lessonId: location.lessonId, pageId: location.pageId,
      blockId: location.blockId, revision: location.passageRevision };
  } else return;
  return { source, title: hit.title, lessonTitle: hit.lessonTitle,
    text: snippetParts(hit.snippet).map((part) => part.text).join('') || hit.title };
}

export function ConnectPassages({ conn, seed, colors, scale, onClose, onSaved }: {
  conn: HostConnection;
  seed: ConnectionPassage;
  colors: typeof import('./theme').colors;
  scale: number;
  onClose(): void;
  onSaved(): void;
}) {
  const styles = makeStyles(colors, scale);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ query: string; passages: ConnectionPassage[] } | { query: string; error: string }>();
  const [target, setTarget] = useState<ConnectionPassage>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const intents = useRef(new Intents());
  const text = query.trim();
  const matches = search?.query === text ? search : undefined;

  useEffect(() => {
    if (!text) return;
    let current = true;
    const timer = setTimeout(() => {
      void conn.api.search(text, 'lessons').then(({ results }) => {
        if (!current) return;
        const passages = results.map(passageFromHit).filter((passage): passage is ConnectionPassage =>
          !!passage && passage.source.lessonId !== seed.source.lessonId);
        setSearch({ query: text, passages });
      }, (error: unknown) => {
        if (current) setSearch({ query: text, error: errorText(error) });
      });
    }, 200);
    return () => { current = false; clearTimeout(timer); };
  }, [conn, seed.source.lessonId, text]);

  async function submit() {
    if (!target || busy || feedback?.error === false) return;
    const key = JSON.stringify(target.source);
    if (intents.current.busy(key)) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      let saved = false;
      await intents.current.once(key, async (commandId) => {
        const { result } = await conn.api.connectConcepts({ commandId, source: seed.source, target: target.source });
        saved = !!result.connectionId;
      });
      if (saved) onSaved();
      else setFeedback({ error: false, text: 'The tutor found no supported connection between these passages.' });
    } catch (error) {
      setFeedback({ error: true, text: errorText(error) });
    } finally {
      setBusy(false);
    }
  }

  return <View style={styles.root} testID="connect-passages">
    <View style={styles.header}>
      <Text accessibilityRole="header" style={styles.title}>Connect two passages</Text>
      <Pressable accessibilityRole="button" style={styles.action} disabled={busy} onPress={onClose}>
        <Text style={busy ? styles.meta : styles.link}>Cancel comparison</Text>
      </Pressable>
    </View>
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.passage}>
        <Text style={styles.meta}>From this notebook · {seed.title}</Text>
        <Prose text={seed.text} style={styles.body} />
      </View>
      {target ? <>
        <View style={styles.passage}>
          <Text style={styles.meta}>{target.lessonTitle} · {target.title}</Text>
          <MathText text={target.text} style={styles.body} />
        </View>
        <View style={styles.actions}>
          <Pressable accessibilityRole="button" testID="save-concept-connection" style={styles.action}
            disabled={busy || feedback?.error === false} onPress={() => void submit()}>
            <Text style={busy || feedback?.error === false ? styles.meta : styles.link}>
              {busy ? 'Comparing passages…' : 'Find and save connection'}
            </Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.action} disabled={busy} onPress={() => {
            setTarget(undefined);
            setFeedback(undefined);
          }}><Text style={busy ? styles.meta : styles.link}>Change passage</Text></Pressable>
        </View>
        {feedback && <Text accessibilityRole={feedback.error ? 'alert' : undefined} accessibilityLiveRegion="polite"
          style={feedback.error ? styles.error : styles.meta}>{feedback.text}</Text>}
      </> : <>
        <TextInput autoFocus testID="connection-search" accessibilityLabel="Find a passage in another lesson"
          placeholder="Find a passage in another lesson" placeholderTextColor={colors.secondary}
          maxLength={SEARCH_QUERY_MAX} style={styles.input} value={query} onChangeText={setQuery} />
        {text && (matches && 'error' in matches ? <Text accessibilityRole="alert" style={styles.error}>{matches.error}</Text>
          : <Text accessibilityLiveRegion="polite" style={styles.meta}>{!matches ? 'Searching…'
            : matches.passages.length ? 'Choose a second passage.' : 'No matching passages in other lessons.'}</Text>)}
        {matches && 'passages' in matches && matches.passages.map((passage) => <Pressable
          key={JSON.stringify(passage.source)} testID="connection-passage-hit" accessibilityRole="button"
          style={styles.passage} onPress={() => setTarget(passage)}>
          <Text style={styles.link}>{passage.lessonTitle} · {passage.title}</Text>
          <MathText text={passage.text} style={styles.body} />
        </Pressable>)}
      </>}
    </ScrollView>
  </View>;
}

function makeStyles(colors: typeof import('./theme').colors, scale: number) {
  return StyleSheet.create({
    root: { flex: 1 },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12,
      paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderColor: colors.hairline },
    title: { color: colors.text, fontSize: 20 * scale, fontWeight: '600' },
    content: { padding: 20, gap: 12 },
    passage: { padding: 12, gap: 6, borderWidth: 1, borderColor: colors.hairline, borderRadius: 8 },
    body: { color: colors.text, fontSize: 14 * scale },
    meta: { color: colors.secondary, fontSize: 12 * scale },
    link: { color: colors.tutorInk, fontSize: 14 * scale, fontWeight: '600' },
    error: { color: colors.warnText, fontSize: 13 * scale },
    input: { color: colors.text, fontSize: 14 * scale, padding: 10, borderWidth: 1, borderColor: colors.hairline, borderRadius: 8 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    action: { padding: 8 },
  });
}
