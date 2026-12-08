import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React, { type ReactElement } from 'react';
import { Clipboard, Platform } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, DEFAULT_APPEARANCE, type AssessmentRun, type AssessmentVersion, type CardRevisit, type LessonSnapshot, type ReadingState, type ReadingUpdate, type SavedPractice } from '@learnt/protocol';
import { AssessmentView } from '../src/AssessmentView';
import { LessonView } from '../src/LessonView';
import { PracticeView } from '../src/PracticeView';
import { QuestionBankView } from '../src/QuestionBankView';
import { practiceShelf } from '../src/practiceStorage';
import { Prose } from '../src/markdown/Prose';
import { MathText } from '../src/math/MathText';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const inline = String.raw`\frac{ 1 }{2} + \text{\$3}`;
const block = '\n  x = 1 \\\\\n  y = x + 2\n';
const wideBlock = block.replace('y = x + 2', Array(40).fill('x').join(' + '));
const source = `Use $${inline}$ here.\n\n$$${block}$$`;

async function mount(t: TestContext, element: ReactElement) {
  const clipboard: string[] = [];
  t.mock.method(Clipboard, 'setString', (value: string) => clipboard.push(value));
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(element); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const buttons = () => tree.root.findAllByType('NativePressable')
    .filter((node) => node.props.accessibilityLabel === 'Copy LaTeX');
  return { tree, buttons, clipboard };
}

for (const [name, Renderer] of [['Markdown prose', Prose], ['plain math text', MathText]] as const) {
  test(`${name} copies the original inline and block LaTeX`, async (t) => {
    const { tree, buttons, clipboard } = await mount(t, <Renderer text={source} copy />);
    const [inlineButton, blockButton] = buttons();
    assert.equal(buttons().length, 2);
    assert.ok(inlineButton);
    assert.ok(blockButton);
    assert.equal(inlineButton.props.accessibilityRole, 'button');
    const viewport = tree.root.findByType('NativeScrollView');
    assert.equal(viewport.props.horizontal, true);
    assert.equal(viewport.findAllByType('NativePressable').length, 0);
    assert.ok(viewport.findByProps({ accessibilityLabel: block }).props.accessible);
    assert.equal(viewport.findAllByProps({ accessibilityLabel: inline }).length, 0);
    assert.ok(tree.root.findByProps({ accessibilityLabel: inline }).props.accessible);
    assert.deepEqual(clipboard, []);
    await act(async () => inlineButton.props.onPress());
    await act(async () => blockButton.props.onPress());
    assert.deepEqual(clipboard, [inline, block]);
    assert.deepEqual(buttons().map((button) => button.findByType('NativeText').children.join('')), ['Copied', 'Copied']);
  });
}

test('prose copy is opt-in and skips streaming, literal code, and equation fallbacks', async (t) => {
  const { tree, buttons, clipboard } = await mount(t, <Prose text={source} />);
  assert.equal(buttons().length, 0);
  await act(async () => tree.update(<Prose text={source} copy provisional />));
  assert.equal(buttons().length, 0);
  const fallback = '```tex\n$$z$$\n```\n\n`$x$` and $\\unknowncommand{x}$\n\n$unfinished';
  await act(async () => tree.update(<Prose text={fallback} copy />));
  assert.equal(buttons().length, 0);
  const text = tree.root.findAllByType('NativeText').map((node) => node.children.join('')).join('\n');
  assert.match(text, /Invalid equation/);
  assert.match(text, /Unclosed equation/);
  assert.deepEqual(clipboard, []);
});

test('a wide block keeps its copy action outside the horizontal viewport', async (t) => {
  const { tree, buttons, clipboard } = await mount(t, <Prose text={`$$${wideBlock}$$`} copy />);
  const viewport = tree.root.findByType('NativeScrollView');
  assert.equal(viewport.props.horizontal, true);
  assert.ok(viewport.findByProps({ accessibilityLabel: wideBlock }));
  assert.equal(viewport.findAllByType('NativePressable').length, 0);
  await act(async () => buttons()[0]!.props.onPress());
  assert.deepEqual(clipboard, [wideBlock]);
});

test('Mac Question Bank Revisit copies the frozen inline and block LaTeX without issuing a command', async (t) => {
  const stamp = '2026-12-07T12:00:00.000Z';
  const saved: CardRevisit = {
    card: { id: 'saved', lessonId: 'algebra', questionId: 'variables', questionVersion: 1, savedBy: 'learner',
      turnId: null, messageId: null, reason: null, note: null, sequence: 2, createdAt: stamp },
    lessonTitle: 'Variables',
    question: { id: 'variables', lessonId: 'algebra', version: 1, kind: 'numeric', prompt: source,
      criteria: { kind: 'numeric', tolerance: 0 }, author: 'tutor', turnId: null, createdAt: stamp,
      skill: { id: 'variables', label: 'Variables' }, hintCount: 0, topic: 'algebra', target: null },
    firstAttempt: null, attempts: 0, hints: 0, status: { status: 'unknown', attemptId: null, correctionId: null },
    correction: null, exchange: { turnId: null, messageId: null }, practice: [], canvasSequence: 1, objects: [], messages: [],
  };
  const first = { ...saved, card: { ...saved.card, id: 'first', questionId: 'first-question' },
    question: { ...saved.question, id: 'first-question', prompt: 'Find the next term.' } };
  const hostUrl = 'http://127.0.0.1:8000';
  const requests: [string, string][] = [];
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    requests.push([init?.method ?? 'GET', path]);
    switch (path) {
      case '/api/v1/bank': return Response.json({ cards: [first, saved] });
      case '/api/v1/lessons/algebra/cards/first': return Response.json(first);
      case '/api/v1/lessons/algebra/cards/saved': return Response.json(saved);
      default: throw new Error(`Unexpected request ${url}`);
    }
  } });
  const conn = {
    api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  const onOpenLesson = t.mock.fn();
  const { tree, buttons, clipboard } = await mount(t, <QuestionBankView conn={conn} onOpenLesson={onOpenLesson} />);
  const detail = () => tree.root.findByProps({ testID: 'card-detail' });
  assert.ok(detail().findByProps({ text: first.question.prompt }));
  assert.equal(buttons().length, 0);
  const savedRow = tree.root.findAllByProps({ testID: 'bank-card' })[1]!;
  await act(async () => savedRow.findByProps({ testID: 'revisit' }).props.onPress());

  const prompt = detail().findByProps({ text: saved.question.prompt });
  assert.deepEqual(buttons(), prompt.findAllByType('NativePressable'));
  assert.equal(buttons().length, 2);
  assert.deepEqual(clipboard, []);
  await act(async () => buttons()[0]!.props.onPress());
  assert.deepEqual(clipboard, [inline]);
  await act(async () => buttons()[1]!.props.onPress());
  assert.deepEqual(clipboard, [inline, block]);
  assert.deepEqual(buttons().map((button) => button.props.accessibilityValue), [{ text: 'Copied' }, { text: 'Copied' }]);
  assert.ok(detail().findByProps({ testID: 'detail-practice' }));
  assert.equal(onOpenLesson.mock.callCount(), 0);
  assert.deepEqual(requests, [
    ['GET', '/api/v1/bank'],
    ['GET', '/api/v1/lessons/algebra/cards/first'],
    ['GET', '/api/v1/lessons/algebra/cards/saved'],
  ]);
});

for (const state of ['active', 'finished'] as const) {
  test(`a Mac assessment ${state === 'active' ? 'round' : 'debrief'} copies the frozen prompt without issuing a command`, async (t) => {
    const questionnaire: AssessmentVersion = {
      id: 'algebra', version: 1, title: 'Algebra round', objective: 'Explain your approach.',
      format: 'independent', goalId: null, items: [{
        kind: 'text', prompt: source, skill: { id: 'algebra', label: 'Algebra' }, hintCount: 0, canReveal: false,
      }],
    };
    const run: AssessmentRun = {
      id: 'round', assessmentId: questionnaire.id, version: questionnaire.version, title: questionnaire.title,
      state, index: 0, revision: 1, completed: 0, skipped: 0, remaining: state === 'active' ? 1 : 0,
      readiness: null, skills: [], questionnaire,
      responses: [{ draft: null, state: 'pending', attempts: [], support: [], notes: [] }],
    };
    const hostUrl = 'http://127.0.0.1:8000';
    const commands: unknown[] = [];
    const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
      if (url === `${hostUrl}/api/v1/assessments/commands`) commands.push(init?.body);
      assert.equal(url, `${hostUrl}/api/v1/assessments/runs/${run.id}`);
      return Response.json(run);
    } });
    const conn = {
      api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
    };
    const target = { runId: run.id, index: 0 };
    const view = () => <AssessmentView conn={conn} target={target} onOpenLesson={() => {}} />;
    const { tree, buttons, clipboard } = await mount(t, view());
    const prompt = tree.root.findByProps({ text: source });
    assert.ok(prompt.findByProps({ accessibilityLabel: inline }).props.accessible);
    assert.ok(prompt.findByProps({ accessibilityLabel: block }).props.accessible);
    assert.equal(buttons().length, 2);
    assert.deepEqual(clipboard, []);
    for (const button of buttons()) await act(async () => button.props.onPress());
    assert.deepEqual(clipboard, [inline, block]);
    assert.deepEqual(commands, []);

    t.mock.property(Platform, 'OS', 'ios');
    await act(async () => tree.update(view()));
    assert.ok(tree.root.findByProps({ accessibilityLabel: block }));
    assert.equal(buttons().length, 0);
  });
}

test('a Mac opening reply offers equation copy alongside both earlier-lesson actions', async (t) => {
  const lessonId = 'opening';
  const stamp = '2026-12-07T12:00:00.000Z';
  const relatedLesson = { lessonId: 'earlier', lessonTitle: 'Fractions', messageId: 'prior-message' };
  const snapshot: LessonSnapshot = {
    schemaVersion: 1, latestSequence: 4, objects: [],
    lesson: { id: lessonId, title: 'Adding fractions', createdAt: stamp, updatedAt: stamp, latestSequence: 4 },
    turns: [{ id: 'first', lessonId, status: 'completed', learnerMessageId: 'question',
      adapter: 'demo', model: null, createdAt: stamp, completedAt: stamp }],
    messages: [
      { id: 'question', lessonId, turnId: 'first', author: 'learner', text: 'How do I add fractions?', createdAt: stamp },
      { id: 'reply', lessonId, turnId: 'first', author: 'tutor', text: source, relatedLesson, createdAt: stamp },
    ],
  };
  const reading: ReadingState = {
    lessonId, clientId: 'macos', draft: 'My next question', draftAt: 1, draftSelection: { start: 3, end: 7 },
    anchor: null, anchorAt: 0,
    openedAt: stamp, anchorFromOtherClient: false,
  };
  const hostUrl = 'http://127.0.0.1:8000';
  const opened: [string, string | undefined][] = [];
  const saved: ReadingUpdate[] = [];
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    switch (new URL(String(url)).pathname) {
      case '/api/v1/lessons/opening/snapshot': return Response.json(snapshot);
      case '/api/v1/lessons/opening/explorations':
        return Response.json({ origin: null, branches: [], suggestions: {}, pending: null });
      case '/api/v1/lessons/opening/reading':
        if (init?.method === 'PUT') saved.push(JSON.parse(String(init.body)) as ReadingUpdate);
        return Response.json(reading);
      default: throw new Error(`Unexpected request ${url}`);
    }
  } });
  const conn = {
    hostUrl, api,
    openSocket: () => ({ onopen: null, onmessage: null, onclose: null, send() {}, close() {} }),
    imageSource: () => { throw new Error('Unexpected image'); },
  };
  const { tree, clipboard } = await mount(t, <LessonView conn={conn} lessonId={lessonId} windowId="test-window" positions={new Map()}
    onOpen={(id, messageId) => opened.push([id, messageId])} onStudy={() => {}}
    colors={colors} scale={1} appearance={DEFAULT_APPEARANCE} settingsOpen={false} />);
  const reply = tree.root.findByProps({ testID: 'tutor-message' });
  const actions = reply.findAllByType('NativePressable');
  const copyButtons = actions.filter((node) => node.props.accessibilityLabel === 'Copy LaTeX');
  assert.equal(copyButtons.length, 2);
  for (const button of copyButtons) await act(async () => button.props.onPress());
  assert.deepEqual(clipboard, [inline, block]);
  const composer = tree.root.findByProps({ testID: 'composer' });
  assert.equal(composer.props.value, reading.draft);
  assert.deepEqual(composer.props.selection, reading.draftSelection);
  assert.deepEqual(opened, []);
  assert.deepEqual(saved, []);

  const earlier = actions.find((node) => node.findByType('NativeText').children.join('') === 'Earlier material · Fractions');
  const resume = actions.find((node) => node.findByType('NativeText').children.join('') === 'Resume lesson');
  assert.ok(earlier);
  assert.ok(resume);
  assert.equal(earlier.props.accessibilityRole, 'link');
  const scroller = tree.root.findAllByType('NativeScrollView').find((node) => typeof node.props.onContentSizeChange === 'function' && typeof node.props.onScroll === 'function');
  assert.ok(scroller);
  await act(async () => {
    scroller.props.onContentSizeChange(400, 900);
    scroller.props.onScroll({ nativeEvent: {
      contentOffset: { y: 20 }, layoutMeasurement: { height: 300 }, contentSize: { height: 900 },
    } });
    composer.props.onSelectionChange({ nativeEvent: { selection: { start: 4, end: 8 } } });
    await earlier.props.onPress();
    await resume.props.onPress();
    tree.update(null);
  });
  assert.deepEqual(opened, [['earlier', 'prior-message'], ['earlier', undefined]]);
  assert.deepEqual(saved.map(({ clientId, draft, draftSelection, anchor }) => [clientId, draft, draftSelection, anchor]), [
    ['macos_test-window', undefined, undefined, { messageId: null, offset: 20, atEnd: false }],
    ['macos', reading.draft, { start: 4, end: 8 }, undefined],
  ]);
});

test('copy feedback expires and resets immediately on source replacement', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { tree, buttons, clipboard } = await mount(t, <Prose text="$x$" copy />);
  const button = () => buttons()[0]!;
  await act(async () => button().props.onPress());
  assert.equal(button().props.accessibilityValue.text, 'Copied');
  await act(async () => tree.update(<Prose text="$y$" copy />));
  assert.equal(button().props.accessibilityValue, undefined);
  await act(async () => button().props.onPress());
  await act(async () => t.mock.timers.tick(2000));
  assert.equal(button().props.accessibilityValue, undefined);
  assert.deepEqual(clipboard, ['x', 'y']);
});

test('downloaded practice enables prompt and explanation copy only on Mac', async (t) => {
  const packs: SavedPractice[] = [{
    download: { id: 'pack', goal: 'Algebra', fingerprint: 'local', assets: {}, questions: [{
      cardId: 'card', version: 1, lesson: 'Variables', skill: 'Solve', suggested: true,
      kind: 'numeric', prompt: `Use $${inline}$`, explanation: `$$${block}$$`, assets: [], objects: [],
      criteria: { kind: 'numeric', value: 1, tolerance: 0 },
    }] },
    progress: { card: { revealed: true } },
  }];
  t.mock.method(practiceShelf, 'snapshot', () => packs);
  t.mock.method(practiceShelf, 'load', async () => {});
  const { tree, clipboard, buttons } = await mount(t, <PracticeView onClose={() => {}} />);
  const open = tree.root.findAllByType('NativePressable').find((button) =>
    button.findAllByType('NativeText').some((label) => label.children.join('') === 'Open practice'));
  assert.ok(open);
  await act(async () => open.props.onPress());
  for (const button of buttons()) await act(async () => button.props.onPress());
  assert.deepEqual(clipboard, [inline, block]);
  // The phone resolves a different Expression. Verify its shared caller leaves copy disabled.
  t.mock.property(Platform, 'OS', 'ios');
  await act(async () => tree.update(<PracticeView onClose={() => {}} />));
  assert.ok(tree.root.findByProps({ accessibilityLabel: block }));
  assert.equal(buttons().length, 0);
});
