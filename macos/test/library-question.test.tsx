import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { LessonSnapshot, SearchResult } from '@learnt/protocol';
import App from '../src/App';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('Mac Library opens the exact question and Back restores the filtered search position', async (t) => {
  const hostUrl = 'http://127.0.0.1:8765';
  const windowId = '746458a2-d772-4f60-8be0-cd28c619c1ca';
  const lessonId = 'python';
  const messageId = 'tutor-reply';
  const timestamp = '2026-12-07T12:00:00.000Z';
  const lesson = { id: lessonId, title: 'Python quiz', createdAt: timestamp, updatedAt: timestamp, latestSequence: 3 };
  const results: SearchResult[] = [
    { id: 'boolean', version: 1, title: 'Can a Boolean be changed in place?' },
    ...Array.from({ length: 10 }, (_, index) => ({
      id: `practice-${index}`, version: 1, title: `Python practice question ${index + 1}`,
    })),
    { id: 'single', version: 2, title: 'Which Python type maps each key to a value?' },
  ].map(({ id, version, title }) => ({
    key: `question:${id}`, kind: 'question', title, snippet: title, lessonId, lessonTitle: lesson.title,
    location: { kind: 'question', lessonId, messageId, questionId: id, version },
  }));
  const snapshot: LessonSnapshot = {
    schemaVersion: 1, latestSequence: 3, lesson, objects: [], turns: [],
    messages: [{ id: messageId, lessonId, turnId: 'turn', author: 'tutor', text: 'Try both questions.', createdAt: timestamp }],
  };
  const commands: unknown[] = [];
  const searches: { query: string | null; filter: string | null }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    switch (url.pathname) {
      case '/api/v1/auth/native': return Response.json({ token: 'fixture-session' });
      case '/api/v1/session': return Response.json({ demo: true });
      case '/api/v1/lessons': return Response.json({ lessons: [lesson] });
      case '/api/v1/library/packages': return Response.json({ packages: [] });
      case '/api/v1/study': return Response.json({ active: null });
      case '/api/v1/search': {
        const search = { query: url.searchParams.get('q'), filter: url.searchParams.get('filter') ?? 'all' };
        searches.push(search);
        return Response.json({ ...search, results });
      }
      case '/api/v1/lessons/python/snapshot': return Response.json(snapshot);
      case '/api/v1/lessons/python/reading': return Response.json({ draft: '', draftAt: 0, anchor: null, anchorAt: 0 });
      case '/api/v1/lessons/python/explorations': return Response.json({ origin: null, branches: [], suggestions: {}, pending: null });
      case '/api/v1/lessons/python/commands':
        commands.push(init?.body);
        throw new Error('Opening a question must not send a lesson command');
      default: throw new Error(`Unexpected request ${url.pathname}`);
    }
  });
  t.mock.method(globalThis, 'WebSocket', function () {
    return { send() {}, close() {} };
  });

  let tree!: ReactTestRenderer;
  const restoredOffsets: { y: number; animated: boolean }[] = [];
  await act(async () => {
    tree = create(<App hostUrl={hostUrl} windowId={windowId} />, {
      createNodeMock: (element) => element.props.testID === 'search-results' ? {
        scrollTo: (offset: { y: number; animated: boolean }) => restoredOffsets.push(offset),
      } : { scrollTo() {}, scrollToEnd() {} },
    });
  });
  t.after(async () => { await act(async () => tree.unmount()); });

  const find = (id: string) => tree.root.findByProps({ testID: id });
  const hits = () => tree.root.findAllByProps({ testID: 'search-hit' });
  const open = async (index: number) => {
    await act(async () => hits()[index]!.props.onPress());
    const classroom = tree.root.findByType('LearntClassroom');
    assert.equal(classroom.parent?.props.accessibilityElementsHidden, false);
    assert.equal(classroom.props.request.lessonId, lessonId);
    assert.equal(classroom.props.request.windowId, windowId);
    return classroom.props.request.question;
  };

  await act(async () => find('open-search').props.onPress());
  await act(async () => find('search-input').props.onChangeText('Python'));
  await act(async () => { await delay(220); });
  assert.equal(hits().length, results.length);
  assert.deepEqual(await open(0), { questionId: 'boolean', questionVersion: 1 });

  await act(async () => find('open-search').props.onPress());
  assert.equal(find('search-input').props.value, '', 'The sidebar opens a fresh search');
  const query = ' Python ';
  await act(async () => {
    find('search-input').props.onChangeText(query);
    find('search-filter-lessons').props.onPress();
  });
  await act(async () => { await delay(220); });
  const scrollTop = 640;
  await act(async () => find('search-results').props.onScroll({ nativeEvent: { contentOffset: { y: scrollTop } } }));
  const labels = hits().map((row) => row.props.accessibilityLabel);
  assert.deepEqual(await open(results.length - 1), { questionId: 'single', questionVersion: 2 });

  await act(async () => find('back-to-search').props.onPress());
  assert.equal(find('search-input').props.value, query);
  assert.equal(find('search-filter-lessons').props.accessibilityState.selected, true);
  assert.deepEqual(hits().map((row) => row.props.accessibilityLabel), labels);
  assert.deepEqual(hits().filter((row) => row.props.accessibilityState.selected).map((row) => row.props.accessibilityLabel),
    [labels.at(-1)]);
  await act(async () => find('search-results').props.onContentSizeChange(500, 1000));
  assert.deepEqual(restoredOffsets, [{ y: scrollTop, animated: false }]);
  await act(async () => { await delay(220); });
  assert.deepEqual(searches, [{ query: 'Python', filter: 'all' }, { query: 'Python', filter: 'lessons' }]);
  assert.deepEqual(commands, []);
});
