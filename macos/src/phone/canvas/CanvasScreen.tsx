import { Prose } from "../../markdown/Prose";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  centerOn, clampZoom, DEFAULT_VIEWPORT, equationAt, errorText, HttpError, insertAt, LABEL_MAX, layoutObjects, markBox,
  newCommandId, objectPreview, pathToObject, placedBounds, simplifyPath, WORLD_LIMIT, zoomAt,
  type Attempt, type CanvasAtSequence, type CanvasHistory, type CanvasObject, type CreateObjectCommand,
  type DeleteObjectCommand, type HistoryCommand, type LessonViewState, type Point,
  type PlacedObject, type Question, type QuestionState, type SelectionAttachment, type UpdateObjectCommand, type Viewport,
} from '@learnt/protocol';
import type { Session } from '../../App.ios';
import { colors } from '../../theme';
import { CanvasBoard, type CanvasSize, type Tool } from './CanvasBoard';
import { canvasCrossings, objectName } from './CanvasDrawing';
import { useCanvasView } from './useCanvasView';
import { MathText, mathInputPreview } from '../math/MathText';
import { EquationEditor } from '../math/EquationEditor';
import { QuestionCard } from '../questions/QuestionCard';
import type { LessonQuestionsController } from '../questions/useQuestions';

type Write = CreateObjectCommand | UpdateObjectCommand | DeleteObjectCommand | HistoryCommand;
type Conflict = { command: UpdateObjectCommand; current: CanvasObject };
type Editor =
  | { kind: 'existing'; object: CanvasObject; text: string }
  | { kind: 'new'; object: CreateObjectCommand['object']; text: string };

const tools: { tool: Tool; label: string }[] = [
  { tool: 'select', label: 'Select' }, { tool: 'text', label: 'Text' }, { tool: 'pen', label: 'Pen' },
  { tool: 'arrow', label: 'Arrow' }, { tool: 'mark', label: 'Mark' },
];
const coordinate = (value: number) => Math.round(Math.min(WORLD_LIMIT, Math.max(-WORLD_LIMIT, value)));
const rounded = (point: Point): Point => ({ x: coordinate(point.x), y: coordinate(point.y) });
const order = (a: CanvasObject, b: CanvasObject) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function attribution(object: CanvasObject): string {
  const creator = object.createdBy === 'tutor' ? 'Tutor' : 'Learner';
  if (object.createdBy === object.author) return creator;
  return `${creator} · Edited by ${object.author === 'tutor' ? 'tutor' : 'learner'}`;
}

function fit(objects: PlacedObject[], size: CanvasSize): Viewport {
  if (!objects.length || size.width <= 64 || size.height <= 64) return DEFAULT_VIEWPORT;
  const bounds = objects.map(placedBounds);
  const x = Math.min(...bounds.map((b) => b.x));
  const y = Math.min(...bounds.map((b) => b.y));
  const width = Math.max(...bounds.map((b) => b.x + b.width)) - x;
  const height = Math.max(...bounds.map((b) => b.y + b.height)) - y;
  const zoom = clampZoom(Math.min(1.5, (size.width - 64) / width, (size.height - 64) / height));
  return centerOn({ ...DEFAULT_VIEWPORT, zoom }, { x, y, width, height }, size);
}

export function CanvasScreen(props: {
  session: Session;
  lessonId: string;
  state: LessonViewState;
  onRevoked: () => void;
  onDiscuss: (selection: Extract<SelectionAttachment, { kind: 'object' }>) => void;
  pinnedId: string | null;
  onRevealPin: () => void;
  onOpenReply: (messageId: string) => void;
  questions: LessonQuestionsController;
  markRequest: number;
  attempt: Attempt | null;
  onAttempt: (attempt: Attempt) => void;
  onCloseAttempt: () => void;
  onQuestionDetails: () => void;
}) {
  const { session, lessonId, state, onRevoked, onDiscuss, pinnedId, onRevealPin, onOpenReply,
    questions, markRequest, attempt, onAttempt, onCloseAttempt, onQuestionDetails } = props;
  const { conn, paired } = session;
  const { view, save } = useCanvasView(session, lessonId);
  const [size, setSize] = useState<CanvasSize>({ width: 0, height: 0 });
  const [tool, setTool] = useState<Tool>('select');
  const [editor, setEditor] = useState<Editor | null>(null);
  const literalLine = editor?.kind === 'existing' && editor.object.transcription?.format === 'text';
  const [labelEquation, setLabelEquation] = useState<ReturnType<typeof equationAt> | null>(null);
  const labelSelection = useRef<{ start: number; end: number } | null>(null);
  const [showObjects, setShowObjects] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<CanvasHistory | null>(null);
  const [preview, setPreview] = useState<{ sequence: number; data?: CanvasAtSequence } | null>(null);
  const [attemptData, setAttemptData] = useState<{ attempt: Attempt; question: Question; objects: CanvasObject[] } | null>(null);
  const [attemptError, setAttemptError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [failure, setFailure] = useState<{ message: string; retry?: Write; inspect?: number } | null>(null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [receipts, setReceipts] = useState<Record<string, CanvasObject>>({});
  const [follow, setFollow] = useState(false);
  const [needsFit, setNeedsFit] = useState(true);
  const active = useRef(true);
  const committed = state.canvasObjects;
  const focus = state.tutorFocus?.result.objectId;
  const highlighted = state.tutorHighlight?.result.objectId;

  const live = useMemo(() => {
    const objects = { ...committed };
    for (const object of Object.values(receipts)) {
      if (object.revision > (objects[object.id]?.revision ?? 0)) objects[object.id] = object;
    }
    return Object.values(objects).filter((object) => !object.deleted).sort(order);
  }, [committed, receipts]);
  const submitted = attemptData?.attempt.id === attempt?.id ? attemptData : null;
  const historical = !!preview || !!attempt;
  const objects = attempt ? submitted?.objects.filter((object) => !object.deleted) ?? []
    : preview ? preview.data?.objects.filter((object) => !object.deleted) ?? [] : live;
  const placed = useMemo(() => layoutObjects(objects), [objects]);
  const grade = submitted?.attempt.result;
  const graded = submitted && grade && "marks" in grade
    ? Object.fromEntries(submitted.attempt.selected.map(({ objectId }, i) => [objectId, grade.marks[i] ?? false]))
    : undefined;
  const selected = placed.find((object) => object.id === view.selectedObjectId);
  const liveSelection = !historical && live.find((object) => object.id === selected?.id);
  const viewport = needsFit && view.viewport === DEFAULT_VIEWPORT ? fit(placed, size) : view.viewport;
  const previewViewport = historical ? fit(placed, size) : viewport;
  const [historyViewport, setHistoryViewport] = useState<Viewport | null>(null);
  const displayedViewport = historical ? historyViewport ?? previewViewport : viewport;
  const editBlocked = busy || !!conflict || !!failure?.retry || historical || !!questions.view.submitting;
  const marks = live.filter((object) => object.kind === 'mark');
  const historySteps = history?.steps ?? [];

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    if (markRequest) {
      setPreview(null);
      setTool('mark');
    }
  }, [markRequest]);

  useEffect(() => {
    if (!attempt) return;
    let active = true;
    setPreview(null);
    setHistoryOpen(false);
    setFollow(false);
    setHistoryViewport(null);
    setAttemptError(null);
    void conn.api.attempt(lessonId, attempt.id).then((record) => {
      if (active) setAttemptData(record);
    }, (error: unknown) => {
      if (!active) return;
      if (error instanceof HttpError && error.status === 401) onRevoked();
      else setAttemptError(errorText(error));
    });
    return () => { active = false; };
  }, [attempt, conn, lessonId, onRevoked]);

  const keepHistory = (result: CanvasHistory) =>
    setHistory((known) => !known || known.latestSequence <= result.latestSequence ? result : known);

  const report = (error: unknown, retry?: Write, inspect?: number) => {
    if (!active.current) return;
    if (error instanceof HttpError && error.status === 401) {
      onRevoked();
    } else {
      setFailure({ message: errorText(error), retry, inspect });
    }
  };

  useEffect(() => {
    let active = true;
    void conn.api.canvasHistory(lessonId).then((result) => {
      if (active) keepHistory(result);
    }, (error: unknown) => {
      if (active && error instanceof HttpError && error.status === 401) onRevoked();
    });
    return () => { active = false; };
  }, [committed, conn, lessonId, onRevoked]);

  useEffect(() => {
    // Receipts are just a bridge until the live feed delivers the same revision.
    setReceipts((known) => {
      const pending = Object.entries(known).filter(([id, object]) => (committed[id]?.revision ?? 0) < object.revision);
      return pending.length === Object.keys(known).length ? known : Object.fromEntries(pending);
    });
  }, [committed]);

  const saveView = (updated: Viewport, id = view.selectedObjectId) => {
    setNeedsFit(false);
    save({ viewport: updated, selectedObjectId: id, split: null });
  };

  const moveView = (updated: Viewport) => {
    if (historical) setHistoryViewport(updated);
    else {
      setFollow(false);
      saveView(updated);
    }
  };

  const select = (id: string | null, centre = false) => {
    const target = centre && placed.find((object) => object.id === id);
    if (historical) return;
    setFollow(false);
    saveView(target ? centerOn(viewport, placedBounds(target), size) : viewport, id);
  };

  useEffect(() => {
    if (!follow || !focus || historical || !size.width) return;
    const target = placed.find((object) => object.id === focus);
    if (target) {
      const after = centerOn(viewport, placedBounds(target), size);
      if (after.x !== viewport.x || after.y !== viewport.y || view.selectedObjectId !== focus) saveView(after, focus);
    }
  }, [follow, focus, placed, historical, size, viewport, view.selectedObjectId]);

  useEffect(() => {
    if (!pinnedId || !size.width || attempt) return;
    if (preview) {
      setPreview(null);
      return;
    }
    if (placed.some((object) => object.id === pinnedId)) {
      select(pinnedId, true);
      onRevealPin();
    }
  }, [pinnedId, placed, preview, size, onRevealPin, attempt]);

  const submit = async (command: Write) => {
    if (working.current || historical) return;
    working.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const receipt = await conn.api.command<{ object?: CanvasObject; objects?: CanvasObject[] }>(lessonId, command);
      if (!active.current) return;
      const changed = receipt.result.objects ?? (receipt.result.object ? [receipt.result.object] : []);
      setReceipts((known) => ({ ...known, ...Object.fromEntries(changed.map((object) => [object.id, object])) }));
      setConflict(null);
      if (command.kind === 'object.create' && changed[0]) select(changed[0].id);
      void conn.api.canvasHistory(lessonId).then(keepHistory, () => {});
    } catch (error) {
      if (!active.current) return;
      if (command.kind === 'object.update' && error instanceof HttpError && error.status === 409 && error.current) {
        const current = error.current;
        setReceipts((known) => (known[current.id]?.revision ?? 0) >= current.revision
          ? known
          : { ...known, [current.id]: current });
        setConflict({ command, current });
      } else if (error instanceof HttpError && (error.code === 'history_moved' || error.code === 'history_conflict')) {
        const step = 'expectedGestureId' in command && historySteps.find((item) => item.gestureId === command.expectedGestureId);
        report(error, undefined, error.code === 'history_conflict' && step ? step.sequence : undefined);
        void conn.api.canvasHistory(lessonId).then(keepHistory, () => {});
      } else {
        report(error, command);
      }
    } finally {
      working.current = false;
      if (active.current) setBusy(false);
    }
  };

  const update = (object: CanvasObject, patch: UpdateObjectCommand['patch']) =>
    submit({ kind: 'object.update', commandId: newCommandId(), objectId: object.id, expectedRevision: object.revision, patch });
  const create = (object: CreateObjectCommand['object']) =>
    submit({ kind: 'object.create', commandId: newCommandId(), object });

  const tap = (at: Point, hit?: PlacedObject) => {
    if (historical) return;
    if (tool === 'select') {
      select(hit?.id ?? null);
    } else if (!editBlocked && tool === 'text') {
      labelSelection.current = null;
      const existing = hit?.kind === 'text' && (live.find((object) => object.id === hit.id));
      if (existing) setEditor({ kind: 'existing', object: existing, text: existing.text });
      else {
        const offset = hit ? { x: at.x - hit.x + 12, y: at.y - hit.y + 10 } : at;
        setEditor({ kind: 'new', object: { kind: 'text', ...rounded(offset), width: 180, height: 60, ...(hit ? { anchorId: hit.id } : {}) }, text: '' });
      }
    } else if (!editBlocked && tool === 'mark') {
      if (hit?.kind === 'mark') {
        void submit({ kind: 'object.delete', objectId: hit.id, expectedRevision: hit.revision, commandId: newCommandId() });
      } else {
        let target = at;
        let distance = 14 / viewport.zoom;
        for (const crossing of canvasCrossings(placed)) {
          const nearest = Math.hypot(at.x - crossing.x, at.y - crossing.y);
          if (nearest <= distance) {
            target = crossing;
            distance = nearest;
          }
        }
        void create({ kind: 'mark', ...markBox({ x: Math.round(target.x * 10) / 10, y: Math.round(target.y * 10) / 10 }) });
      }
    }
  };

  const saveLabel = () => {
    if (!editor || editBlocked) return;
    if (editor.kind === 'new') {
      if (!editor.text.trim()) return;
      void create({ ...editor.object, text: editor.text });
    } else if (editor.text !== editor.object.text) {
      void update(editor.object, { text: editor.text });
    }
    setEditor(null);
  };

  const previewRevision = (sequence: number) => {
    setFollow(false);
    setHistoryViewport(null);
    setPreview({ sequence });
    void conn.api.canvasAt(lessonId, sequence).then((data) => {
      setPreview((current) => current?.sequence === sequence ? { sequence, data } : current);
    }, (error: unknown) => {
      setPreview((current) => current?.sequence === sequence ? null : current);
      report(error);
    });
  };

  const newerObject = conflict && committed[conflict.current.id];
  const current = conflict && (newerObject && newerObject.revision > conflict.current.revision ? newerObject : conflict.current);
  const historyIndex = preview ? historySteps.findIndex((step) => step.sequence === preview.sequence) + 1 : historySteps.length + 1;
  const chooseHistory = preview && historySteps[historyIndex - 1];
  const scrub = (index: number) => {
    if (index > historySteps.length) setPreview(null);
    else if (index === 0 && historySteps.length) previewRevision(Math.min(...historySteps.map((step) => step.firstSequence)) - 1);
    else if (historySteps[index - 1]) previewRevision(historySteps[index - 1]!.sequence);
  };
  const historyStep = (action: 'undo' | 'redo') => {
    const step = history?.[action];
    if (step) void submit({ kind: action === 'undo' ? 'canvas.undo' : 'canvas.redo',
      expectedGestureId: step.gestureId, commandId: newCommandId() });
  };
  const checkDiagram = ({ question }: QuestionState) => {
    if (editBlocked || working.current) return;
    questions.store.select(question.id);
    void questions.store.submit(question.id, question.version, () => marks.map((mark) => mark.id),
      () => Object.fromEntries(live.map((object) => [object.id, object.revision])));
  };

  return (
    <View style={styles.root}>
      <ScrollView horizontal style={styles.toolbar} contentContainerStyle={styles.toolbarItems} keyboardShouldPersistTaps="handled">
        {tools.map(({ tool: id, label }) => (
          <CanvasButton key={id} title={label} checked={tool === id} disabled={id !== 'select' && editBlocked} onPress={() => setTool(id)} />
        ))}
      </ScrollView>
      <View style={styles.controls}>
        <CanvasButton title="Zoom out" text="−" onPress={() => moveView(zoomAt(displayedViewport, 1 / 1.35, { x: size.width / 2, y: size.height / 2 }))} />
        <CanvasButton title="Zoom in" text="+" onPress={() => moveView(zoomAt(displayedViewport, 1.35, { x: size.width / 2, y: size.height / 2 }))} />
        <CanvasButton title="Fit" onPress={() => moveView(fit(placed, size))} />
        <CanvasButton title="Objects" onPress={() => setShowObjects(true)} disabled={!placed.length || historical} />
        <CanvasButton title="Undo" disabled={editBlocked || !history?.undo} onPress={() => historyStep('undo')} />
        <CanvasButton title="History" checked={historyOpen} disabled={!!attempt} onPress={() => setHistoryOpen(!historyOpen)} />
      </View>
      {historyOpen && (
        <View style={styles.history}>
          <View style={styles.controls}>
            <CanvasButton title="Live" checked={!preview} onPress={() => setPreview(null)} />
            <CanvasButton title="Redo" disabled={editBlocked || !history?.redo} onPress={() => historyStep('redo')} />
            <Text style={styles.meta}>{preview ? (chooseHistory ? `${chooseHistory.author === 'tutor' ? 'Tutor' : 'Learner'} · ${chooseHistory.summary}` : 'Before edits') : 'Live canvas'}</Text>
          </View>
          {!!historySteps.length && <Scrubber value={historyIndex} max={historySteps.length + 1} onScrub={scrub} />}
          <ScrollView horizontal contentContainerStyle={styles.toolbarItems}>
            {!!history?.steps.length && <CanvasButton title="Before edits" checked={!!preview && !chooseHistory}
              onPress={() => previewRevision(Math.min(...history.steps.map((step) => step.firstSequence)) - 1)} />}
            {history?.steps.map((step, index) => (
              <CanvasButton key={step.gestureId} title={`Step ${index + 1}: ${step.summary}`} text={String(index + 1)}
                checked={step.sequence === preview?.sequence} onPress={() => previewRevision(step.sequence)} />
            ))}
            {!history?.steps.length && <Text style={styles.meta}>No edits yet</Text>}
          </ScrollView>
        </View>
      )}
      {preview && (
        <View style={[styles.controls, styles.banner]}>
          <Text style={styles.meta}>{preview.data ? 'Read-only history preview' : 'Loading earlier canvas…'}</Text>
          <CanvasButton title="Return to live" onPress={() => setPreview(null)} />
        </View>
      )}
      {attempt && (
        <View style={styles.attempt}>
          <View style={styles.controls}>
            <Text style={styles.heading}>Submitted attempt {attempt.number}</Text>
            <CanvasButton title="Return to live" onPress={onCloseAttempt} />
          </View>
          {submitted ? (
            <>
              <Text style={styles.meta}>Read-only · Canvas as submitted</Text>
              <Prose text={submitted.question.prompt} style={styles.meta} numberOfLines={3} />
              {submitted.attempt.answer && <MathText text={mathInputPreview(submitted.attempt.answer)} style={styles.meta} />}
              <Prose text={submitted.attempt.result.feedback} style={styles.meta} />
            </>
          ) : <Text style={styles.meta}>{attemptError ?? 'Loading the submitted canvas…'}</Text>}
        </View>
      )}
      <CanvasBoard
        objects={objects}
        selected={attempt ? null : view.selectedObjectId}
        highlighted={historical ? null : highlighted}
        viewport={displayedViewport}
        tool={tool}
        readOnly={editBlocked}
        hostUrl={paired.baseUrl}
        authorization={`Bearer ${paired.token}`}
        crossings={!historical && questions.current?.question.kind === 'diagram_selection'}
        graded={graded}
        onLayout={setSize}
        onView={moveView}
        onTap={tap}
        onMove={(object, offset) => {
          select(object.id);
          const target = rounded({ x: object.x + offset.x, y: object.y + offset.y });
          if (!editBlocked && (target.x !== object.x || target.y !== object.y)) void update(object, target);
        }}
        onDraw={(kind, points, fromId, toId) => {
          if (editBlocked) return;
          const world = points.map(rounded);
          const geometry = pathToObject(kind === 'pen' ? simplifyPath(world) : world);
          void create({ kind, ...geometry, ...(fromId ? { fromId } : {}), ...(toId ? { toId } : {}) });
        }}
      />
      {!historical && (selected || focus) && (
        <View style={styles.inspector}>
          {selected && (
            <>
              <Text numberOfLines={1} style={styles.heading} testID="selected-object">{objectName(selected)}</Text>
              <Text style={styles.meta}>{attribution(selected)} · Revision {selected.revision}</Text>
            </>
          )}
          <View style={styles.controls}>
            {liveSelection && (
              <>
                <CanvasButton title="Edit label" disabled={editBlocked} onPress={() => {
                  labelSelection.current = null;
                  setEditor({ kind: 'existing', object: liveSelection, text: liveSelection.text });
                }} />
                <CanvasButton title="Ask about this" onPress={() => onDiscuss({
                  kind: 'object', objectId: liveSelection.id, revision: liveSelection.revision, preview: objectPreview(liveSelection),
                })} />
              </>
            )}
            {focus && <CanvasButton title="Follow tutor" checked={follow} onPress={() => setFollow(!follow)} />}
            {selected?.sourceMessageId && <CanvasButton title="Original exchange" onPress={() => onOpenReply(selected.sourceMessageId!)} />}
          </View>
        </View>
      )}
      {!historical && <QuestionCard controller={questions} draftScope={paired.fingerprint} compact marks={marks.length}
        disabled={editBlocked} onMark={onQuestionDetails} onCheck={checkDiagram} onAttempt={onAttempt} />}
      {conflict && current && (
        <View style={styles.warning} accessibilityLiveRegion="polite">
          <Text style={styles.heading}>This object changed on the host</Text>
          {'text' in conflict.command.patch && (
            <>
              <Text style={styles.meta}>Current label: {current.text || 'No label'}</Text>
              <Text style={styles.meta}>Your draft: {conflict.command.patch.text || 'Remove label'}</Text>
            </>
          )}
          <View style={styles.controls}>
            <CanvasButton title="Keep theirs" onPress={() => { setConflict(null); setFailure(null); }} />
            <CanvasButton title="Apply mine" disabled={busy || historical || current.deleted} onPress={() => {
              void submit({ ...conflict.command, expectedRevision: current.revision, commandId: newCommandId() });
            }} />
          </View>
        </View>
      )}
      {failure && (
        <View style={styles.warning} accessibilityLiveRegion="polite">
          <Text style={styles.meta}>{failure.message}</Text>
          <View style={styles.controls}>
            {failure.retry && <CanvasButton title="Retry edit" disabled={busy || historical} onPress={() => {
              if (failure.retry) void submit(failure.retry);
            }} />}
            {failure.inspect !== undefined && <CanvasButton title="Inspect edit" disabled={!!attempt} onPress={() => {
              if (failure.inspect !== undefined) previewRevision(failure.inspect);
              setFailure(null);
            }} />}
            <CanvasButton title="Dismiss" onPress={() => setFailure(null)} />
          </View>
        </View>
      )}
      <Modal transparent visible={!!editor} onRequestClose={() => labelEquation ? setLabelEquation(null) : setEditor(null)}
        animationType="fade">
        {labelEquation ? <EquationEditor embedded initial={labelEquation.latex} initialDisplay={labelEquation.display}
          maxLength={LABEL_MAX - (editor?.text.length ?? 0) + labelEquation.end - labelEquation.start}
          onCancel={() => setLabelEquation(null)} onInsert={(source) => {
            setEditor((existing) => existing && {
              ...existing, text: insertAt(existing.text, labelEquation.start, labelEquation.end, source).text,
            });
            setLabelEquation(null);
          }} /> : <View style={styles.overlay}>
          <View style={styles.sheet} accessibilityViewIsModal>
            <Text style={styles.heading}>{editor?.kind === 'new' ? 'Add text' : 'Edit label'}</Text>
            <TextInput autoFocus multiline value={editor?.text ?? ''} accessibilityLabel="Label text" testID="label-text"
              onSelectionChange={(event) => { labelSelection.current = event.nativeEvent.selection; }}
              maxLength={LABEL_MAX} onChangeText={(text) => setEditor((existing) => existing && { ...existing, text })} style={styles.input} />
            {!literalLine && editor?.text.includes('$') && <MathText text={editor.text} style={styles.meta} provisional />}
            <View style={styles.controls}>
              {!literalLine && <CanvasButton title="Equation" onPress={() => {
                if (!editor) return;
                const { start, end } = labelSelection.current ?? { start: editor.text.length, end: editor.text.length };
                setLabelEquation(equationAt(editor.text, start, end));
              }} />}
              <CanvasButton title="Cancel" onPress={() => setEditor(null)} />
              <CanvasButton title="Save label" disabled={editBlocked || (editor?.kind === 'new' && !editor.text.trim())} onPress={saveLabel} />
            </View>
          </View>
        </View>}
      </Modal>
      <Modal transparent visible={showObjects} onRequestClose={() => setShowObjects(false)} animationType="fade">
        <View style={styles.overlay}>
          <View style={styles.sheet} accessibilityViewIsModal>
            <Text style={styles.heading}>Canvas objects</Text>
            <ScrollView style={styles.objectList}>
              {placed.map((object) => (
                <CanvasButton key={object.id} title={`${objectName(object)} · ${attribution(object)}`}
                  onPress={() => { select(object.id, true); setShowObjects(false); }} />
              ))}
            </ScrollView>
            <CanvasButton title="Close objects" onPress={() => setShowObjects(false)} />
          </View>
        </View>
      </Modal>
    </View>
  );
}

function Scrubber({ value, max, onScrub }: { value: number; max: number; onScrub: (position: number) => void }) {
  const width = useRef(0);
  const [dragging, setDragging] = useState<number | null>(null);
  const toPosition = (x: number) => Math.round(max * Math.max(0, Math.min(1, width.current ? x / width.current : 0)));
  return (
    <View
      style={styles.scrubber}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Canvas history position"
      accessibilityValue={{ now: value, min: 0, max }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => onScrub(Math.max(0, Math.min(max, value + (event.nativeEvent.actionName === 'increment' ? 1 : -1))))}
      onLayout={(event) => { width.current = event.nativeEvent.layout.width; }}
      onStartShouldSetResponder={() => true}
      onResponderGrant={(event) => setDragging(toPosition(event.nativeEvent.locationX))}
      onResponderMove={(event) => setDragging(toPosition(event.nativeEvent.locationX))}
      onResponderRelease={(event) => { onScrub(toPosition(event.nativeEvent.locationX)); setDragging(null); }}
      onResponderTerminate={() => setDragging(null)}>
      <View pointerEvents="none" style={styles.track} />
      <View pointerEvents="none" style={[styles.thumb, { left: `${100 * (dragging ?? value) / max}%` }]} />
    </View>
  );
}

function CanvasButton({ title, text = title, checked, disabled, onPress }: {
  title: string; text?: string; checked?: boolean; disabled?: boolean; onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ selected: checked, disabled }}
      disabled={disabled} onPress={onPress} style={[styles.button, checked && styles.checked, disabled && styles.disabled]}>
      <Text style={[styles.buttonText, checked && styles.checkedText]}>{text}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.canvas },
  toolbar: { flexGrow: 0, flexShrink: 0 },
  toolbarItems: { alignItems: 'center', paddingHorizontal: 10, columnGap: 4 },
  controls: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 4, paddingHorizontal: 8 },
  button: { minHeight: 44, justifyContent: 'center', borderRadius: 7, paddingHorizontal: 10 },
  buttonText: { color: colors.text, fontSize: 14, fontWeight: '600' },
  checked: { backgroundColor: '#e1eff2' },
  checkedText: { color: '#11536a' },
  disabled: { opacity: 0.36 },
  heading: { color: colors.text, fontSize: 16, fontWeight: '600' },
  meta: { color: colors.secondary, fontSize: 13 },
  history: { backgroundColor: colors.subtle, paddingBottom: 4 },
  scrubber: { justifyContent: 'center', height: 36, marginHorizontal: 20 },
  track: { width: '100%', height: 3, borderRadius: 3, backgroundColor: colors.border },
  thumb: { position: 'absolute', width: 14, height: 14, marginLeft: -7, borderRadius: 7, backgroundColor: '#155e75' },
  banner: { backgroundColor: colors.warnBg, color: colors.warnText, padding: 8, textAlign: 'center' },
  attempt: { backgroundColor: colors.tutorBadgeBg, padding: 10, gap: 4 },
  inspector: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border, padding: 10 },
  warning: { backgroundColor: colors.warnBg, padding: 10 },
  overlay: { flex: 1, padding: 24, justifyContent: 'center', backgroundColor: '#1116' },
  sheet: { borderRadius: 14, padding: 16, rowGap: 10, backgroundColor: colors.canvas },
  input: { minHeight: 70, padding: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 8, color: colors.text, fontSize: 16 },
  objectList: { maxHeight: 340 },
});
