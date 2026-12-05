import React, { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { KeyEvent } from 'react-native-macos';
import {
  Intents, NOTEBOOK_BLOCK_LIMIT, NOTEBOOK_DIAGRAM_OBJECT_LIMIT, NOTEBOOK_PAGE_LIMIT, NOTEBOOK_PASSAGE_LIMIT,
  NOTEBOOK_TITLE_LIMIT, errorText, groupNotebookBlocks, newCommandId, notebookBlockInput, notebookEditChanges, notebookSourceLink,
  type CanvasObject, type LabelObjectCommand, type NotebookBlock, type NotebookCommand, type NotebookPage, type NotebookPosition,
  type NotebookSource, type SearchLocation,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import { Prose } from './markdown/Prose';
import { EquationTools, type Selection } from './math/EquationTools';
import { NotebookDiagram } from './NotebookDiagram';
import { colors } from './theme';
import { useNotebookPosition } from './useNotebookPosition';

type Draft =
  | { kind: 'title'; pageId: string; base: string; text: string }
  | { kind: 'passage'; pageId: string; id: string; base: string | null; text: string };
type Placement = { pageId: string; id: string; after?: string; ids: string[] };
type Intent<T = NotebookCommand | LabelObjectCommand> = T extends NotebookCommand | LabelObjectCommand ? Omit<T, 'commandId'> : never;
type Target = Extract<SearchLocation, { kind: 'notebook' }>;

const outlineKeys = [
  { key: 'Enter' }, { key: ' ' }, { key: 'ArrowUp' }, { key: 'ArrowDown' }, { key: 'Home' }, { key: 'End' },
  { key: 'ArrowUp', altKey: true }, { key: 'ArrowDown', altKey: true },
];
const EMPTY_PAGES: NotebookPage[] = [];

export function NotebookView({ conn, lessonId, pages: loadedPages, objects, target, active, openCanvas }: {
  conn: HostConnection;
  lessonId: string;
  pages?: NotebookPage[];
  objects: CanvasObject[];
  target?: Target;
  active: boolean;
  openCanvas: (id: string) => void;
}) {
  const { initial, save: savePosition } = useNotebookPosition(conn, lessonId, active);
  const pages = loadedPages ?? EMPTY_PAGES;
  const [selected, setSelected] = useState<string>();
  const scroller = useRef<ScrollView>(null);
  const pageButtons = useRef(new Map<string, View>());
  const positioned = useRef(false);
  const lastPosition = useRef<NotebookPosition>(null);
  const handledTarget = useRef<Target>(undefined);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [bodySize, setBodySize] = useState<{ pageId: string; height: number }>();
  const [landing, setLanding] = useState<{ target: Target; y: number }>();
  const input = useRef<TextInput>(null);
  const selection = useRef<Selection | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const intents = useRef(new Intents());
  const pending = useRef(false);
  const newPage = useRef<string>(undefined);
  const awaitingPage = useRef<string>(undefined);
  const wanted = selected ?? target?.pageId ?? initial?.pageId;
  const preferredPage = pages.find((entry) => entry.id === wanted);
  const waitingForPage = !!wanted && wanted === awaitingPage.current && !preferredPage;
  const page = preferredPage ?? ((wanted || initial !== undefined) && !waitingForPage ? pages[0] : undefined);
  const order = pages.map((entry) => entry.id);
  const objectMap = new Map(objects.map((object) => [object.id, object]));
  const editing = draft?.pageId === page?.id ? draft : null;
  const block = editing?.kind === 'passage' && page?.blocks.find((entry) => entry.id === editing.id);
  const currentText = editing?.kind === 'title' ? page?.title ?? null : block && block.kind === 'passage' ? block.text : null;
  const changed = editing && currentText !== editing.base;
  const draftPageMissing = !!loadedPages && !!draft && !waitingForPage && !order.includes(draft.pageId);
  const picking = placement?.pageId === page?.id ? placement : null;
  const atBlockLimit = !!page && page.blocks.length >= NOTEBOOK_BLOCK_LIMIT;

  useLayoutEffect(() => {
    if (preferredPage && preferredPage.id === awaitingPage.current) awaitingPage.current = undefined;
    if (!active || !page || !viewportHeight || bodySize?.pageId !== page.id) {
      positioned.current = false;
      return;
    }
    const match = target && handledTarget.current !== target && target.pageId === page.id;
    const hasBlock = match && target.blockId && page.blocks.some((entry) => entry.id === target.blockId);
    if (hasBlock && landing?.target !== target) return;
    if (positioned.current && lastPosition.current?.pageId === page.id && !match) return;
    const initialOffset = initial?.pageId === page.id && !selected && !target ? initial.scrollTop : 0;
    const offset = match ? (hasBlock ? (landing?.y ?? 0) - 12 : 0)
      : lastPosition.current?.pageId === page.id ? lastPosition.current.scrollTop : initialOffset;
    const scrollTop = Math.max(0, Math.min(Math.round(offset), Math.floor(bodySize.height - viewportHeight)));
    scroller.current?.scrollTo({ y: scrollTop, animated: false });
    positioned.current = true;
    lastPosition.current = { pageId: page.id, scrollTop };
    if (match) handledTarget.current = target;
    savePosition(lastPosition.current);
  }, [active, page, preferredPage, initial, selected, target, landing, bodySize, viewportHeight, savePosition]);

  const choose = (pageId: string) => {
    if (wanted === pageId) return;
    handledTarget.current = target;
    setSelected(pageId);
  };

  const startDraft = (edit: Draft) => {
    selection.current = null;
    choose(edit.pageId);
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

  const create = async () => {
    if (busy || draft || pages.length >= NOTEBOOK_PAGE_LIMIT) return;
    const id = newPage.current ??= newCommandId();
    const title = 'Untitled page';
    if (await run({ kind: 'notebook.compose', pageId: id, title })) {
      newPage.current = undefined;
      awaitingPage.current = id;
      startDraft({ kind: 'title', pageId: id, base: title, text: title });
    }
  };

  const move = (id: string, direction: -1 | 1) => {
    const index = order.indexOf(id);
    if (busy || index < 0 || !order[index + direction]) return;
    void run({ kind: 'notebook.reorder', pageId: id, direction, expectedOrder: order });
  };

  const outlineKey = ({ nativeEvent: key }: KeyEvent, id: string) => {
    if (key.metaKey || key.ctrlKey || key.shiftKey) return;
    if (key.key === 'ArrowUp' || key.key === 'ArrowDown') {
      const direction = key.key === 'ArrowUp' ? -1 : 1;
      if (key.altKey) {
        move(id, direction);
        return;
      }
      const next = order[order.indexOf(id) + direction];
      if (next) {
        choose(next);
        pageButtons.current.get(next)?.focus();
      }
    } else if (!key.altKey && (key.key === 'Home' || key.key === 'End')) {
      const next = key.key === 'Home' ? order[0] : order.at(-1);
      if (next) {
        choose(next);
        pageButtons.current.get(next)?.focus();
      }
    }
  };

  const save = async () => {
    if (!page || !editing || changed || !editing.text.trim()) return;
    const patch = editing.kind === 'title' ? { title: editing.text.trim() } : {
      blocks: page.blocks.map((entry) => entry.id === editing.id
        ? { id: editing.id, kind: 'passage' as const, text: editing.text }
        : notebookBlockInput(entry)),
    };
    if ('blocks' in patch && patch.blocks && editing.kind === 'passage' && !block) {
      if (atBlockLimit) return;
      patch.blocks.push({ id: editing.id, kind: 'passage', text: editing.text });
    }
    if (await run({ kind: 'notebook.compose', pageId: page.id, expectedRevision: page.revision, ...patch })) {
      setDraft((current) => current === editing ? null : current);
    }
  };

  const placeDiagram = async () => {
    if (!page || !picking || atBlockLimit) return;
    const ids = picking.ids.filter((id) => objectMap.has(id));
    if (!ids.length) return;
    const blocks = page.blocks.map(notebookBlockInput);
    if (blocks.some((entry) => entry.id === picking.id)) {
      setPlacement(null);
      return;
    }
    const after = picking.after ? blocks.findIndex((entry) => entry.id === picking.after) : blocks.length - 1;
    if (picking.after && after < 0) return;
    blocks.splice(after + 1, 0, { kind: 'diagram', id: picking.id, objectIds: ids });
    if (await run({ kind: 'notebook.compose', pageId: page.id, expectedRevision: page.revision, blocks })) {
      setPlacement(null);
    }
  };

  const sourceLink = (source: NotebookSource) => (
    <Pressable accessibilityRole="link" onPress={() => {
      Linking.openURL(`${conn.hostUrl}/#${notebookSourceLink(lessonId, source)}`).catch((error) => setFailure(errorText(error)));
    }}>
      <Text style={styles.link}>From this exchange in the browser ↗</Text>
    </Pressable>
  );

  const startPlacement = (after?: string) => {
    if (page) setPlacement({ pageId: page.id, id: newCommandId(), after, ids: [] });
  };

  const renderPicker = () => {
    if (!picking || !page) return null;
    const passageMissing = !!picking.after && !page.blocks.some((entry) => entry.id === picking.after);
    return (
      <View style={styles.picker}>
        <Text style={styles.body} accessibilityRole="header">Choose canvas objects</Text>
        {!objects.length && <Text style={styles.secondary}>Add an object on the canvas first.</Text>}
        {objects.map((object) => {
          const checked = picking.ids.includes(object.id);
          return (
            <Pressable key={object.id} accessibilityRole="checkbox" accessibilityState={{ checked }}
              disabled={busy || (!checked && picking.ids.length >= NOTEBOOK_DIAGRAM_OBJECT_LIMIT)}
              onPress={() => setPlacement({ ...picking, ids: checked ? picking.ids.filter((id) => id !== object.id) : [...picking.ids, object.id] })}>
              <Text style={styles.body}>{checked ? '☑' : '☐'} {object.text || object.kind}</Text>
            </Pressable>
          );
        })}
        {passageMissing && <Text style={styles.secondary}>The original passage was removed.</Text>}
        <View style={styles.actions}>
          <Button disabled={busy || atBlockLimit || passageMissing || !picking.ids.some((id) => objectMap.has(id))}
            onPress={() => void placeDiagram()}>Place diagram</Button>
          <Button onPress={() => setPlacement(null)}>Cancel</Button>
        </View>
      </View>
    );
  };

  const renderBlock = (entry: NotebookBlock) => {
    if (!page) return null;
    const matched = target?.pageId === page.id && target.blockId === entry.id;
    const source = entry.source && (entry.source.turnId !== page.source?.turnId ||
      entry.source.canvasSequence !== page.source.canvasSequence) ? entry.source : null;
    if (entry.kind === 'passage') {
      return (
        <View key={entry.id} style={[styles.passage, matched && styles.match]}>
          {(entry.createdBy === 'tutor' || entry.author === 'tutor') &&
            <Text style={styles.tutor}>{entry.author === 'learner' ? 'Tutor · Edited by you' : 'Tutor'}</Text>}
          <Prose style={styles.body} text={entry.text} />
          <View style={styles.actions}>
            <Button disabled={busy || !!draft} onPress={() =>
              startDraft({ kind: 'passage', pageId: page.id, id: entry.id, base: entry.text, text: entry.text })}>Edit passage</Button>
            <Button disabled={busy || !!placement || atBlockLimit} onPress={() => startPlacement(entry.id)}>Place diagram beside passage</Button>
          </View>
          {source && sourceLink(source)}
          {picking?.after === entry.id && renderPicker()}
        </View>
      );
    }
    const live = entry.objectIds.flatMap((id) => {
      const object = objectMap.get(id);
      return object ? [object] : [];
    });
    return (
      <View key={entry.id} style={[styles.passage, matched && styles.match]}>
        <NotebookDiagram conn={conn} objects={live} missing={live.length !== entry.objectIds.length}
          busy={busy} save={(objectId, expectedRevision, text) => run({ kind: 'object.label', objectId, expectedRevision, text })}
          open={openCanvas} />
        {source && sourceLink(source)}
        <Button disabled={busy} onPress={() => void run({ kind: 'notebook.compose', pageId: page.id,
          expectedRevision: page.revision, blocks: page.blocks.filter((item) => item.id !== entry.id).map(notebookBlockInput) })}>Remove placement</Button>
      </View>
    );
  };

  return (
    <View style={styles.root} accessibilityLabel="Lesson notebook">
      <View style={styles.outline}>
        <View style={styles.outlineHeader}>
          <Text style={styles.body} accessibilityRole="header">Pages</Text>
          <Button disabled={busy || !!draft || !loadedPages || pages.length >= NOTEBOOK_PAGE_LIMIT} onPress={() => void create()}>Add page</Button>
        </View>
        <ScrollView accessibilityLabel="Notebook pages">
          {pages.map((entry) => (
            <Pressable key={entry.id} ref={(view) => {
              if (view) pageButtons.current.set(entry.id, view);
              else pageButtons.current.delete(entry.id);
            }} style={[styles.page, entry.id === page?.id && styles.activePage]} onPress={() => choose(entry.id)}
              accessibilityRole="button" accessibilityState={{ selected: entry.id === page?.id }}
              accessibilityHint="Use arrow keys to navigate or Option and an arrow key to move this page"
              {...{ keyDownEvents: outlineKeys, onKeyDown: (event: KeyEvent) => outlineKey(event, entry.id) }}>
              <Text style={styles.body}>{entry.title}</Text>
              {entry.author === 'tutor' && <Text style={styles.tutor}>Tutor edit</Text>}
            </Pressable>
          ))}
        </ScrollView>
        {page && <View style={styles.outlineActions}>
          <Button disabled={busy || order[0] === page.id} onPress={() => move(page.id, -1)}>Move page up</Button>
          <Button disabled={busy || order.at(-1) === page.id} onPress={() => move(page.id, 1)}>Move page down</Button>
        </View>}
      </View>
      <ScrollView key={page?.id} ref={scroller} style={styles.content} scrollEventThrottle={50}
        onLayout={({ nativeEvent }) => setViewportHeight(nativeEvent.layout.height)}
        onScroll={({ nativeEvent }) => {
          if (!active || !page || !positioned.current || lastPosition.current?.pageId !== page.id) return;
          lastPosition.current = { pageId: page.id, scrollTop: Math.max(0, Math.round(nativeEvent.contentOffset.y)) };
          savePosition(lastPosition.current);
        }}>
        <View style={styles.document} onLayout={page ? ({ nativeEvent }) =>
          setBodySize({ pageId: page.id, height: nativeEvent.layout.height }) : undefined}>
          {failure && <Text style={styles.error} accessibilityRole="alert">{failure}</Text>}
          {page && <View style={styles.heading}>
            <Text style={styles.title} accessibilityRole="header">{page.title}</Text>
            <Button disabled={busy || !!draft} onPress={() =>
              startDraft({ kind: 'title', pageId: page.id, base: page.title, text: page.title })}>Rename</Button>
          </View>}
          {draft && (editing || draftPageMissing) && (
            <View style={styles.editor}>
              {draft.kind === 'title' ? (
                <TextInput autoFocus={!!editing} selectTextOnFocus accessibilityLabel="Page title" style={styles.input}
                  maxLength={NOTEBOOK_TITLE_LIMIT} value={draft.text}
                  onChangeText={(text) => setDraft({ ...draft, text })} onSubmitEditing={() => void save()} />
              ) : (
                <>
                  <TextInput ref={input} autoFocus multiline accessibilityLabel="Notebook passage" style={[styles.input, styles.multiline]}
                    maxLength={NOTEBOOK_PASSAGE_LIMIT} value={draft.text}
                    onSelectionChange={({ nativeEvent }) => { selection.current = nativeEvent.selection; }}
                    onChangeText={(text) => setDraft({ ...draft, text })} />
                  <EquationTools key={draft.id} text={draft.text} selection={selection} limit={NOTEBOOK_PASSAGE_LIMIT}
                    previewStyle={styles.body} disabled={busy || draftPageMissing}
                    onChange={(text) => setDraft({ ...draft, text })} onClose={() => input.current?.focus()} />
                </>
              )}
              {draftPageMissing && <Text style={styles.secondary}>The page is unavailable. Your draft is still here.</Text>}
              {changed && (
                <>
                  <Text style={styles.secondary}>A newer revision is saved.</Text>
                  <Prose style={styles.body} text={currentText ?? 'The passage was removed.'} />
                  <Button onPress={() => setDraft(draft.kind === 'title'
                    ? { ...draft, base: currentText ?? '' } : { ...draft, base: currentText })}>Keep my draft</Button>
                </>
              )}
              <View style={styles.actions}>
                <Button disabled={!editing || !!changed || busy || !draft.text.trim() || (draft.kind === 'passage' && !block && atBlockLimit)}
                  onPress={() => void save()}>{draft.kind === 'title' ? 'Save title' : 'Save passage'}</Button>
                <Button onPress={() => setDraft(null)}>Cancel</Button>
              </View>
            </View>
          )}
          {page ? (
            <>
              {page.author === 'tutor' && <TutorEdit key={`${page.id}:${page.revision}`} conn={conn} lessonId={lessonId} page={page}
                busy={busy} undo={() => void run({ kind: 'notebook.undo', pageId: page.id, expectedRevision: page.revision })} />}
              {page.source && sourceLink(page.source)}
              {groupNotebookBlocks(page.blocks).map((group) => (
                <View key={group[0]?.id} style={group.length > 1 && styles.split}
                  onLayout={target?.pageId === page.id && group.some((entry) => entry.id === target.blockId)
                    ? ({ nativeEvent }) => setLanding({ target, y: nativeEvent.layout.y }) : undefined}>
                  {group.map(renderBlock)}
                </View>
              ))}
              {picking && (!picking.after || !page.blocks.some((entry) => entry.id === picking.after)) && renderPicker()}
              <View style={styles.actions}>
                <Button disabled={busy || !!draft || atBlockLimit} onPress={() =>
                  startDraft({ kind: 'passage', pageId: page.id, id: newCommandId(), base: null, text: '' })}>Add a passage</Button>
                <Button disabled={busy || !!placement || atBlockLimit} onPress={() => startPlacement()}>Add a diagram</Button>
              </View>
            </>
          ) : <Text style={styles.secondary}>{loadedPages && initial !== undefined && !waitingForPage ? 'Add a page to start your notebook.' : 'Loading notebook…'}</Text>}
        </View>
      </ScrollView>
    </View>
  );
}

function Button({ children, disabled, onPress }: { children: string; disabled?: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}>
    <Text style={[styles.link, disabled && styles.secondary]}>{children}</Text>
  </Pressable>;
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
            ? <Prose key={block.id} style={styles.body} text={block.text} />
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
  outline: { width: 164, flexShrink: 0, backgroundColor: colors.sidebar, borderRightWidth: 1, borderRightColor: colors.hairline },
  outlineHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 10 },
  outlineActions: { padding: 10, gap: 8 },
  page: { padding: 10 },
  activePage: { backgroundColor: colors.active },
  content: { flex: 1 },
  document: { padding: 20, gap: 16 },
  heading: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 12 },
  editor: { gap: 6 },
  split: { flexDirection: 'row', gap: 16 },
  picker: { gap: 8, padding: 10, borderRadius: 8, backgroundColor: colors.subtle },
  title: { flexShrink: 1, fontSize: 22, fontWeight: '600', color: colors.text },
  body: { fontSize: 14, color: colors.text, lineHeight: 20 },
  secondary: { fontSize: 13, color: colors.secondary },
  tutor: { color: colors.tutorInk, fontSize: 12, fontWeight: '600' },
  passage: { flex: 1, minWidth: 0, gap: 6 },
  match: { borderLeftWidth: 2, borderLeftColor: colors.tutorInk, paddingLeft: 8 },
  link: { color: colors.text, fontSize: 13, textDecorationLine: 'underline' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 8, color: colors.text },
  multiline: { minHeight: 70 },
  error: { color: colors.errorText },
});
