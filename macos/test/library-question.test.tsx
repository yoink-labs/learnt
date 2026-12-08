import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { LessonSnapshot, SearchResult } from '@learnt/protocol';
import App from '../src/App';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('Mac Library opens the second question from one tutor reply in the embedded classroom', async (t) => {
  const hostUrl = 'http://127.0.0.1:8765';
  const windowId = '746458a2-d772-4f60-8be0-cd28c619c1ca';
  const lessonId = 'python';
  const messageId = 'tutor-reply';
  const timestamp = '2026-12-07T12:00:00.000Z';
  const lesson = { id: lessonId, title: 'Python quiz', createdAt: timestamp, updatedAt: timestamp, latestSequence: 3 };
  const results: SearchResult[] = [
    { id: 'boolean', version: 1, title: 'Can a Boolean be changed in place?' },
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
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    switch (url.pathname) {
      case '/api/v1/auth/native': return Response.json({ token: 'fixture-session' });
      case '/api/v1/session': return Response.json({ demo: true });
      case '/api/v1/lessons': return Response.json({ lessons: [lesson] });
      case '/api/v1/library/packages': return Response.json({ packages: [] });
      case '/api/v1/study': return Response.json({ active: null });
      case '/api/v1/search': return Response.json({ query: url.searchParams.get('q'), filter: 'all', results });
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
  await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
  t.after(async () => { await act(async () => tree.unmount()); });
  await act(async () => tree.root.findByProps({ testID: 'open-search' }).props.onPress());
  await act(async () => tree.root.findByProps({ testID: 'search-input' }).props.onChangeText('Python'));
  await act(async () => { await delay(220); });

  const hits = tree.root.findAllByProps({ testID: 'search-hit' });
  assert.equal(hits.length, 2);
  const open = async (hit: (typeof hits)[number]) => {
    await act(async () => hit.props.onPress());
    const classroom = tree.root.findByType('LearntClassroom');
    assert.equal(classroom.parent?.props.accessibilityElementsHidden, false);
    assert.equal(classroom.props.request.lessonId, lessonId);
    assert.equal(classroom.props.request.windowId, windowId);
    return classroom.props.request.question;
  };
  assert.deepEqual(await open(hits[0]!), { questionId: 'boolean', questionVersion: 1 });

  await act(async () => tree.root.findByProps({ testID: 'open-search' }).props.onPress());
  await act(async () => tree.root.findByProps({ testID: 'search-input' }).props.onChangeText('Python'));
  await act(async () => { await delay(220); });
  assert.deepEqual(await open(tree.root.findAllByProps({ testID: 'search-hit' })[1]!), { questionId: 'single', questionVersion: 2 });
  assert.deepEqual(commands, []);
});
