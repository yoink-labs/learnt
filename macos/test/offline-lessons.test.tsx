import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { connect } from '../src/host';
import { OfflineLessons } from '../src/OfflineLessons';
import { PACKAGED_LIBRARY, recentLessons } from '../src/recentLessonStorage';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('reopens a persisted Mac lesson with its image and distinguishes missing or different-library lessons', async () => {
  const original = 'original-library';
  await recentLessons.bind(PACKAGED_LIBRARY, original);
  const image = 'data:image/png;base64,aW1hZ2U=';
  await recentLessons.save(PACKAGED_LIBRARY, {
    library: original, reading: null, assets: { photo: image }, visitedAt: Date.now(),
    snapshot: {
      schemaVersion: 1, latestSequence: 1, turns: [], objects: [],
      lesson: { id: 'saved', title: 'Cached transcript', createdAt: '', updatedAt: '', latestSequence: 1 },
      messages: [{
        id: 'message', lessonId: 'saved', turnId: 'turn', author: 'learner', text: 'Read this during an outage',
        attachments: [{ hash: 'photo', name: 'Field notes', source: 'mac' }], createdAt: '',
      }],
    },
  });

  const props = { slot: PACKAGED_LIBRARY, colors, scale: 1, openLesson() {}, openPractice() {}, openSettings() {} };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<OfflineLessons {...props} lessonId="saved" />); });
  const has = (text: string) => tree.root.findAllByType('NativeText').some((item) => item.children.join('') === text);
  assert.ok(has('Offline · Saved lesson'));
  assert.ok(has('Cached transcript'));
  assert.equal(tree.root.findByType('NativeImage').props.source.uri, image);

  await act(async () => tree.update(<OfflineLessons {...props} lessonId="uncached" />));
  assert.ok(has('Lesson unavailable offline'));
  assert.equal(tree.root.findAllByType('NativeImage').length, 0);

  await act(async () => tree.update(<OfflineLessons {...props} fingerprint="restored-library" lessonId="saved" />));
  assert.ok(has('Lesson unavailable offline'));
  assert.ok(!has('Cached transcript'));
  await act(async () => tree.unmount());
});

test('a denied packaged launch clears the shelf before a later cold offline launch', async (t) => {
  await recentLessons.bind(PACKAGED_LIBRARY, 'old-library');
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 403 }));
  await assert.rejects(connect('http://localhost:8765', true), { status: 403 });
  assert.equal(await recentLessons.captureState(PACKAGED_LIBRARY, 'old-library', 'saved'), undefined);
});
