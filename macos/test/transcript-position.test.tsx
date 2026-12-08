import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DEFAULT_APPEARANCE, createHostApi, type LessonSnapshot, type ReadingState, type ReadingUpdate,
  type ServerFrame, type SocketLike, type TranscriptAnchor } from '@learnt/protocol';
import type { HostConnection } from '../src/host';
import { LessonView } from '../src/LessonView';
import { colors } from '../src/theme';
import { useTranscriptPosition } from '../src/useTranscriptPosition';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('Mac windows seed from saved reading state and flush separate anchor-only writes', async () => {
  const saved: TranscriptAnchor = { messageId: null, offset: 180, atEnd: false };
  const first: TranscriptAnchor = { messageId: 'exchange-a', offset: 5, atEnd: false };
  const second: TranscriptAnchor = { messageId: 'exchange-b', offset: 17, atEnd: false };
  const reads: string[] = [];
  const writes: ReadingUpdate[] = [];
  const conn = {
    api: {
      reading: async (_lesson: string, clientId: string) => {
        reads.push(clientId);
        return { anchor: saved, anchorAt: 10, draft: 'Shared draft', draftAt: 11 };
      },
      saveReading: async (_lesson: string, update: ReadingUpdate) => { writes.push(update); },
    },
  } as unknown as HostConnection;
  const positionsA = new Map<string, TranscriptAnchor | null>();
  const positionsB = new Map<string, TranscriptAnchor | null>();

  async function mount(id: string, positions: Map<string, TranscriptAnchor | null>) {
    let view: ReturnType<typeof useTranscriptPosition>;
    let root: ReactTestRenderer;
    function Window() {
      view = useTranscriptPosition(conn, 'lesson', id, positions);
      return null;
    }
    await act(async () => { root = create(<Window />); });
    return {
      get initial() { return view.initial; },
      note: (anchor: TranscriptAnchor) => view.note(anchor),
      close: () => act(async () => root.unmount()),
    };
  }

  const a = await mount('a', positionsA);
  const b = await mount('b', positionsB);
  assert.deepEqual(a.initial, saved);
  assert.deepEqual(b.initial, saved);
  a.note(first);
  b.note(second);
  await a.close();
  await b.close();
  assert.deepEqual(writes.map(({ anchorAt, ...update }) => update), [
    { clientId: 'macos_a', anchor: first },
    { clientId: 'macos_b', anchor: second },
  ]);
  const returned = await mount('a', positionsA);
  assert.deepEqual(returned.initial, first);
  assert.deepEqual(reads, ['macos_a', 'macos_b']);
  await returned.close();
});

test('Mac chat keeps an older turn and draft in place until Return to latest resumes following', async (t) => {
  const lessonId = 'demo-transcript';
  const stamp = '2026-12-07T12:00:00.000Z';
  const draft = 'How would I check my result?';
  const selection = { start: 12, end: 17 };
  const positions = new Map<string, TranscriptAnchor | null>();
  const reading: ReadingState = {
    lessonId, clientId: 'macos', draft, draftAt: 1, draftSelection: selection,
    anchor: null, anchorAt: 0, openedAt: stamp, anchorFromOtherClient: false,
  };
  const snapshot: LessonSnapshot = {
    schemaVersion: 1, latestSequence: 3, objects: [],
    lesson: { id: lessonId, title: 'Checking fractions', createdAt: stamp, updatedAt: stamp, latestSequence: 3 },
    turns: [],
    messages: [
      { id: 'older-question', lessonId, turnId: 'first', author: 'learner', text: 'How do fractions work?', createdAt: stamp },
      { id: 'older-reply', lessonId, turnId: 'first', author: 'tutor', text: 'Start with equal parts.', createdAt: stamp },
    ],
  };
  const writes: ReadingUpdate[] = [];
  const hostUrl = 'http://127.0.0.1:8000';
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    switch (new URL(String(url)).pathname.split('/').at(-1)) {
      case 'snapshot': return Response.json(snapshot);
      case 'explorations': return Response.json({ origin: null, branches: [], suggestions: {}, pending: null });
      case 'reading':
        if (init?.method === 'PUT') writes.push(JSON.parse(String(init.body)));
        return Response.json(reading);
      default: return new Response(null, { status: 404 });
    }
  } });
  const socket: SocketLike = { onopen: null, onmessage: null, onclose: null, send() {}, close() {} };
  const conn: HostConnection = {
    hostUrl, api, openSocket: () => socket, imageSource() { throw new Error('Unexpected image'); },
  };
  const deliver = (frame: ServerFrame) => socket.onmessage!({ data: JSON.stringify(frame) });
  const endScrolls: { animated: boolean }[] = [];
  const positionScrolls: number[] = [];
  let tree: ReactTestRenderer;
  await act(async () => {
    tree = create(<LessonView conn={conn} lessonId={lessonId} windowId="window" positions={positions}
      onOpen={() => {}} onStudy={() => {}} colors={colors} scale={1}
      appearance={{ ...DEFAULT_APPEARANCE, reducedMotion: true }} settingsOpen={false} />, {
      createNodeMock: (element) => element.props.testID === 'lesson-transcript' ? {
        scrollToEnd: (options: { animated: boolean }) => endScrolls.push(options),
        scrollTo: ({ y }: { y: number }) => positionScrolls.push(y),
      } : null,
    });
  });
  const scroller = () => tree.root.findByProps({ testID: 'lesson-transcript' });
  const returnAction = () => tree.root.findAllByProps({ accessibilityLabel: 'Return to latest' });
  const assertDraft = () => {
    const composer = tree.root.findByProps({ testID: 'composer' });
    assert.equal(composer.props.value, draft);
    assert.deepEqual(composer.props.selection, selection);
  };
  const scroll = (y: number, height: number) => scroller().props.onScroll({ nativeEvent: {
    contentOffset: { y }, layoutMeasurement: { height: 300 }, contentSize: { height },
  } });
  const resize = (height: number) => scroller().props.onContentSizeChange(640, height);
  let sequence = snapshot.latestSequence;
  const commitReply = async (text: string, height: number) => {
    const id = `reply-${++sequence}`;
    await act(async () => deliver({ kind: 'event', event: {
      schemaVersion: 1, sequence, lessonId, commandId: null, type: 'turn.completed',
      result: {
        turn: { id, lessonId, status: 'completed', learnerMessageId: 'older-question', adapter: 'demo',
          model: null, createdAt: stamp, completedAt: stamp },
        message: { id, lessonId, turnId: id, author: 'tutor', text, createdAt: stamp },
      },
    } }));
    await act(async () => resize(height));
    assert.ok(tree.root.findAllByProps({ testID: 'tutor-message' }).at(-1)?.findAll(
      (node) => node.type === 'NativeText' && node.children.includes(text),
    ).length);
  };
  try {
    await act(async () => {
      deliver({ kind: 'subscribed', lessonId, latestSequence: sequence });
      const olderTurn = tree.root.findAllByType('NativeView').find((node) => node.props.collapsable === false && node.props.onLayout);
      assert.ok(olderTurn);
      olderTurn.props.onLayout({ nativeEvent: { layout: { y: 40 } } });
      resize(900);
      scroll(56, 900);
    });
    const olderPlace = { messageId: 'older-question', offset: 16, atEnd: false };
    assert.deepEqual(positions.get(lessonId), olderPlace);
    assert.equal(returnAction().length, 0);
    assert.equal(endScrolls.length, 1);

    await commitReply('Compare the denominators first.', 1050);
    assert.deepEqual(positions.get(lessonId), olderPlace);
    assert.deepEqual(positionScrolls, []);
    assert.equal(endScrolls.length, 1);
    assertDraft();
    assert.equal(returnAction().length, 1);
    assert.equal(returnAction()[0].props.accessibilityRole, 'button');

    await act(async () => returnAction()[0].props.onPress());
    assert.equal(returnAction().length, 0);
    assert.deepEqual(positions.get(lessonId), { messageId: null, offset: 0, atEnd: true });
    assert.equal(endScrolls.length, 2);
    assertDraft();

    await commitReply('Try one more example.', 1200);
    assert.deepEqual(endScrolls, [{ animated: false }, { animated: false }, { animated: false }]);
    assert.equal(returnAction().length, 0);
    assertDraft();

    await act(async () => scroll(56, 1200));
    await commitReply('Check the numerator next.', 1350);
    assert.equal(returnAction().length, 1);
    await act(async () => scroll(1050, 1350));
    assert.equal(returnAction().length, 0);
    assertDraft();
  } finally {
    await act(async () => tree.unmount());
  }
  assert.ok(writes.some(({ anchor }) => anchor?.atEnd));
  assert.ok(writes.every(({ draft: savedDraft }) => savedDraft === undefined));
});
