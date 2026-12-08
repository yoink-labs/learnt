import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, OPEN_TEXT_PRACTICE_V1, type PracticeDownload, type PracticeUpload, type SavedPractice } from '@learnt/protocol';
import { PracticeHistory } from '../src/PracticeHistory';
import { PracticeView } from '../src/PracticeView';
import { NativeModules } from './notebook-native';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('Mac inserts a fraction offline and uploads the exact saved LaTeX once after remount', async (t) => {
  const cardId = 'fraction';
  const download: PracticeDownload = {
    id: 'fractions-download', goal: 'Fractions', fingerprint: 'library', assets: {},
    questions: [{ cardId, version: 2, prompt: 'Write three quarters as a fraction.', skill: 'Fractions', lesson: 'Fraction bars',
      suggested: true, kind: 'numeric', criteria: { kind: 'numeric', value: 0.75, tolerance: 0 },
      objects: [], assets: [], explanation: null }],
  };
  let storage = JSON.stringify([{ download, progress: {} }] satisfies SavedPractice[]);
  let reads = 0;
  Object.assign(NativeModules.LearntLaunch, {
    readPractice: async () => { reads++; return storage; },
    writePractice: async (json: string, expected: string | null) => {
      if (storage !== expected) return false;
      storage = json;
      return true;
    },
  });
  const uploads: PracticeUpload[] = [];
  let online = false;
  const api = createHostApi({ baseUrl: 'http://127.0.0.1:8765', fetch: async (input, init) => {
    if (!online) throw new Error('Fixture disconnected');
    switch (new URL(String(input)).pathname) {
      case '/api/v1/session': return Response.json({ fingerprint: download.fingerprint });
      case '/api/v1/study': return Response.json({ goals: [] });
      case '/api/v1/practice/attempts': {
        const upload: PracticeUpload = JSON.parse(String(init?.body));
        uploads.push(upload);
        return Response.json({ attemptId: upload.attemptId });
      }
      default: throw new Error(`Unexpected request ${input}`);
    }
  } });

  let tree: ReactTestRenderer | undefined;
  const mount = async () => { await act(async () => { tree = create(<PracticeView api={api} onClose={() => {}} />); }); };
  const unmount = async () => { await act(async () => { tree?.unmount(); tree = undefined; }); };
  t.after(unmount);
  const button = (label: string) => tree!.root.findAllByType('NativePressable').find((node) =>
    (node.props.accessibilityLabel ?? node.findByType('NativeText').children.join('')) === label);
  const input = (label: string) => tree!.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label)!;
  const visible = (label: string) => tree!.root.findAllByType('NativeText').some((node) => node.children.join('') === label);
  const press = async (label: string) => {
    const control = button(label);
    assert.ok(control, label);
    assert.ok(!control.props.disabled, label);
    await act(async () => control.props.onPress());
  };
  const source = String.raw`\frac{3}{4}`;

  await mount();
  assert.ok(visible('Mac unreachable. Answers stay on this device.'));
  await press('Open practice');
  await press('Equation editor');
  assert.equal(input('Your answer').props.editable, false);
  assert.equal(button('Save answer')?.props.disabled, true);
  await press('Fraction');
  assert.equal(input('LaTeX').props.value, String.raw`\frac{a}{b}`);
  await act(async () => input('LaTeX').props.onChangeText(source));
  await press('Use equation');
  assert.equal(input('Your answer').props.value, source);
  await press('Equation editor');
  assert.equal(input('LaTeX').props.value, source);
  await act(async () => input('LaTeX').props.onChangeText('0.5'));
  await press('Cancel equation');
  assert.equal(input('Your answer').props.value, source);
  await press('Save answer');
  const [pack] = JSON.parse(storage) as SavedPractice[];
  const saved = pack?.progress[cardId]?.upload;
  assert.deepEqual(saved?.answer, { text: source });

  const readsBeforeRemount = reads;
  await unmount();
  await mount();
  assert.ok(reads > readsBeforeRemount);
  assert.ok(visible('Mac unreachable. Answers stay on this device.'));
  await press('Open practice');
  assert.equal(input('Your answer').props.value, source);
  assert.equal(input('Your answer').props.editable, false);
  assert.equal(button('Equation editor'), undefined);
  assert.equal(uploads.length, 0);

  await press('Finish practice');
  assert.ok(visible('Practice complete. Answers are waiting to sync.'));
  await press('All downloads');
  online = true;
  await press('Sync answers');
  assert.ok(visible('0 answers pending upload'));
  await unmount();
  await mount();
  await press('Review');
  assert.ok(visible('Practice complete. All answers synced.'));
  assert.deepEqual(uploads, [saved]);
});

test('Mac downloads a frozen written question, retries its receipts, and reopens saved feedback in lesson history', async (t) => {
  const prompt = 'Explain **stable keys**.';
  const answer = '  Keep the original key.\n\n    Use it again. ';
  const feedback = '**Good reasoning.**\n\n- Explain why it works.';
  const card = { cardId: 'card', version: 2, prompt, skill: 'Safe retries', lesson: 'Reliability', suggested: true };
  const download: PracticeDownload = {
    id: 'download', goal: 'Retries', fingerprint: 'library', assets: {},
    questions: [{ ...card, kind: 'open_text', criteria: { kind: 'open_text' }, objects: [], assets: [], explanation: null }],
  };
  let storage: string | null = null;
  Object.assign(NativeModules.LearntLaunch, {
    readPractice: async () => storage,
    writePractice: async (json: string, expected: string | null) => {
      if (storage !== expected) return false;
      storage = json;
      return true;
    },
  });
  const uploads: PracticeUpload[] = [];
  const feedbackRequests: { id: string; downloadId: string }[] = [];
  let online = true;
  let fingerprint = 'library';
  let savedFeedback = '';
  let frozenReads = 0;
  const api = createHostApi({ baseUrl: 'http://127.0.0.1:8765', fetch: async (input, init) => {
    if (!online) throw new Error('Offline');
    const url = new URL(String(input));
    const body = init?.body && JSON.parse(String(init.body));
    switch (url.pathname) {
      case '/api/v1/session': return Response.json({ fingerprint });
      case '/api/v1/study': return Response.json({ goals: [] });
      case '/api/v1/practice':
        assert.equal(url.searchParams.get('capability'), OPEN_TEXT_PRACTICE_V1);
        assert.equal(url.searchParams.get('singleChoice'), '1');
        assert.equal(url.searchParams.get('goal'), 'Retries');
        return Response.json({ goal: download.goal, cards: [card] });
      case '/api/v1/practice/downloads':
        assert.deepEqual(body, { goal: download.goal, cards: [{ cardId: card.cardId, version: 2 }], capability: OPEN_TEXT_PRACTICE_V1, singleChoice: true });
        return Response.json(download);
      case '/api/v1/practice/attempts':
        uploads.push(body);
        if (uploads.length === 1) throw new Error('Lost upload response');
        return Response.json({ attemptId: body.attemptId });
      case '/api/v1/lessons/lesson/questions':
        assert.equal(storage, '[]');
        return Response.json({ questions: [{ question: { version: 3, prompt: 'Revised prompt' }, attempts: [{
          id: uploads[0]!.attemptId, number: 1, questionVersion: 2, answer,
          offline: { downloadId: download.id, feedback: savedFeedback },
        }, { id: 'other', questionVersion: 3, answer: 'Another answer' }] }] });
    }
    if (url.pathname === `/api/v1/practice/attempts/${uploads[0]?.attemptId}/feedback`) {
      feedbackRequests.push({ id: uploads[0]!.attemptId, downloadId: body.downloadId });
      savedFeedback = feedback;
      if (feedbackRequests.length === 1) throw new Error('Lost feedback response');
      return Response.json({ attemptId: uploads[0]!.attemptId, feedback: savedFeedback });
    }
    if (url.pathname === `/api/v1/lessons/lesson/attempts/${uploads[0]?.attemptId}`) {
      frozenReads++;
      return Response.json({ question: { version: 2, prompt } });
    }
    throw new Error(`Unexpected request ${url.pathname}`);
  } });
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<PracticeView api={api} onClose={() => {}} />); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const button = (label: string) => tree.root.findAllByType('NativePressable').find((node) =>
    node.findAllByType('NativeText').some((child) => child.children.join('') === label));
  const press = async (label: string) => {
    const control = button(label);
    assert.ok(control, label);
    assert.ok(!control.props.disabled, label);
    await act(async () => control.props.onPress());
  };
  const input = (label: string) => tree.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label)!;
  const visible = (label: string) => tree.root.findAllByType('NativeText').some((node) => node.children.join('') === label);
  const renderedFeedback = () => {
    const bold = tree.root.findAllByType('NativeText').find((node) => node.children.join('') === 'Good reasoning.');
    const style = bold?.props.style.flat(Infinity).reduce((combined: object, entry: object) => ({ ...combined, ...entry }), {});
    assert.equal(style?.fontWeight, '700');
    assert.ok(visible('Explain why it works.'));
  };
  await act(async () => input('Practice goal').props.onChangeText('Retries'));
  await press('Prepare questions');
  await press('Download selected questions');
  assert.equal(input('Your answer').props.multiline, true);
  await act(async () => input('Your answer').props.onChangeText(answer));
  await press('Save answer');
  online = false;
  await press('Finish practice');
  assert.ok(visible(answer));
  assert.ok(visible('Practice complete. Answers are waiting to sync.'));
  assert.equal(button('Get tutor feedback'), undefined);
  assert.equal(uploads.length, 0);

  online = true;
  await press('All downloads');
  await press('Sync answers');
  await press('Sync answers');
  assert.deepEqual(uploads[0], uploads[1]);
  assert.deepEqual(uploads[0]?.answer, { text: answer });
  assert.equal(uploads[0]?.questionVersion, 2);
  await press('Review');

  fingerprint = 'other-library';
  await press('Get tutor feedback');
  assert.ok(visible('Reconnect to the Mac for this download to get feedback.'));
  assert.equal(feedbackRequests.length, 0);
  fingerprint = 'library';
  await press('Get tutor feedback');
  assert.equal(visible('Tutor feedback'), false);
  await press('Get tutor feedback');
  assert.deepEqual(feedbackRequests, Array(2).fill({ id: uploads[0]!.attemptId, downloadId: download.id }));
  renderedFeedback();

  await press('All downloads');
  await press('Review');
  renderedFeedback();
  await press('All downloads');
  await press('Remove');
  assert.equal(storage, '[]');

  await act(async () => tree.update(<PracticeHistory api={api} lessonId="lesson" sequence={4} textStyle={{}} labelStyle={{}} />));
  await press('Downloaded practice history');
  assert.equal(frozenReads, 1);
  assert.ok(visible('Version 2 · Attempt 1'));
  assert.ok(visible(answer));
  assert.ok(visible('stable keys'));
  assert.equal(visible('Revised prompt'), false);
  assert.equal(visible('Another answer'), false);
  renderedFeedback();
});

test('Mac saves a downloaded choice offline, locks it across remount, and syncs it once at the frozen version', async (t) => {
  const card = { cardId: 'dictionary', version: 2, prompt: 'Which Python type maps keys to values?',
    skill: 'Python collections', lesson: 'Working with data', suggested: true };
  const explanation = 'A dictionary maps each key to a value.';
  const download: PracticeDownload = {
    id: 'collections-download', goal: 'Python collections', fingerprint: 'library', assets: {},
    questions: [{ ...card, kind: 'single_choice', explanation, objects: [], assets: [],
      criteria: { kind: 'single_choice', options: ['Dictionary', 'List', 'Tuple'], key: [0] } }],
  };
  let storage: string | null = null;
  Object.assign(NativeModules.LearntLaunch, {
    readPractice: async () => storage,
    writePractice: async (json: string, expected: string | null) => {
      if (storage !== expected) return false;
      storage = json;
      return true;
    },
  });
  const uploads: PracticeUpload[] = [];
  let online = true;
  let currentVersion = card.version;
  let onlineSessions = 0;
  const api = createHostApi({ baseUrl: 'http://127.0.0.1:8765', fetch: async (input, init) => {
    if (!online) throw new Error('Fixture disconnected');
    const url = new URL(String(input));
    switch (url.pathname) {
      case '/api/v1/session':
        onlineSessions++;
        return Response.json({ fingerprint: download.fingerprint });
      case '/api/v1/study': return Response.json({ goals: [] });
      case '/api/v1/practice':
        assert.equal(url.searchParams.get('singleChoice'), '1');
        return Response.json({ goal: download.goal, cards: [{ ...card, version: currentVersion }] });
      case '/api/v1/practice/downloads':
        assert.deepEqual(JSON.parse(String(init?.body)), {
          goal: download.goal, cards: [{ cardId: card.cardId, version: currentVersion }],
          capability: OPEN_TEXT_PRACTICE_V1, singleChoice: true,
        });
        return Response.json(download);
      case '/api/v1/practice/attempts': {
        const upload: PracticeUpload = JSON.parse(String(init?.body));
        uploads.push(upload);
        return Response.json({ attemptId: upload.attemptId });
      }
      default: throw new Error(`Unexpected request ${url.pathname}`);
    }
  } });

  let tree: ReactTestRenderer | undefined;
  const mount = async () => { await act(async () => { tree = create(<PracticeView api={api} onClose={() => {}} />); }); };
  const unmount = async () => { await act(async () => { tree?.unmount(); tree = undefined; }); };
  t.after(unmount);
  const controls = () => tree!.root.findAllByType('NativePressable');
  const labelOf = (node: ReactTestRenderer['root']) => node.findAllByType('NativeText').map((child) => child.children.join(''));
  const button = (label: string) => controls().find((node) => node.props.accessibilityRole === 'button' && labelOf(node).includes(label));
  const radio = (label: string) => controls().find((node) => node.props.accessibilityRole === 'radio' && labelOf(node).includes(label));
  const press = async (control: ReturnType<typeof button>) => {
    assert.ok(control);
    assert.equal(Boolean(control.props.disabled), false);
    await act(async () => control.props.onPress());
  };
  const visible = (label: string) => tree!.root.findAllByType('NativeText').some((node) => node.children.join('') === label);
  const saved = () => JSON.parse(storage!)[0].progress[card.cardId].upload;

  await mount();
  const goal = tree!.root.findByType('NativeTextInput');
  await act(async () => goal.props.onChangeText(download.goal));
  await press(button('Prepare questions'));
  await press(button('Download selected questions'));
  assert.ok(visible(card.prompt));
  currentVersion++;
  online = false;
  await unmount();
  await mount();
  assert.ok(visible('Mac unreachable. Answers stay on this device.'));
  await press(button('Open practice'));
  assert.equal(button('Save answer')?.props.disabled, true);
  assert.equal(visible(explanation), false);
  await press(radio('List'));
  await press(radio('Dictionary'));
  assert.equal(radio('List')?.props.accessibilityState.checked, false);
  await press(button('Save answer'));
  const upload = saved();
  assert.deepEqual(upload.answer, { choices: [0] });
  assert.equal(upload.revealOrder, 'never');
  assert.equal(visible(explanation), false);
  await press(button('Reveal explanation'));
  assert.ok(visible(explanation));
  assert.deepEqual(saved(), { ...upload, revealOrder: 'after' });

  await unmount();
  await mount();
  assert.ok(visible('Mac unreachable. Answers stay on this device.'));
  await press(button('Open practice'));
  assert.deepEqual(radio('Dictionary')?.props.accessibilityState, { checked: true, disabled: true });
  assert.deepEqual(radio('List')?.props.accessibilityState, { checked: false, disabled: true });
  assert.deepEqual(radio('Tuple')?.props.accessibilityState, { checked: false, disabled: true });
  assert.equal(button('Save answer'), undefined);
  assert.ok(visible(explanation));
  assert.ok(visible('Answer saved on this device. Explanation opened after answering.'));
  await press(button('Finish practice'));
  assert.ok(visible('Practice complete. Answers are waiting to sync.'));
  assert.equal(uploads.length, 0);

  await press(button('All downloads'));
  online = true;
  await press(button('Sync answers'));
  assert.ok(visible('0 answers pending upload'));
  const sessionsAfterSync = onlineSessions;
  await unmount();
  await mount();
  assert.ok(onlineSessions > sessionsAfterSync);
  await press(button('Review'));
  assert.ok(visible('Practice complete. All answers synced.'));
  assert.ok(visible('Dictionary'));
  assert.deepEqual(uploads, [{
    attemptId: upload.attemptId, downloadId: download.id, cardId: card.cardId,
    questionVersion: card.version, answer: { choices: [0] }, revealOrder: 'after', answeredAt: upload.answeredAt,
  }]);
});
