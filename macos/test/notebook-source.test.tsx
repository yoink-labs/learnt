import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, DEFAULT_APPEARANCE, type CanvasObject, type LessonSnapshot, type NotebookPage,
  type NotebookSource, type ServerFrame, type SocketLike } from '@learnt/protocol';
import type { HostConnection } from '../src/host';
import { LessonView } from '../src/LessonView';
import { NotebookDiagram } from '../src/NotebookDiagram';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('From this exchange opens the historical classroom and Back restores the exact notebook passage', async (t) => {
  const lessonId = 'distance-rings';
  const windowId = '0CC844C4-3527-4D41-BB07-3807A783AED1';
  const stamp = '2026-12-08T06:00:00.000Z';
  const source: NotebookSource = { turnId: 'intersection-turn', messageId: 'intersection-question', canvasSequence: 4 };
  const page: NotebookPage = {
    id: 'derivation', title: 'Distance-ring derivation', revision: 1, author: 'learner', createdBy: 'learner',
    source: null, updatedAt: stamp,
    blocks: [
      { id: 'setup', kind: 'passage', text: 'Draw a range around each receiver.', author: 'tutor', createdBy: 'tutor',
        source: { turnId: 'setup-turn', messageId: 'setup-question', canvasSequence: 2 } },
      { id: 'intersections', kind: 'passage', text: 'The two ranges intersect twice.', author: 'tutor', createdBy: 'tutor', source },
      { id: 'placement', kind: 'diagram', objectIds: ['range-b'], author: 'learner', createdBy: 'learner', source: null },
    ],
  };
  const ring: CanvasObject = {
    id: 'range-b', lessonId, kind: 'ring', x: 160, y: 0, width: 200, height: 200, text: 'Range B',
    revision: 1, deleted: false, author: 'tutor', createdBy: 'tutor', createdAt: stamp, updatedAt: stamp,
  };
  const snapshot: LessonSnapshot = {
    schemaVersion: 1, latestSequence: 5, turns: [], objects: [ring],
    lesson: { id: lessonId, title: 'Range intersections', createdAt: stamp, updatedAt: stamp, latestSequence: 5 },
    messages: [{ id: source.messageId, lessonId, turnId: source.turnId, author: 'learner',
      text: 'Where do the two ranges intersect?', createdAt: stamp }],
    notebook: [{ ...page, id: 'outline', title: 'Setup notes', blocks: [] }, page],
  };
  const hostUrl = 'http://127.0.0.1:8000';
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url) => {
    switch (new URL(String(url)).pathname.split('/').at(-1)) {
      case 'snapshot': return Response.json(snapshot);
      case 'reading': return Response.json({ draft: '', draftAt: 0, anchor: null, anchorAt: 0 });
      case 'position': return Response.json({ position: { pageId: page.id, scrollTop: 260 } });
      default: return new Response(null, { status: 404 });
    }
  } });
  const socket: SocketLike = { onopen: null, onmessage: null, onclose: null, send() {}, close() {} };
  const conn: HostConnection = { hostUrl, api, openSocket: () => socket, imageSource() { throw new Error('Unexpected image'); } };
  const deliver = (frame: ServerFrame) => socket.onmessage!({ data: JSON.stringify(frame) });
  const offsets: number[] = [];
  const focus: string[] = [];
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<LessonView conn={conn} lessonId={lessonId} windowId={windowId} positions={new Map()}
      onOpen={() => {}} onStudy={() => {}} colors={colors} scale={1} appearance={DEFAULT_APPEARANCE}
      settingsOpen={false} initialNotebook />, {
      createNodeMock: (element) => {
        if (element.type === 'NativePressable' && element.props.testID?.startsWith('notebook-block-source-')) {
          return { focus: () => focus.push(element.props.testID) };
        }
        return { scrollTo: ({ y }: { y: number }) => offsets.push(y), scrollToEnd() {} };
      },
    });
  });
  t.after(() => act(async () => tree.unmount()));
  const button = (label: string) => tree.root.findAllByType('NativePressable').find((node) =>
    node.findAllByType('NativeText').some((text) => text.children.join('') === label))!;
  const scroller = tree.root.findAllByType('NativeScrollView').find((node) => node.props.onScroll &&
    node.findAllByType('NativeText').some((text) => text.children.includes(page.title)))!;
  const layout = (height: number) => ({ nativeEvent: { layout: { height, width: 500 } } });
  await act(async () => {
    scroller.props.onLayout(layout(300));
    scroller.findAllByType('NativeView').find((node) => node.props.onLayout)!.props.onLayout(layout(800));
  });
  assert.deepEqual(offsets, [260]);
  await act(async () => {
    scroller.props.onScroll({ nativeEvent: { contentOffset: { y: 260 } } });
    deliver({ kind: 'subscribed', lessonId, latestSequence: 5 });
    deliver({ kind: 'event', event: { schemaVersion: 1, sequence: 6, lessonId, commandId: null, type: 'object.updated',
      result: { object: { ...ring, x: 430, revision: 2 },
        revision: { revision: 2, parentRevision: 1, author: 'learner', turnId: null, gestureId: null } } } });
  });
  const notebook = () => tree.root.findByProps({ accessibilityLabel: 'Lesson notebook' });
  const sourceId = 'notebook-block-source-intersections';
  const sourceLink = () => notebook().findByProps({ testID: sourceId });
  assert.equal(notebook().findByType(NotebookDiagram).props.objects[0].x, 430);
  t.diagnostic('The notebook shows the moved live ring at sequence 6 (x = 430).');
  const liveClassroom = tree.root.findByType('LearntClassroom');
  await act(async () => sourceLink().props.onPress());
  const historical = tree.root.findAllByType('LearntClassroom').find((node) => node !== liveClassroom)!;
  assert.deepEqual(historical.props.request, {
    mode: 'canvas', id: 0, draft: '', lessonId, windowId, hostUrl,
    notebookSource: { messageId: source.messageId, canvasSequence: 4 },
  });
  assert.equal(notebook().parent?.parent?.props.accessibilityElementsHidden, true);
  t.diagnostic('From this exchange hands the embedded classroom intersection-question at sequence 4.');

  await act(async () => button('Back to notebook').props.onPress());
  assert.equal(tree.root.findByType('LearntClassroom'), liveClassroom);
  assert.equal(notebook().parent?.parent?.props.accessibilityElementsHidden, false);
  assert.equal(button(page.title).props.accessibilityState.selected, true);
  assert.deepEqual(focus, [sourceId]);
  assert.deepEqual(offsets, [260]);
  t.diagnostic('Back to notebook restores Distance-ring derivation at scroll 260 and focuses the intersection passage source link.');
});
