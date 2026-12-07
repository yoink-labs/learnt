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
