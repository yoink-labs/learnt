import React, { useLayoutEffect, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { KeyEvent } from 'react-native-macos';
import {
  Intents, NOTEBOOK_BLOCK_LIMIT, NOTEBOOK_DIAGRAM_OBJECT_LIMIT, NOTEBOOK_PAGE_LIMIT, NOTEBOOK_PASSAGE_LIMIT,
  NOTEBOOK_TITLE_LIMIT, delimit, errorText, groupNotebookBlocks, insertAt, newCommandId, notebookBlockInput, notebookEditChanges,
  type CanvasObject, type LabelObjectCommand, type NotebookBlock, type NotebookCommand, type NotebookPage, type NotebookPosition,
  type NotebookPassageHistory, type NotebookSource, type SearchLocation,
} from '@learnt/protocol';
import type { HostConnection } from './host';
import type { ConnectionPassage } from './ConnectPassages';
import { Prose, type ProseEquation } from './markdown/Prose';
import { EquationEditor, EquationTools, type EquationEditorHandle, type Selection } from './math/EquationTools';
import { NotebookDiagram } from './NotebookDiagram';
import { NotebookPackExport } from './NotebookPackExport';
import { NotebookScroll } from './NotebookScroll';
import { colors } from './theme';
import { useNotebookPosition } from './useNotebookPosition';

type Draft =
  | { kind: 'title'; pageId: string; base: string; text: string }
  | { kind: 'passage'; pageId: string; id: string; base: string | null; text: string };
type Placement = { pageId: string; id: string; after?: string; ids: string[] };
type EquationEdit = {
  pageId: string;
  blockId: string;
  text: string;
  node: ProseEquation;
  start: number;
  end: number;
  restoreFocus: () => void;
};
type Intent<T = NotebookCommand | LabelObjectCommand> = T extends NotebookCommand | LabelObjectCommand ? Omit<T, 'commandId'> : never;
type Target = Extract<SearchLocation, { kind: 'notebook' }>;

const outlineKeys = [
  { key: 'Enter' }, { key: ' ' }, { key: 'ArrowUp' }, { key: 'ArrowDown' }, { key: 'Home' }, { key: 'End' },
  { key: 'ArrowUp', altKey: true }, { key: 'ArrowDown', altKey: true },
];
const EMPTY_PAGES: NotebookPage[] = [];

export function NotebookView({ conn, lessonId, lessonTitle, windowId, pages: loadedPages, objects, target, active,
  openCanvas, openSource, onConnect, mathKeyboard, equationEditor, palette = colors, scale = 1 }: {
  conn: HostConnection;
  lessonId: string;
  lessonTitle: string;
  windowId: string;
  pages?: NotebookPage[];
  objects: CanvasObject[];
  target?: Target;
  active: boolean;
  openCanvas: (id: string) => void;
  openSource: (source: NotebookSource) => void;
  onConnect?: (passage: ConnectionPassage) => void;
  mathKeyboard?: boolean;
  equationEditor?: React.Ref<EquationEditorHandle>;
  palette?: typeof colors;
  scale?: number;
}) {
  const { initial, save: savePosition } = useNotebookPosition(conn, lessonId, active);
  const pages = loadedPages ?? EMPTY_PAGES;
  const [exportOpen, setExportOpen] = useState(false);
  const exporting = active && exportOpen;
  const shareable = pages.filter((entry) => entry.blocks.some((block) => block.kind === 'passage' && block.text.trim()));
  useEffect(() => {
    if (!active) setExportOpen(false);
  }, [active]);
  const [selected, setSelected] = useState<string>();
  const pageButtons = useRef(new Map<string, View>());
  const sourceButtons = useRef(new Map<string | undefined, View>());
  const sourceReturn = useRef<{ pageId: string; blockId?: string }>(undefined);
  const refocus = useRef<{ pageId: string; previous: string[]; nextIndex: number }>(undefined);
  const lastPosition = useRef<NotebookPosition>(null);
  const handledTarget = useRef<Target>(undefined);
  const [landing, setLanding] = useState<{ target: Target; y: number }>();
  const input = useRef<TextInput>(null);
  const selection = useRef<Selection | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [equation, setEquation] = useState<EquationEdit | null>(null);
  const equationFocus = useRef<EquationEdit>(undefined);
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
  const equationPageMissing = !!loadedPages && !!equation && !order.includes(equation.pageId);
  const editingEquation = equation && (equation.pageId === page?.id || equationPageMissing) ? equation : null;
  const equationPassage = page?.blocks.find((entry) => entry.id === editingEquation?.blockId);
  const equationChanged = editingEquation && (equationPageMissing || equationPassage?.kind !== 'passage' ||
    equationPassage.text !== editingEquation.text);
  const editingText = !!draft || !!equation;
  const picking = placement?.pageId === page?.id ? placement : null;
  const atBlockLimit = !!page && page.blocks.length >= NOTEBOOK_BLOCK_LIMIT;

  const pageId = page?.id;
  const jump = target && handledTarget.current !== target && target.pageId === pageId;
  const jumpToBlock = jump && target.blockId && page?.blocks.some((entry) => entry.id === target.blockId);
  const storedOffset = lastPosition.current?.pageId === pageId ? lastPosition.current?.scrollTop
    : initial?.pageId === pageId && !selected ? initial?.scrollTop : undefined;
  const offset = jumpToBlock ? (landing?.target === target ? landing.y - 12 : undefined)
    : jump ? 0 : storedOffset ?? 0;

  useLayoutEffect(() => {
    // Keep the fallback page mounted when a different client reorders the outline.
    if (pageId && !preferredPage) setSelected(pageId);
    if (preferredPage && preferredPage.id === awaitingPage.current) awaitingPage.current = undefined;
    if (!equation && equationFocus.current) {
      const edit = equationFocus.current;
      equationFocus.current = undefined;
      if (active && pageId === edit.pageId) edit.restoreFocus();
    }
    const focus = refocus.current;
    if (!focus) return;
    if (!active || focus.previous.length !== order.length || order.some((id, index) => id !== focus.previous[index])) {
      refocus.current = undefined;
      if (active && order[focus.nextIndex] === focus.pageId) pageButtons.current.get(focus.pageId)?.focus();
    }
  });

  useLayoutEffect(() => {
    const origin = sourceReturn.current;
    if (!active || !origin) return;
    sourceReturn.current = undefined;
    const source = pageId === origin.pageId ? sourceButtons.current.get(origin.blockId) : undefined;
    (source ?? (pageId ? pageButtons.current.get(pageId) : undefined))?.focus();
  }, [active, pageId]);

  const choose = (pageId: string) => {
    if (wanted === pageId) return;
    handledTarget.current = target;
    refocus.current = undefined;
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
    if (busy || editingText || pages.length >= NOTEBOOK_PAGE_LIMIT) return;
    const id = newPage.current ??= newCommandId();
    const title = 'Untitled page';
    if (await run({ kind: 'notebook.compose', pageId: id, title })) {
      newPage.current = undefined;
      awaitingPage.current = id;
      startDraft({ kind: 'title', pageId: id, base: title, text: title });
    }
  };

  const move = (id: string, direction: -1 | 1, keepFocus = false) => {
    const index = order.indexOf(id);
    const nextIndex = index + direction;
    if (pending.current || refocus.current || index < 0 || !order[nextIndex]) return;
    if (pageId) choose(pageId);
    const focus = keepFocus ? { pageId: id, previous: order, nextIndex } : undefined;
    refocus.current = focus;
    void run({ kind: 'notebook.reorder', pageId: id, direction, expectedOrder: order }).then((saved) => {
      if (!saved && refocus.current === focus) refocus.current = undefined;
    });
  };

  const outlineKey = ({ nativeEvent: key }: KeyEvent, id: string) => {
    if (key.key === 'Tab') refocus.current = undefined;
    if (equation || key.metaKey || key.ctrlKey || key.shiftKey) return;
    if (key.key === 'ArrowUp' || key.key === 'ArrowDown') {
      const direction = key.key === 'ArrowUp' ? -1 : 1;
      if (key.altKey) {
        move(id, direction, true);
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

  const closeEquation = () => {
    if (!editingEquation) return;
    equationFocus.current = editingEquation;
    setEquation(null);
  };

  const saveEquation = async (replacement: string) => {
    if (!page || !editingEquation || equationChanged || pending.current) return;
    const { text, start, end, blockId } = editingEquation;
    const updated = insertAt(text, start, end, replacement).text;
    if (updated === text || await run({
      kind: 'notebook.compose', pageId: page.id, expectedRevision: page.revision,
      blocks: page.blocks.map((entry) => entry.id === blockId
        ? { id: blockId, kind: 'passage', text: updated } : notebookBlockInput(entry)),
    })) closeEquation();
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

  const sourceLink = (pageId: string, source: NotebookSource, blockId?: string) => (
    <Pressable accessibilityRole="link" testID={blockId ? `notebook-block-source-${blockId}` : 'notebook-page-source'} ref={(view) => {
      if (view) sourceButtons.current.set(blockId, view);
      else sourceButtons.current.delete(blockId);
    }} onPress={() => {
      sourceReturn.current = { pageId, blockId };
      openSource(source);
    }}>
      <Text style={styles.link}>From this exchange</Text>
    </Pressable>
  );

  const startPlacement = (after?: string) => {
    if (page) setPlacement({ pageId: page.id, id: newCommandId(), after, ids: [] });
  };

  const renderPicker = () => {
    if (!picking || !page) return null;
    const passageMissing = !!picking.after && !page.blocks.some((entry) => entry.id === picking.after);
    return (
      <View style={styles.panel}>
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
          <Prose style={styles.body} text={entry.text} copy equationEditDisabled={busy || editingText}
            onEditEquation={(node, restoreFocus) => {
              const { start, end } = node.position;
              if (busy || editingText || start.offset === undefined || end.offset === undefined) return;
              choose(page.id);
              setEquation({ pageId: page.id, blockId: entry.id, text: entry.text, node,
                start: start.offset, end: end.offset, restoreFocus });
            }} />
          <View style={styles.actions}>
            <Button disabled={busy || editingText} onPress={() =>
              startDraft({ kind: 'passage', pageId: page.id, id: entry.id, base: entry.text, text: entry.text })}>Edit passage</Button>
            <Button disabled={busy || !!placement || atBlockLimit} onPress={() => startPlacement(entry.id)}>Place diagram beside passage</Button>
            {onConnect && entry.text.trim() && <Button disabled={busy || !!equation} onPress={() => onConnect({
              source: { kind: 'notebook', lessonId, pageId: page.id, blockId: entry.id, revision: page.revision },
              title: page.title, text: entry.text,
            })}>Connect passage</Button>}
          </View>
          {source && sourceLink(page.id, source, entry.id)}
          {page.revision > 1 && <PassageHistory conn={conn} lessonId={lessonId} pageId={page.id} blockId={entry.id} revision={page.revision} />}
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
        {source && sourceLink(page.id, source, entry.id)}
        <Button disabled={busy} onPress={() => void run({ kind: 'notebook.compose', pageId: page.id,
          expectedRevision: page.revision, blocks: page.blocks.filter((item) => item.id !== entry.id).map(notebookBlockInput) })}>Remove placement</Button>
      </View>
    );
  };

  return <>
    {exporting && <NotebookPackExport conn={conn} lessonId={lessonId} lessonTitle={lessonTitle} windowId={windowId}
      pages={shareable} palette={palette} scale={scale} close={() => setExportOpen(false)} />}
    <View style={[styles.root, exporting && styles.hidden]} accessibilityLabel="Lesson notebook"
      accessibilityElementsHidden={exporting}>
      <View style={styles.outline}>
        <View style={styles.outlineHeader}>
          <Text style={styles.body} accessibilityRole="header">Pages</Text>
          <Button disabled={busy || editingText || !loadedPages || pages.length >= NOTEBOOK_PAGE_LIMIT} onPress={() => void create()}>Add page</Button>
        </View>
        <ScrollView accessibilityLabel="Notebook pages">
          {pages.map((entry) => (
            <Pressable key={entry.id} ref={(view) => {
              if (view) pageButtons.current.set(entry.id, view);
              else pageButtons.current.delete(entry.id);
            }} style={[styles.page, entry.id === page?.id && styles.activePage]} onPress={() => choose(entry.id)}
              disabled={!!equation && !equationPageMissing && entry.id !== page?.id}
              accessibilityRole="button" accessibilityState={{ selected: entry.id === page?.id }}
              onFocus={() => { if (refocus.current?.pageId !== entry.id) refocus.current = undefined; }}
              accessibilityHint="Use arrow keys to navigate or Option and an arrow key to move this page"
              {...{ keyDownEvents: outlineKeys, onKeyDown: (event: KeyEvent) => outlineKey(event, entry.id) }}>
              <Text style={styles.body}>{entry.title}</Text>
              {entry.author === 'tutor' && <Text style={styles.tutor}>Tutor edit</Text>}
            </Pressable>
          ))}
        </ScrollView>
        <View style={styles.outlineActions}>
          {page && <>
            <Button disabled={busy || order[0] === page.id} onPress={() => move(page.id, -1)}>Move page up</Button>
            <Button disabled={busy || order.at(-1) === page.id} onPress={() => move(page.id, 1)}>Move page down</Button>
          </>}
          <Button disabled={busy || editingText || !shareable.length} onPress={() => setExportOpen(true)}>Export lesson pack</Button>
        </View>
      </View>
      <NotebookScroll key={pageId} active={active && !exporting} offset={pageId ? offset : undefined} onPosition={(scrollTop) => {
        if (!pageId) return;
        if (jump) handledTarget.current = target;
        lastPosition.current = { pageId, scrollTop };
        savePosition(lastPosition.current);
      }}>
          {failure && <Text style={styles.error} accessibilityRole="alert">{failure}</Text>}
          {page && <View style={styles.heading}>
            <Text style={styles.title} accessibilityRole="header">{page.title}</Text>
            <Button disabled={busy || editingText} onPress={() =>
              startDraft({ kind: 'title', pageId: page.id, base: page.title, text: page.title })}>Rename</Button>
          </View>}
          {editingEquation && <View style={styles.editor}>
            {equationChanged && <Text style={styles.secondary} accessibilityRole="alert">The saved passage changed. Reopen the equation to edit the latest version.</Text>}
            <EquationEditor latex={editingEquation.node.latex} display={editingEquation.node.display} mathKeyboard={mathKeyboard}
              limit={NOTEBOOK_PASSAGE_LIMIT - editingEquation.text.length + editingEquation.end - editingEquation.start}
              format={equationFormat(editingEquation.node)} disabled={busy || !!equationChanged} saving={busy}
              onCancel={closeEquation} onSave={(replacement) => void saveEquation(replacement)} />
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
                  <EquationTools key={draft.id} ref={equationEditor} mathKeyboard={mathKeyboard} text={draft.text} selection={selection} limit={NOTEBOOK_PASSAGE_LIMIT}
                    previewStyle={styles.body} disabled={busy || draftPageMissing}
                    onChange={(text) => setDraft({ ...draft, text })} onClose={() => input.current?.focus()} />
                </>
              )}
              {draftPageMissing && <Text style={styles.secondary}>The page is unavailable. Your draft is still here.</Text>}
              {changed && (
                <>
                  <Text style={styles.secondary}>A newer revision is saved.</Text>
                  <Prose style={styles.body} text={currentText ?? 'The passage was removed.'} copy />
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
              {page.source && sourceLink(page.id, page.source)}
              {groupNotebookBlocks(page.blocks).map((group) => (
                <View key={group[0]?.id} style={group.length > 1 && styles.split}
                  onLayout={target?.pageId === page.id && group.some((entry) => entry.id === target.blockId)
                    ? ({ nativeEvent }) => setLanding({ target, y: nativeEvent.layout.y }) : undefined}>
                  {group.map(renderBlock)}
                </View>
              ))}
              {picking && (!picking.after || !page.blocks.some((entry) => entry.id === picking.after)) && renderPicker()}
              <View style={styles.actions}>
                <Button disabled={busy || editingText || atBlockLimit} onPress={() =>
                  startDraft({ kind: 'passage', pageId: page.id, id: newCommandId(), base: null, text: '' })}>Add a passage</Button>
                <Button disabled={busy || !!placement || atBlockLimit} onPress={() => startPlacement()}>Add a diagram</Button>
              </View>
            </>
          ) : <Text style={styles.secondary}>{loadedPages && initial !== undefined && !waitingForPage ? 'Add a page to start your notebook.' : 'Loading notebook…'}</Text>}
      </NotebookScroll>
    </View>
  </>;
}

function equationFormat(node: ProseEquation): typeof delimit {
  const width = node.display ? 2 : 1;
  const stored = node.value.slice(width, -width);
  if (stored === node.latex) return delimit;
  // The prose parser strips Markdown quote markers from the rendered formula.
  const lines = node.latex.split('\n');
  const prefixes = stored.split('\n').map((line, index) => line.slice(0, line.length - lines[index]!.length));
  const continuation = prefixes.filter(Boolean).at(-1) ?? '';
  return (latex, display) => delimit(latex.split('\n')
    .map((line, index) => (prefixes[index] ?? continuation) + line).join('\n'), display);
}

function Button({ children, disabled, onPress }: { children: string; disabled?: boolean; onPress: () => void }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}>
    <Text style={[styles.link, disabled && styles.secondary]}>{children}</Text>
  </Pressable>;
}

type PassageHistoryProps = { conn: HostConnection; lessonId: string; pageId: string; blockId: string; revision: number };

function PassageHistory(props: PassageHistoryProps) {
  const [open, setOpen] = useState(false);
  const { lessonId, pageId, blockId, revision } = props;
  return (
    <View style={styles.passage}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)}>
        <Text style={styles.link}>Passage history</Text>
      </Pressable>
      {open && <EarlierWording key={JSON.stringify([lessonId, pageId, blockId, revision])} {...props} />}
    </View>
  );
}

function EarlierWording({ conn, lessonId, pageId, blockId, revision }: PassageHistoryProps) {
  const [request, setRequest] = useState({ beforeRevision: revision });
  const [history, setHistory] = useState<NotebookPassageHistory>({ versions: [], beforeRevision: null });
  const [status, setStatus] = useState<{ request: typeof request; error?: string }>();
  const loading = status?.request !== request;
  const error = loading ? undefined : status.error;
  const { versions, beforeRevision } = history;

  useEffect(() => {
    const controller = new AbortController();
    void conn.api.notebookPassageHistory(lessonId, pageId, blockId, revision, request.beforeRevision, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setHistory((previous) => ({ ...result, versions: [...previous.versions, ...result.versions] }));
        setStatus({ request });
      },
      (err: unknown) => {
        if (!controller.signal.aborted) setStatus({ request, error: errorText(err) });
      },
    );
    return () => controller.abort();
  }, [conn, lessonId, pageId, blockId, revision, request]);

  return (
    <View style={styles.panel} accessibilityLabel="Earlier passage wording">
      {versions.map((version) => (
        <View key={version.revision} style={styles.passage}>
          <Text style={version.author === 'tutor' ? styles.tutor : styles.secondary}>
            {version.author === 'tutor' ? 'Tutor' : 'You'} · Revision {version.revision}
          </Text>
          <Prose style={styles.body} text={version.text || 'Empty passage'} copy />
        </View>
      ))}
      {loading && <Text style={styles.secondary}>Loading earlier wording…</Text>}
      {error && <>
        <Text style={styles.error} accessibilityRole="alert">{error}</Text>
        <Button onPress={() => setRequest({ ...request })}>Retry history</Button>
      </>}
      {!loading && !error && versions.length === 0 && <Text style={styles.secondary}>No earlier wording for this passage.</Text>}
      {!loading && !error && beforeRevision !== null &&
        <Button onPress={() => setRequest({ beforeRevision })}>Show older versions</Button>}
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
            ? <Prose key={block.id} style={styles.body} text={block.text} copy />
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
  hidden: { display: 'none' },
  outline: { width: 164, flexShrink: 0, backgroundColor: colors.sidebar, borderRightWidth: 1, borderRightColor: colors.hairline },
  outlineHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 10 },
  outlineActions: { padding: 10, gap: 8 },
  page: { padding: 10 },
  activePage: { backgroundColor: colors.active },
  heading: { flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', gap: 12 },
  editor: { gap: 6 },
  split: { flexDirection: 'row', gap: 16 },
  panel: { gap: 8, padding: 10, borderRadius: 8, backgroundColor: colors.subtle },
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
