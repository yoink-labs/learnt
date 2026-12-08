import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import {
  createHostApi, DEFAULT_APPEARANCE, type LessonSnapshot, type ServerFrame, type SocketLike,
  type StudyChangeDecision, type StudyChangeProposal, type Turn,
} from '@learnt/protocol';
import type { HostConnection } from '../src/host';
import { LessonView } from '../src/LessonView';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const lessonId = 'study-lesson';
const stamp = '2026-12-07T12:00:00.000Z';
const proposal: StudyChangeProposal = {
  id: 'duration-proposal', messageId: 'feedback', goalId: 'interview-goal', goalTitle: 'Prepare for a coding interview',
  revision: 4, activityId: 'drill', fromMinutes: 45, toMinutes: 20, status: 'pending',
  schedule: [
    { activityId: 'drill', title: 'Timed debugging drill', from: '2026-12-11', to: '2026-12-11' },
    { activityId: 'practice', title: 'Debugging practice', from: '2026-12-10', to: '2026-12-09' },
  ],
};

async function mountChat(t: TestContext, { saved = false, revision = proposal.revision } = {}) {
  const turn: Turn = {
    id: 'turn', lessonId, status: 'completed', learnerMessageId: proposal.messageId, adapter: 'demo',
    model: null, createdAt: stamp, completedAt: stamp,
  };
  const snapshot: LessonSnapshot = {
    schemaVersion: 1, latestSequence: 3, objects: [], turns: [turn],
    lesson: { id: lessonId, title: 'Debugging', createdAt: stamp, updatedAt: stamp, latestSequence: 3 },
    messages: [
      { id: proposal.messageId, lessonId, turnId: turn.id, author: 'learner', text: 'Can the drill be shorter?', createdAt: stamp },
      { id: 'reply', lessonId, turnId: turn.id, author: 'tutor', text: 'Here is what a shorter drill would change.', createdAt: stamp },
    ],
    ...(saved && { studyChanges: [proposal] }),
  };
  let sequence = snapshot.latestSequence;
  let plan = {
    revision,
    items: proposal.schedule.map(({ activityId, from }) => ({ id: activityId, date: from })),
  };
  const decisions: StudyChangeDecision[] = [];
  const openedGoals: (string | undefined)[] = [];
  let resolveDecision!: (status: StudyChangeProposal['status']) => void;
  const decisionResult = new Promise<StudyChangeProposal['status']>((resolve) => { resolveDecision = resolve; });
  const hostUrl = 'http://127.0.0.1:8000';
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/snapshot')) return Response.json(snapshot);
    if (path.endsWith(`/study/${proposal.goalId}`)) return Response.json(plan);
    if (path.endsWith('/reading')) return Response.json({ anchor: null, draft: '' });
    if (path.endsWith('/explorations')) return Response.json({ origin: null, branches: [], suggestions: {}, pending: null });
    if (init?.method !== 'POST') return new Response(null, { status: 404 });
    assert.ok(path.endsWith(`/lessons/${lessonId}/commands`), path);
    const command = JSON.parse(String(init.body)) as StudyChangeDecision;
    decisions.push(command);
    const status = await decisionResult;
    if (status === 'applied') {
      plan = { revision: plan.revision + 1, items: proposal.schedule.map(({ activityId, to }) => ({ id: activityId, date: to })) };
    }
    return Response.json({ commandId: command.commandId, lessonId, sequence: sequence + 1, result: { status } });
  } });
  const socket: SocketLike = { onopen: null, onmessage: null, onclose: null, send() {}, close() {} };
  const deliver = (frame: ServerFrame) => socket.onmessage!({ data: JSON.stringify(frame) });
  const publish = async (status: StudyChangeProposal['status']) => act(async () => deliver({ kind: 'event', event: {
    schemaVersion: 1, sequence: ++sequence, lessonId, commandId: decisions.at(-1)?.commandId ?? null,
    type: 'study.change_proposal', result: { ...proposal, status },
  } }));
  const conn: HostConnection = {
    hostUrl, api, openSocket: () => socket, imageSource() { throw new Error('Unexpected image'); },
  };
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<LessonView conn={conn} lessonId={lessonId} windowId="window" positions={new Map()}
      onOpen={() => {}} onStudy={(id) => openedGoals.push(id)} colors={colors} scale={1}
      appearance={DEFAULT_APPEARANCE} settingsOpen={false} />);
  });
  t.after(async () => { await act(async () => { resolveDecision('dismissed'); tree.unmount(); }); });
  await act(async () => deliver({ kind: 'subscribed', lessonId, latestSequence: sequence }));
  const textIn = (value: string) => tree.root.findAllByType('NativeText').find((node) => node.children.includes(value));
  const action = (label: string) => {
    const button = tree.root.findAllByType('NativePressable').find((node) =>
      node.findAllByType('NativeText').some((text) => text.children.includes(label)));
    assert.ok(button, label);
    return button;
  };
  return {
    tree, textIn, action, decisions, openedGoals, publish,
    settle: (status: StudyChangeProposal['status']) => act(async () => resolveDecision(status)),
    plan: () => api.studyPlan(proposal.goalId),
  };
}

test('Mac chat previews a duration and shifted session; dismissal leaves plan dates and revision intact', async (t) => {
  const chat = await mountChat(t);
  assert.equal(chat.textIn('Proposed plan change'), undefined);
  await chat.publish('pending');
  const preview = chat.tree.root.findByProps({ testID: 'study-change-proposal' });
  assert.ok(preview.parent?.parent?.findByProps({ testID: 'tutor-message' }));
  const visible = preview.findAllByType('NativeText').flatMap((node) => node.children);
  for (const label of [
    'Goal · Prepare for a coding interview', 'Timed debugging drill · 45 min → 20 min', 'Schedule impact',
    'Timed debugging drill · Stays on 2026-12-11', 'Debugging practice · 2026-12-10 → 2026-12-09',
  ]) assert.ok(visible.includes(label), label);

  const original = await chat.plan();
  await act(async () => chat.action('Dismiss').props.onPress());
  await chat.publish('dismissed');
  await chat.settle('dismissed');
  assert.deepEqual(chat.decisions.map(({ commandId, ...command }) => command), [
    { kind: 'study.change_decide', proposalId: proposal.id, decision: 'dismiss' },
  ]);
  assert.deepEqual(await chat.plan(), original);
  assert.equal(chat.textIn('Proposed plan change'), undefined);
  assert.equal(chat.textIn('Plan change applied.'), undefined);
});

test('Mac chat restores a pending proposal and sends one acceptance across repeated presses', async (t) => {
  const chat = await mountChat(t, { saved: true });
  assert.ok(chat.textIn('Proposed plan change'));
  const apply = chat.action('Apply change').props.onPress;
  const dismiss = chat.action('Dismiss').props.onPress;
  await act(async () => { apply(); apply(); dismiss(); });
  assert.equal(chat.action('Apply change').props.disabled, true);
  assert.equal(chat.action('Dismiss').props.disabled, true);
  assert.ok(chat.decisions[0]?.commandId);
  assert.deepEqual(chat.decisions.map(({ commandId, ...command }) => command), [
    { kind: 'study.change_decide', proposalId: proposal.id, decision: 'accept' },
  ]);

  await chat.settle('applied');
  assert.ok(chat.textIn('Plan change applied.'));
  assert.equal(chat.textIn('Apply change'), undefined);
  await chat.publish('applied');
  assert.equal((await chat.plan()).revision, proposal.revision + 1);
  assert.equal((await chat.plan()).items[1].date, '2026-12-09');
});

test('Mac chat points a stale proposal to the exact current study plan', async (t) => {
  const chat = await mountChat(t, { saved: true, revision: proposal.revision + 1 });
  const original = await chat.plan();
  await act(async () => chat.action('Apply change').props.onPress());
  await chat.publish('stale');
  await chat.settle('stale');
  assert.ok(chat.textIn('The schedule preview is out of date.'));
  assert.equal(chat.textIn('Apply change'), undefined);
  const review = chat.action('Review current plan');
  assert.equal(review.props.accessibilityRole, 'link');
  await act(async () => review.props.onPress());
  assert.deepEqual(chat.openedGoals, [proposal.goalId]);
  assert.deepEqual(await chat.plan(), original);
});
