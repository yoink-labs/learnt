import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React, { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, type StudyCommand, type StudyItem, type StudyPlan } from '@learnt/protocol';
import { StudyPlanView } from '../src/StudyPlanView';
import type { HostConnection } from '../src/host';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const originalDate = '2026-03-08';
const replacementDate = '2026-03-10';
const missed: StudyItem = {
  id: 'retries', title: 'Practice retries', description: 'Choose a retry policy.', minutes: 25,
  skillId: 'retries', sourceIndexes: [], date: originalDate, suggestedDate: replacementDate,
  lessonId: null, completed: false, evidence: { status: 'unknown', lessonId: null, attemptId: null },
};
const other: StudyItem = {
  ...missed, id: 'limits', title: 'Practice rate limits', skillId: 'limits', date: '2026-03-11',
  lessonId: 'limits-lesson', suggestedDate: undefined,
};

async function mount(t: TestContext, suggestedDate: string | null, sharedSchedule?: StudyPlan['sharedSchedule']) {
  const hostUrl = 'http://127.0.0.1:8000';
  let saved: StudyPlan = {
    id: 'goal', title: 'API reliability', description: 'Prepare for a reliability interview.',
    archivedAt: null, today: '2026-03-09', deadline: '2026-03-14', timezone: 'America/Los_Angeles',
    availability: Array(7).fill(30), revision: 6, research: 'ready', researchError: null,
    proposal: { summary: 'Prepare for retries and rate limits.', sources: [], activities: [missed, other] },
    items: [{ ...missed, suggestedDate }, other], diagnosticLessonId: null, availableMinutes: 120,
    sharedSchedule, activeStudyMs: 0, reviewIntervals: [], reviews: [],
  };
  const commands: StudyCommand[] = [];
  let refreshes = 0;
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    if (url === `${hostUrl}/api/v1/study/goal`) return Response.json(saved);
    assert.equal(url, `${hostUrl}/api/v1/study/commands`);
    assert.equal(init?.method, 'POST');
    const command = JSON.parse(String(init?.body)) as StudyCommand;
    commands.push(command);
    assert.equal(command.kind, 'study.reschedule');
    const item = saved.items.find(({ id }) => id === command.activityId);
    if (saved.sharedSchedule === 'fixed' || command.goalId !== saved.id || command.expectedRevision !== saved.revision
      || item?.suggestedDate !== command.date) {
      return Response.json({ error: { code: 'study_slot_unavailable', message: 'Review the current plan.' } }, { status: 409 });
    }
    saved = {
      ...saved, revision: saved.revision + 1,
      items: saved.items.map((entry) => entry === item ? { ...entry, date: command.date, suggestedDate: undefined } : entry),
    };
    return Response.json({ result: { goalId: saved.id, revision: saved.revision } });
  } });
  const conn: HostConnection = {
    hostUrl, api, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  const initial = await api.studyPlan('goal');
  function Fixture() {
    const [plan, setPlan] = useState(initial);
    return <StudyPlanView conn={conn} plan={plan} colors={colors} scale={1} visible
      onOpen={() => assert.fail('Recovery should stay on the plan')} onOpenConcept={() => assert.fail('Recovery should stay on the plan')}
      onImport={() => {}} onAssessment={() => {}} onSettings={() => {}}
      refresh={() => {
        refreshes++;
        void api.studyPlan(plan.id).then(setPlan);
      }} />;
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<Fixture />); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const button = (label: string) => tree.root.findAllByType('NativePressable').find((node) =>
    node.findAllByType('NativeText').some((text) => text.children.join('') === label));
  const press = async (label: string, times = 1) => {
    const control = button(label);
    assert.ok(control, label);
    assert.ok(!control.props.disabled, label);
    await act(async () => {
      for (let index = 0; index < times; index++) control.props.onPress();
    });
  };
  const text = () => tree.root.findAllByType('NativeText').map((node) => node.children.join('')).join('\n');
  return { initial, commands, button, press, text, read: () => api.studyPlan('goal'), refreshes: () => refreshes };
}

test('Mac dismisses a suggested study date without a write, then accepts exactly one revision-guarded move', async (t) => {
  const view = await mount(t, replacementDate);
  assert.match(view.text(), /missed session is still pending and counts toward the work left/);
  assert.ok(view.text().includes(`${originalDate} · 25 min`));
  assert.ok(view.text().includes(`Proposed date ${replacementDate}`));
  assert.deepEqual(view.commands, []);

  await view.press('Dismiss');
  assert.equal(view.button('Accept new date'), undefined);
  assert.doesNotMatch(view.text(), /Proposed date/);
  assert.ok(view.text().includes(originalDate));
  assert.deepEqual(view.commands, []);
  assert.deepEqual(await view.read(), view.initial);
  assert.equal(view.refreshes(), 0);

  await view.press('Review new date');
  assert.ok(view.text().includes(`Proposed date ${replacementDate}`));
  assert.deepEqual(view.commands, []);
  await view.press('Accept new date', 2);
  assert.equal(view.commands.length, 1);
  const { commandId, ...command } = view.commands[0]!;
  assert.ok(commandId);
  assert.deepEqual(command, {
    kind: 'study.reschedule', goalId: view.initial.id, expectedRevision: view.initial.revision,
    activityId: missed.id, date: replacementDate,
  });
  const moved = { ...view.initial.items[0]!, date: replacementDate };
  delete moved.suggestedDate;
  assert.deepEqual(await view.read(), {
    ...view.initial, revision: view.initial.revision + 1, items: [moved, view.initial.items[1]],
  });
  assert.equal(view.refreshes(), 1);
  assert.ok(view.text().includes(`${replacementDate} · 25 min`));
  assert.ok(view.text().includes(`${other.date} · 25 min`));
  assert.ok(!view.text().includes(originalDate));
  assert.equal(view.button('Accept new date'), undefined);
});

for (const [name, schedule, explanation] of [
  ['a fixed calendar', 'fixed', 'The shared calendar fixes this session’s date.'],
  ['no valid slot before the target', undefined, 'No slot fits this session before the target date.'],
] as const) {
  test(`Mac explains a missed session with ${name} and offers no move`, async (t) => {
    const view = await mount(t, null, schedule);
    assert.ok(view.text().includes(originalDate));
    assert.ok(view.text().includes(explanation));
    assert.match(view.text(), /missed session is still pending/);
    for (const label of ['Accept new date', 'Dismiss', 'Review new date']) {
      assert.equal(view.button(label), undefined);
    }
    assert.ok(view.button('Practice'));
    assert.ok(view.button('Open lesson'));
    assert.deepEqual(view.commands, []);
    assert.deepEqual(await view.read(), view.initial);
  });
}
