import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, type AssessmentCommand, type AssessmentRun, type AssessmentVersion, type CanvasObject } from '@learnt/protocol';
import { AssessmentView } from '../src/AssessmentView';
import type { HostConnection } from '../src/host';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

for (const [format, timing] of [
  ['pair', 'during the question or in the debrief'],
  ['independent', 'in the debrief'],
] as const) {
  test(`previews frozen geometry and per-question help in ${format} mode`, async (t) => {
    const hostUrl = 'http://127.0.0.1:8000';
    const timestamp = '2026-01-01T00:00:00.000Z';
    const ring: CanvasObject = {
      id: 'ring-a', lessonId: 'source', kind: 'ring', revision: 2, deleted: false,
      author: 'tutor', createdBy: 'tutor', createdAt: timestamp, updatedAt: timestamp,
      x: -40, y: 60, width: 80, height: 80, text: 'Station A',
    };
    const privateFields = { hints: ['PRIVATE_HINT'], solution: 'PRIVATE_SOLUTION', key: ['PRIVATE_KEY'] };
    const questionnaire: AssessmentVersion = {
      id: 'assessment', version: 3, title: 'Navigation round', objective: 'Review distance rings.', format, goalId: null,
      items: [
        { kind: 'text', prompt: 'Explain your approach.', skill: { id: 'reasoning', label: 'Reasoning' }, hintCount: 0, canReveal: false },
        {
          kind: 'diagram', prompt: 'Where do the rings intersect?', skill: { id: 'rings', label: 'Distance rings' },
          diagram: { sequence: 14, objects: [ring, { ...ring, id: 'ring-b', x: 60, y: 80, width: 60, height: 60,
            text: 'Station B' }, { ...ring, id: 'deleted', deleted: true, text: 'Deleted station' }] },
          hintCount: 1, canReveal: true, ...privateFields,
        },
      ],
    };
    const run: AssessmentRun = {
      id: 'round', assessmentId: questionnaire.id, version: questionnaire.version,
      title: questionnaire.title, state: 'active', index: 0, revision: 1,
      completed: 0, skipped: 0, remaining: 2, readiness: null, skills: [], questionnaire,
      responses: questionnaire.items.map(() => ({ draft: null, state: 'pending', attempts: [], support: [], notes: [] })),
    };
    const commands: Omit<AssessmentCommand, 'commandId'>[] = [];
    const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
      if (url === `${hostUrl}/api/v1/assessments`) return Response.json({ questionnaires: [questionnaire], runs: [] });
      if (url === `${hostUrl}/api/v1/assessments/runs/round`) return Response.json(run);
      assert.equal(url, `${hostUrl}/api/v1/assessments/commands`);
      const { commandId, ...command } = JSON.parse(String(init?.body)) as AssessmentCommand;
      assert.ok(commandId);
      commands.push(command);
      if (command.kind === 'act') {
        if (command.action.kind === 'skip') run.index = 1;
        else if (command.action.kind === 'finish') run.state = 'finished';
        else {
          assert.equal(command.action.kind, 'hint');
          assert.equal(run.state, 'finished');
          run.responses[command.action.index]!.support.push({ kind: 'hint', text: privateFields.hints[0]! });
        }
        run.revision++;
      }
      return Response.json({ kind: 'run', id: run.id, revision: run.revision });
    } });
    const conn: HostConnection = {
      api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
    };
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<AssessmentView conn={conn} target={null} onOpenLesson={() => {}} />); });
    t.after(async () => { await act(async () => tree.unmount()); });
    await act(async () => tree.root.findByType('NativePressable').props.onPress());

    const withoutHelp = tree.root.findByProps({ testID: 'assessment-preview-question-1' });
    const withDiagram = tree.root.findByProps({ testID: 'assessment-preview-question-2' });
    await act(async () => withDiagram.props.onLayout({ nativeEvent: { layout: { width: 232 } } }));
    const text = (node: typeof withDiagram) => node.findAllByType('NativeText').flatMap((entry) => {
      const content = entry.children.filter((child) => typeof child === 'string').join('');
      return content ? [content] : [];
    });
    assert.deepEqual(text(withDiagram), [
      '2.', 'Where do the rings intersect?', 'Canvas revision 14', 'Station A', 'Station B',
      `1 hint ${timing}`, `Solution reveal ${timing}`,
    ]);
    const diagram = withDiagram.findByProps({ testID: 'frozen-diagram' });
    assert.equal(diagram.props.accessibilityLabel, 'Frozen assessment diagram');
    assert.deepEqual(diagram.findAllByType('NativeView').slice(1).map((node) => node.props.style[1]), [
      { left: 36, top: 36, width: 80, height: 80, borderRadius: 40 },
      { left: 136, top: 56, width: 60, height: 60, borderRadius: 30 },
    ]);
    assert.deepEqual(text(withoutHelp), ['1.', 'Explain your approach.', 'No hints', 'No solution to reveal']);
    assert.equal(withoutHelp.findAllByProps({ testID: 'frozen-diagram' }).length, 0);
    const buttons = () => new Map(tree.root.findAllByType('NativePressable').map((button) => [text(button).join(''), button]));
    const press = async (label: string) => { await act(async () => buttons().get(label)!.props.onPress()); };
    assert.deepEqual([...buttons().keys()], ['Close preview', 'Start round']);
    assert.doesNotMatch(JSON.stringify(tree.toJSON()), /PRIVATE_HINT|PRIVATE_SOLUTION|PRIVATE_KEY/);
    assert.deepEqual(commands, []);

    await press('Start round');
    await press('Skip question');
    await press('Ask the interviewer');
    assert.equal(buttons().has('Show hint'), format === 'pair');
    assert.equal(buttons().has('Reveal solution'), format === 'pair');
    await press('Finish early');
    await press('Finish round and open debrief');
    assert.equal(buttons().has('Show hint'), false);
    assert.equal(buttons().has('Reveal solution'), false);
    await press('Next question');
    assert.equal(buttons().has('Reveal solution'), true);
    assert.doesNotMatch(JSON.stringify(tree.toJSON()), /PRIVATE_HINT/);
    await press('Show hint');
    assert.deepEqual(commands, [
      { kind: 'start', id: questionnaire.id, version: questionnaire.version },
      { kind: 'act', id: run.id, expectedRevision: 1, action: { kind: 'skip' } },
      { kind: 'act', id: run.id, expectedRevision: 2, action: { kind: 'finish' } },
      { kind: 'act', id: run.id, expectedRevision: 3, action: { kind: 'hint', index: 1 } },
    ]);
    assert.ok(text(tree.root).includes('PRIVATE_HINT'));
    assert.equal(buttons().has('Show hint'), false);
  });
}

test('asks for clarification on the current Mac assessment item and displays the reply', async (t) => {
  const hostUrl = 'http://127.0.0.1:8000';
  const run: AssessmentRun = {
    id: 'round', assessmentId: 'assessment', version: 1, title: 'API reliability', state: 'active',
    index: 1, revision: 3, completed: 0, skipped: 1, remaining: 1, readiness: null, skills: [],
    questionnaire: {
      id: 'assessment', version: 1, title: 'API reliability', objective: 'Review error handling.', format: 'independent',
      goalId: null, items: [
        { kind: 'text', prompt: 'Earlier question', skill: { id: 'limits', label: 'Limits' }, hintCount: 0, canReveal: false },
        { kind: 'text', prompt: 'Consider only network timeouts.', skill: { id: 'retries', label: 'Retries' },
          publicCriteria: 'Explain when to stop retrying.', hintCount: 1, canReveal: true },
      ],
    },
    responses: [
      { draft: null, state: 'skipped', attempts: [], support: [], notes: [] },
      { draft: null, state: 'pending', attempts: [], support: [], notes: [] },
    ],
  };
  const question = 'Should I include network timeouts?';
  const reply = 'The question specifies: Consider only network timeouts.';
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    if (url === `${hostUrl}/api/v1/assessments/runs/round`) return Response.json(run);
    assert.equal(url, `${hostUrl}/api/v1/assessments/commands`);
    const { commandId, ...command } = JSON.parse(String(init?.body)) as AssessmentCommand;
    assert.ok(commandId);
    assert.deepEqual(command, {
      kind: 'act', id: 'round', expectedRevision: 3, action: { kind: 'clarification', index: 1, text: question },
    });
    run.responses[1]!.support.push({ kind: 'clarification', text: question, reply });
    return Response.json({ kind: 'run', id: run.id, revision: ++run.revision });
  } });
  const conn: HostConnection = {
    api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<AssessmentView conn={conn} target={{ runId: run.id, index: 1 }} onOpenLesson={() => {}} />); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const buttons = () => new Map(tree.root.findAllByType('NativePressable').map((node) =>
    [node.findAllByType('NativeText').flatMap((text) => text.children).join(''), node]));
  await act(async () => buttons().get('Ask the interviewer')!.props.onPress());
  assert.equal(buttons().has('Show hint'), false);
  assert.equal(buttons().has('Ask to collaborate'), false);
  const input = () => tree.root.findByProps({ accessibilityLabel: 'Question for the interviewer' });
  await act(async () => input().props.onChangeText(question));
  await act(async () => buttons().get('Ask for clarification')!.props.onPress());
  const text = tree.root.findAllByType('NativeText').map((node) => node.children.join('')).join('\n');
  assert.ok(text.includes('Explain when to stop retrying.'));
  assert.ok(text.includes(question));
  assert.ok(text.includes(reply));
  assert.equal(input().props.value, '');
});

test('records a debrief outcome on the selected open submission', async (t) => {
  const hostUrl = 'http://127.0.0.1:8000';
  const skill = { id: 'retries', label: 'Safe retries' };
  const feedback = 'Reuse the original key after a timeout.';
  const run: AssessmentRun = {
    id: 'round', assessmentId: 'assessment', version: 1, title: 'API reliability', state: 'finished',
    index: 0, revision: 4, completed: 1, skipped: 0, remaining: 0, readiness: null,
    skills: [{ skill, status: 'unknown', attemptId: null, index: 0 }],
    questionnaire: {
      id: 'assessment', version: 1, title: 'API reliability', objective: 'Review retries.', format: 'independent',
      goalId: null, items: [{ kind: 'text', prompt: 'How would you retry?', skill, hintCount: 0, canReveal: false }],
    },
    responses: [{
      draft: null, state: 'completed', support: [], notes: [],
      attempts: [
        { id: 'first', answer: 'Make a new key', submittedAt: '', revisionOf: null, support: [] },
        { id: 'revision', answer: 'Keep the same key', submittedAt: '', revisionOf: 'first', support: [] },
      ],
    }],
  };
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    if (url === `${hostUrl}/api/v1/assessments/runs/round`) return Response.json(run);
    assert.equal(url, `${hostUrl}/api/v1/assessments/commands`);
    const { commandId, ...command } = JSON.parse(String(init?.body)) as AssessmentCommand;
    assert.ok(commandId);
    const note = { kind: 'feedback', text: feedback, outcome: 'independent' } as const;
    assert.deepEqual(command, {
      kind: 'act', id: 'round', expectedRevision: 4,
      action: { kind: 'note', index: 0, attemptId: 'revision', note },
    });
    run.responses[0]!.notes.push({ id: 'review', attemptId: 'revision', note });
    run.skills[0] = { skill, status: 'independent', attemptId: 'revision', index: 0 };
    return Response.json({ kind: 'run', id: run.id, revision: ++run.revision });
  } });
  const conn: HostConnection = {
    api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  let tree!: ReactTestRenderer;
  const scrollPositions: number[] = [];
  const contentView = {};
  await act(async () => {
    tree = create(<AssessmentView conn={conn} target={{ runId: run.id, index: 0, attemptId: 'revision' }} onOpenLesson={() => {}} />, {
      createNodeMock: ({ type, props }) => {
        if (type === 'NativeScrollView') return { scrollTo: ({ y }: { y: number }) => scrollPositions.push(y) };
        if (type === 'NativeView' && typeof props.onLayout === 'function') return {
          measureLayout: (relativeTo: unknown, success: (x: number, y: number) => void) => {
            assert.equal(relativeTo, contentView);
            success(0, 320);
          },
        };
        return contentView;
      },
    });
  });
  t.after(async () => { await act(async () => tree.unmount()); });
  const cited = tree.root.findAllByType('NativeView').find((node) => typeof node.props.onLayout === 'function');
  assert.ok(cited);
  assert.ok(cited.findAllByType('NativeText').some((node) => node.children.join('') === 'Keep the same key'));
  await act(async () => cited.props.onLayout());
  assert.deepEqual(scrollPositions, [320]);
  async function press(label: string) {
    const button = tree.root.findAllByType('NativePressable').find((node) =>
      node.findAllByType('NativeText').map((text) => text.children.join('')).join('') === label);
    assert.ok(button, label);
    await act(async () => button.props.onPress());
  }
  await press('Notes and vocabulary (0)');
  await press('Review feedback');
  await press('Submission 2');
  await press('Solved on your own');
  await act(async () => tree.root.findByProps({ accessibilityLabel: 'Feedback' }).props.onChangeText(feedback));
  await press('Save feedback');
  await press('Hide notes and vocabulary');
  const content = tree.root.findAllByType('NativeText')
    .map((text) => text.children.filter((child) => typeof child === 'string').join('')).filter(Boolean).join('\n');
  assert.match(content, /Safe retries · Solved on your own/);
  assert.match(content, /Make a new key\nOpen response recorded for review\./);
  assert.match(content, /Keep the same key\nSolved on your own\nReuse the original key after a timeout\./);
});
