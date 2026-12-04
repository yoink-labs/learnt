import React, { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  Intents, NOTEBOOK_PASSAGE_LIMIT, errorText, newCommandId, notebookBlockInput, notebookEditChanges, notebookSourceLink,
  type NotebookSource, type SearchLocation, type NotebookCommand, type NotebookPage,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import { colors } from './theme';
import { EquationTools, type Selection } from './math/EquationTools';
import { MathText } from './math/MathText';

interface Draft {
  pageId: string;
  id: string;
  base: string | null;
  text: string;
}

type Intent<T = NotebookCommand> = T extends NotebookCommand ? Omit<T, 'commandId'> : never;

export function NotebookView({ conn, lessonId, pages, target }: {
  conn: HostConnection; lessonId: string; pages: NotebookPage[]; target?: Extract<SearchLocation, { kind: 'notebook' }>;
}) {
  const [selected, setSelected] = useState<string | null>(target?.pageId ?? null);
  const scroller = useRef<ScrollView>(null);
  const landed = useRef(false);
  const input = useRef<TextInput>(null);
  const selection = useRef<Selection | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const intents = useRef(new Intents());
  const pending = useRef(false);
  const page = pages.find((entry) => entry.id === selected) ?? pages[0];
  const editing = draft?.pageId === page?.id ? draft : null;
  const block = page?.blocks.find((entry) => entry.id === editing?.id);
  const currentText = block?.kind === 'passage' ? block.text : null;
  const changed = editing && currentText !== editing.base;
  const draftPageMissing = !!draft && !pages.some((entry) => entry.id === draft.pageId);

  const startDraft = (edit: Draft) => {
    selection.current = null;
    setSelected(edit.pageId);
    setDraft(edit);
  };

  const run = async (intent: Intent) => {
    if (pending.current) return false;
    pending.current = true;
    setFailure(null);
    setBusy(true);
    try {
      return await intents.current.once(JSON.stringify(intent), (commandId) =>
        conn.api.command(lessonId, { ...intent, commandId }));
    } catch (err) {
      setFailure(errorText(err));
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  const save = async () => {
    if (!page || !editing || changed || !editing.text.trim()) return;
    const passage = { id: editing.id, kind: 'passage' as const, text: editing.text };
    const blocks = page.blocks.map((entry) => entry.id === passage.id ? passage : notebookBlockInput(entry));
    if (!block) blocks.push(passage);
    if (await run({ kind: 'notebook.compose', pageId: page.id, expectedRevision: page.revision, blocks })) {
      setDraft((current) => current === editing ? null : current);
    }
  };

  const sourceLink = (source: NotebookSource) => (
    <Pressable accessibilityRole="link" onPress={() => {
      Linking.openURL(`${conn.hostUrl}/#${notebookSourceLink(lessonId, source)}`).catch((error) => setFailure(errorText(error)));
    }}>
      <Text style={styles.link}>From this exchange in the browser ↗</Text>
    </Pressable>
  );

  return (
    <View style={styles.root} accessibilityLabel="Lesson notebook">
      <ScrollView style={styles.outline} accessibilityLabel="Notebook pages">
        {pages.map((entry) => (
          <Pressable key={entry.id} style={styles.page} onPress={() => setSelected(entry.id)}
            accessibilityRole="button" accessibilityState={{ selected: entry.id === page?.id }}>
            <Text style={styles.body}>{entry.title}</Text>
            {entry.author === 'tutor' && <Text style={styles.tutor}>Tutor edit</Text>}
          </Pressable>
        ))}
      </ScrollView>
      <ScrollView ref={scroller} style={styles.content} contentContainerStyle={styles.document}>
        {failure && <Text style={styles.error} accessibilityRole="alert">{failure}</Text>}
        {page && <Text style={styles.title}>{page.title}</Text>}
        {draft && (editing || draftPageMissing) && (
          <View style={styles.passage}>
            <TextInput ref={input} autoFocus multiline accessibilityLabel="Notebook passage" style={styles.input}
              maxLength={NOTEBOOK_PASSAGE_LIMIT} value={draft.text}
              onSelectionChange={({ nativeEvent }) => { selection.current = nativeEvent.selection; }}
              onChangeText={(text) => setDraft({ ...draft, text })} />
            <EquationTools key={draft.id} text={draft.text} selection={selection} limit={NOTEBOOK_PASSAGE_LIMIT}
              previewStyle={styles.body} disabled={busy || draftPageMissing}
              onChange={(text) => setDraft({ ...draft, text })} onClose={() => input.current?.focus()} />
            {draftPageMissing && <Text style={styles.secondary}>The page is unavailable. Your draft is still here.</Text>}
            {changed && (
              <>
                <Text style={styles.secondary}>A newer revision is saved.</Text>
                <MathText style={styles.body} text={currentText ?? 'The passage was removed.'} />
                <Pressable onPress={() => setDraft({ ...draft, base: currentText })} accessibilityRole="button">
                  <Text style={styles.link}>Keep my draft</Text>
                </Pressable>
              </>
            )}
            <View style={styles.actions}>
              <Pressable disabled={draftPageMissing || !!changed || busy || !draft.text.trim()} onPress={() => void save()} accessibilityRole="button">
                <Text style={styles.link}>{busy ? 'Saving…' : 'Save passage'}</Text>
              </Pressable>
              <Pressable onPress={() => setDraft(null)} accessibilityRole="button"><Text style={styles.link}>Cancel</Text></Pressable>
            </View>
          </View>
        )}
        {page ? (
          <>
            {page.author === 'tutor' && <TutorEdit key={`${page.id}:${page.revision}`} conn={conn} lessonId={lessonId} page={page}
              busy={busy} undo={() => void run({ kind: 'notebook.undo', pageId: page.id, expectedRevision: page.revision })} />}
            {page.source && sourceLink(page.source)}
            {page.blocks.map((entry) => {
              const matched = target?.pageId === page.id && target.blockId === entry.id;
              return (
                <View key={entry.id} style={[styles.passage, matched && styles.match]}
                  onLayout={matched ? ({ nativeEvent }) => {
                    if (landed.current) return;
                    landed.current = true;
                    scroller.current?.scrollTo({ y: Math.max(0, nativeEvent.layout.y - 20), animated: false });
                  } : undefined}>
                  {entry.kind === 'passage' ? (
                    <>
                      {(entry.createdBy === 'tutor' || entry.author === 'tutor') && <Text style={styles.tutor}>{entry.author === 'learner' ? 'Tutor · Edited by you' : 'Tutor'}</Text>}
                      <MathText style={styles.body} text={entry.text} />
                      <Pressable disabled={!!draft} accessibilityRole="button" onPress={() =>
                        startDraft({ pageId: page.id, id: entry.id, base: entry.text, text: entry.text })}>
                        <Text style={styles.link}>Edit passage</Text>
                      </Pressable>
                    </>
                  ) : <Text style={styles.secondary}>Canvas diagram · {entry.objectIds.length} objects</Text>}
                  {entry.source && (entry.source.turnId !== page.source?.turnId ||
                    entry.source.canvasSequence !== page.source.canvasSequence) && sourceLink(entry.source)}
                </View>
              );
            })}
            <Pressable disabled={!!draft} accessibilityRole="button" onPress={() =>
              startDraft({ pageId: page.id, id: newCommandId(), base: null, text: '' })}>
              <Text style={styles.link}>Add a passage</Text>
            </Pressable>
          </>
        ) : <Text style={styles.secondary}>No notebook pages yet.</Text>}
      </ScrollView>
    </View>
  );
}

function TutorEdit({ conn, lessonId, page, busy, undo }: {
  conn: HostConnection; lessonId: string; page: NotebookPage; busy: boolean; undo(): void;
}) {
  const [review, setReview] = useState(false);
  const [before, setBefore] = useState<NotebookPage | null | undefined>(page.revision === 1 ? null : undefined);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    if (!review || before !== undefined) return;
    let active = true;
    setFailure(null);
    void conn.api.notebookRevision(lessonId, page.id, page.revision - 1).then(
      ({ page: previous }) => { if (active) setBefore(previous); },
      (err: unknown) => { if (active) setFailure(errorText(err)); },
    );
    return () => { active = false; };
  }, [review, before, conn, lessonId, page.id, page.revision]);
  const changes = before === undefined ? null : notebookEditChanges(page, before);
  return (
    <View style={styles.passage} accessibilityLabel="Tutor edit">
      <Text style={styles.tutor}>Tutor · {page.revision === 1 ? 'Composed this page' : 'Edited this page'}</Text>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: review }} onPress={() => setReview(!review)}>
          <Text style={styles.link}>Review edit</Text>
        </Pressable>
        <Pressable accessibilityRole="button" disabled={busy} onPress={undo}><Text style={styles.link}>Undo</Text></Pressable>
      </View>
      {review && (
        <View style={styles.passage}>
          {failure && <Text style={styles.error} accessibilityRole="alert">{failure}</Text>}
          {!changes && !failure && <Text style={styles.secondary}>Loading the previous revision…</Text>}
          {changes && <Text style={styles.secondary}>{before ? `Undo restores revision ${before.revision} as a new revision.` : 'Undo removes this page.'}</Text>}
          {before && before.title !== page.title && <Text style={styles.secondary}>Renamed from “{before.title}”.</Text>}
          {changes?.changed.map((block) => block.kind === 'passage'
            ? <MathText key={block.id} style={styles.body} text={block.text} />
            : <Text key={block.id} style={styles.body}>Canvas placement · {block.objectIds.length} objects</Text>)}
          {changes?.reordered && <Text style={styles.secondary}>Reordered the passages or placements.</Text>}
          {!!changes?.removed.length && <Text style={styles.secondary}>Removed blocks are saved in the prior revision.</Text>}
        </View>
      )}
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
  match: { borderLeftWidth: 2, borderLeftColor: colors.tutorInk, paddingLeft: 8 },
  link: { color: colors.text, fontSize: 13, textDecorationLine: 'underline' },
  actions: { flexDirection: 'row', gap: 12 },
  input: { minHeight: 70, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 8, color: colors.text },
  error: { color: colors.errorText },
});
