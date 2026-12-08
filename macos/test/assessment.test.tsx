import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, type AssessmentCommand, type AssessmentRun } from '@learnt/protocol';
import { AssessmentView } from '../src/AssessmentView';
import type { HostConnection } from '../src/host';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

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
