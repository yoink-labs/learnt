import React, { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  Intents, NOTEBOOK_PASSAGE_LIMIT, errorText, newCommandId, notebookBlockInput,
  type NotebookPage,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import { colors } from './theme';

interface Draft {
  pageId: string;
  id: string;
  base: string | null;
  text: string;
}

export function NotebookView({ conn, lessonId, pages }: { conn: HostConnection; lessonId: string; pages: NotebookPage[] }) {
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const intents = useRef(new Intents());
  const page = pages.find((entry) => entry.id === selected) ?? pages[0];
  const editing = draft?.pageId === page?.id ? draft : null;
  const block = page?.blocks.find((entry) => entry.id === editing?.id);
  const currentText = block?.kind === 'passage' ? block.text : null;
  const changed = editing && currentText !== editing.base;

  const save = async () => {
    if (!page || !editing || changed || !editing.text.trim()) return;
    const passage = { id: editing.id, kind: 'passage' as const, text: editing.text };
    const blocks = page.blocks.map((entry) => entry.id === passage.id ? passage : notebookBlockInput(entry));
    if (!block) blocks.push(passage);
    setFailure(null);
    setBusy(true);
    try {
      const intent = JSON.stringify([page.id, page.revision, blocks]);
      const saved = await intents.current.once(intent, (commandId) => conn.api.command(lessonId, {
        commandId, kind: 'notebook.compose', pageId: page.id, expectedRevision: page.revision, blocks,
      }));
      if (saved) setDraft((current) => current === editing ? null : current);
    } catch (err) {
      setFailure(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.root} accessibilityLabel="Lesson notebook">
      <ScrollView style={styles.outline} accessibilityLabel="Notebook pages">
        {pages.map((entry) => (
          <Pressable key={entry.id} style={styles.page} onPress={() => setSelected(entry.id)}
            accessibilityRole="button" accessibilityState={{ selected: entry.id === page?.id }}>
            <Text style={styles.body}>{entry.title}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <ScrollView style={styles.content} contentContainerStyle={styles.document}>
        {failure && <Text style={styles.error} accessibilityRole="alert">{failure}</Text>}
        {page ? (
          <>
            <Text style={styles.title}>{page.title}</Text>
            {page.author === 'tutor' && <Text style={styles.tutor}>Tutor · Revision {page.revision}</Text>}
            {page.blocks.map((entry) => entry.kind === 'passage' ? (
              <View key={entry.id} style={styles.passage}>
                {(entry.createdBy === 'tutor' || entry.author === 'tutor') && <Text style={styles.tutor}>Tutor</Text>}
                <Text selectable style={styles.body}>{entry.text}</Text>
                <Pressable disabled={editing !== null} accessibilityRole="button" onPress={() =>
                  setDraft({ pageId: page.id, id: entry.id, base: entry.text, text: entry.text })}>
                  <Text style={styles.link}>Edit passage</Text>
                </Pressable>
              </View>
            ) : <Text key={entry.id} style={styles.secondary}>Canvas diagram · {entry.objectIds.length} objects</Text>)}
            {editing ? (
              <View style={styles.passage}>
                <TextInput autoFocus multiline accessibilityLabel="Notebook passage" style={styles.input}
                  maxLength={NOTEBOOK_PASSAGE_LIMIT} value={editing.text}
                  onChangeText={(text) => setDraft({ ...editing, text })} />
                {changed && (
                  <>
                    <Text style={styles.secondary}>The passage changed. Review the current version above.</Text>
                    <Pressable onPress={() => setDraft({ ...editing, base: currentText })} accessibilityRole="button">
                      <Text style={styles.link}>Keep my draft</Text>
                    </Pressable>
                  </>
                )}
                <View style={styles.actions}>
                  <Pressable disabled={!!changed || busy || !editing.text.trim()} onPress={() => void save()} accessibilityRole="button">
                    <Text style={styles.link}>{busy ? 'Saving…' : 'Save passage'}</Text>
                  </Pressable>
                  <Pressable onPress={() => setDraft(null)} accessibilityRole="button"><Text style={styles.link}>Cancel</Text></Pressable>
                </View>
              </View>
            ) : (
              <Pressable disabled={!!draft} accessibilityRole="button" onPress={() =>
                setDraft({ pageId: page.id, id: newCommandId(), base: null, text: '' })}>
                <Text style={styles.link}>Add a passage</Text>
              </Pressable>
            )}
          </>
        ) : <Text style={styles.secondary}>No notebook pages yet.</Text>}
        {draft && !pages.some((entry) => entry.id === draft.pageId) && (
          <View style={styles.passage}>
            <Text style={styles.secondary}>The page is unavailable. Your draft is still here.</Text>
            <Text selectable style={styles.body}>{draft.text}</Text>
            <Pressable onPress={() => setDraft(null)} accessibilityRole="button"><Text style={styles.link}>Close draft</Text></Pressable>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', minHeight: 0 },
  outline: { width: 152, flexGrow: 0, borderRightWidth: 1, borderRightColor: colors.hairline },
  page: { padding: 10, backgroundColor: colors.sidebar },
  content: { flex: 1 },
  document: { padding: 20, gap: 13 },
  title: { fontSize: 22, fontWeight: '600', color: colors.text },
  body: { fontSize: 14, color: colors.text, lineHeight: 20 },
  secondary: { fontSize: 13, color: colors.secondary },
  tutor: { color: colors.tutorInk, fontSize: 12, fontWeight: '600' },
  passage: { gap: 6 },
  link: { color: colors.text, fontSize: 13, textDecorationLine: 'underline' },
  actions: { flexDirection: 'row', gap: 12 },
  input: { minHeight: 70, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 8, color: colors.text },
  error: { color: colors.errorText },
});
