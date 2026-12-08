import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, type StudyTimeUpdate } from '@learnt/protocol';
import { StudyTimer, useStudyTimer } from '../src/StudyTimer';
import { colors } from '../src/theme';
import { NativeModules, nativeEvent } from './notebook-native';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('Mac study time follows the focused lesson window and preserves a manual pause', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: Date.UTC(2026, 11, 8) });
  const lessons = ['first', 'second'].map(() => ({
    activeMs: 0, manualPaused: false,
  }));
  // The host grants a single recording slot across the library.
  let lease: { client: string; at: number } | null = null;
  const api = createHostApi({ baseUrl: 'http://127.0.0.1:8000', fetch: async (url, init) => {
    const route = /^\/api\/v1\/lessons\/(first|second)\/study-time$/.exec(new URL(String(url)).pathname);
    assert.ok(route);
    assert.equal(init?.method, 'PUT');
    const lesson = lessons[route[1] === 'first' ? 0 : 1]!;
    const { kind, client } = JSON.parse(String(init?.body)) as StudyTimeUpdate;
    const now = Date.now();
    if (lease?.client === client) {
      lesson.activeMs += now - lease.at;
      lease = kind === 'stop' || kind === 'pause' ? null : { client, at: now };
    }
    if (kind === 'pause' || kind === 'resume') lesson.manualPaused = kind === 'pause';
    if (!lease && (kind === 'resume' || (kind === 'pulse' && !lesson.manualPaused))) {
      lease = { client, at: now };
    }
    return Response.json({
      activeMs: lesson.activeMs, manualPaused: lesson.manualPaused, recording: lease?.client === client,
      focusLossSeconds: 3, revision: 0, goalId: null,
    });
  } });
  t.mock.method(NativeModules.LearntLaunch, 'isWindowFocused', async (id: string) => id === 'window-first');

  function LessonWindowFixture({ lessonId }: { lessonId: string }) {
    const timer = useStudyTimer(api, lessonId, true, `window-${lessonId}`);
    return <StudyTimer {...timer} colors={colors} scale={1} />;
  }
  let first!: ReactTestRenderer;
  let second!: ReactTestRenderer;
  await act(async () => {
    first = create(<LessonWindowFixture lessonId="first" />);
    second = create(<LessonWindowFixture lessonId="second" />);
  });
  t.after(async () => {
    await act(async () => {
      first.unmount();
      second.unmount();
    });
  });
  const tick = (ms: number) => act(async () => t.mock.timers.tick(ms));
  const totals = () => lessons.map((lesson) => lesson.activeMs);
  const readout = (view: ReactTestRenderer) => view.root.findAllByType('NativeText').map((node) => node.children.join(''));
  const switchTo = (from: string, to: string) => act(async () => {
    nativeEvent('LearntWindowFocus', { windowId: `window-${from}`, focused: false });
    nativeEvent('LearntWindowFocus', { windowId: `window-${to}`, focused: true });
  });
  const press = (view: ReactTestRenderer, label: string) => act(async () => {
    const control = view.root.findAllByType('NativePressable').find((node) =>
      node.findAllByType('NativeText').some((text) => text.children.join('') === label));
    assert.ok(control);
    assert.equal(control.props.disabled, false);
    control.props.onPress();
  });

  assert.ok(readout(first).includes('Active study'));
  assert.ok(readout(second).includes('Out of focus'));
  await tick(5_000);
  assert.deepEqual(totals(), [5_000, 0]);

  await switchTo('first', 'second');
  await tick(2_999);
  assert.deepEqual(totals(), [5_000, 0]);
  await tick(1);
  assert.deepEqual(totals(), [8_000, 0]);
  await tick(2_000);
  await tick(5_000);
  assert.deepEqual(totals(), [8_000, 5_000]);
  assert.ok(readout(first).includes('Out of focus'));
  assert.ok(readout(second).includes('Active study'));

  await switchTo('second', 'first');
  await tick(3_000);
  await tick(2_000);
  await tick(5_000);
  assert.deepEqual(totals(), [13_000, 8_000]);
  assert.ok(readout(first).includes('Active study'));

  await press(first, 'Pause timer');
  await switchTo('first', 'second');
  await tick(3_000);
  await tick(2_000);
  await tick(5_000);
  assert.deepEqual(totals(), [13_000, 18_000]);
  await switchTo('second', 'first');
  await tick(3_000);
  await tick(2_000);
  await tick(5_000);
  assert.deepEqual(totals(), [13_000, 21_000]);
  assert.ok(readout(first).includes('Manually paused'));

  await press(first, 'Resume timer');
  await tick(5_000);
  assert.deepEqual(totals(), [18_000, 21_000]);
  assert.ok(readout(first).includes('Active study'));
});
