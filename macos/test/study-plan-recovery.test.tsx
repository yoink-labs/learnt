import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React, { useState } from 'react';
import { Linking } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, type StudyCommand, type StudyItem, type StudyPlan } from '@learnt/protocol';
import { StudyPlanView, type RescheduleRefresh } from '../src/StudyPlanView';
import type { HostConnection } from '../src/host';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const originalDate = '2026-03-08';
const replacementDate = '2026-03-10';
const missed: StudyItem = {
  id: 'retries', title: 'Practice retries', description: 'Choose a retry policy.', minutes: 25,
  skillId: 'retries', conceptId: 'retry policy', sourceIndexes: [], date: originalDate, suggestedDate: replacementDate,
  lessonId: null, completed: false, evidence: { status: 'unknown', lessonId: null, attemptId: null },
};
const other: StudyItem = {
  ...missed, id: 'limits', title: 'Practice rate limits', skillId: 'limits', date: '2026-03-11',
  lessonId: 'limits-lesson', conceptId: undefined, suggestedDate: undefined,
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
  const conceptOpens: { goalId: string; conceptId: string }[] = [];
  let loseReceipt = false;
  let refreshes = 0;
  let nextRefresh: Promise<void> | undefined;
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
    if (loseReceipt) throw new Error('Response lost');
    return Response.json({ result: { goalId: saved.id, revision: saved.revision } });
  } });
  const conn: HostConnection = {
    hostUrl, api, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  const initial = await api.studyPlan('goal');
  let retryRefresh!: () => void;
  function Fixture({ show = true }: { show?: boolean }) {
    const [plan, setPlan] = useState(initial);
    const [rescheduleRefresh, setRescheduleRefresh] = useState<RescheduleRefresh>();
    retryRefresh = () => {
      refreshes++;
      const delay = nextRefresh;
      nextRefresh = undefined;
      void (delay ?? Promise.resolve()).then(() => api.studyPlan(plan.id)).then(setPlan, () => {});
    };
    return show ? <StudyPlanView conn={conn} plan={plan} colors={colors} scale={1} visible
      onOpen={() => assert.fail('Recovery should stay on the plan')}
      onOpenConcept={(goalId, conceptId) => conceptOpens.push({ goalId, conceptId })}
      onImport={() => {}} onAssessment={() => {}} onClassroomAttempt={() => {}} onSettings={() => {}}
      refresh={retryRefresh} rescheduleRefresh={rescheduleRefresh} onRescheduleRefresh={setRescheduleRefresh} /> : null;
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
  return {
    initial, commands, conceptOpens, button, press, text, read: () => api.studyPlan('goal'), refreshes: () => refreshes,
    loseReceipt: () => { loseReceipt = true; },
    delayRefresh: () => {
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      nextRefresh = new Promise<void>((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
      });
      return { resolve, reject };
    },
    retry: () => act(async () => retryRefresh()),
    reopen: async () => {
      await act(async () => tree.update(<Fixture show={false} />));
      await act(async () => tree.update(<Fixture />));
    },
    changeProposal: (date: string) => {
      saved = { ...saved, items: [{ ...saved.items[0]!, suggestedDate: date }, other] };
    },
  };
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

test('Mac blocks repeat acceptance after success while a delayed refresh fails and is retried', async (t) => {
  const openBrowser = t.mock.method(Linking, 'openURL', async () => {});
  const view = await mount(t, replacementDate);
  const refresh = view.delayRefresh();
  await view.press('Accept new date');
  assert.equal(view.commands.length, 1);
  assert.equal(view.refreshes(), 1);
  await view.reopen();
  assert.match(view.text(), /Date saved/);
  assert.match(view.text(), /Proposed date 2026-03-10/);
  const blocked = view.button('Accept new date');
  assert.equal(blocked?.props.disabled, true);
  await act(async () => blocked?.props.onPress());
  await view.press('View concept evidence');
  assert.deepEqual(view.conceptOpens, [{ goalId: view.initial.id, conceptId: missed.conceptId }]);
  assert.equal(openBrowser.mock.callCount(), 0);
  assert.equal(view.commands.length, 1);

  await act(async () => refresh.reject(new Error('Plan unavailable')));
  assert.equal(view.button('Accept new date')?.props.disabled, true);
  await view.retry();
  assert.equal(view.refreshes(), 2);
  assert.ok(view.text().includes(`${replacementDate} · 25 min`));
  assert.doesNotMatch(view.text(), /Date saved/);
  assert.equal(view.button('Accept new date'), undefined);
  assert.equal(view.commands.length, 1);
});

test('Mac waits for a fresh read after losing the save receipt', async (t) => {
  const view = await mount(t, replacementDate);
  const refresh = view.delayRefresh();
  view.loseReceipt();
  await view.press('Accept new date');
  assert.equal(view.button('Accept new date')?.props.disabled, true);
  assert.doesNotMatch(view.text(), /Date saved/);
  await act(async () => refresh.resolve());
  assert.equal(view.button('Accept new date'), undefined);
  assert.ok(view.text().includes(`${replacementDate} · 25 min`));
  assert.equal(view.commands.length, 1);
});

test('Mac refreshes a stale 409 proposal and accepts the new slot only after another press', async (t) => {
  const view = await mount(t, replacementDate);
  const newDate = '2026-03-12';
  view.changeProposal(newDate);
  const refresh = view.delayRefresh();
  await view.press('Accept new date');
  assert.match(view.text(), /Review the current plan/);
  assert.equal(view.button('Accept new date')?.props.disabled, true);
  assert.equal(view.commands.length, 1);

  await act(async () => refresh.resolve());
  assert.match(view.text(), /Proposed date 2026-03-12/);
  assert.equal(view.commands.length, 1);
  assert.equal((await view.read()).items[0]?.date, originalDate);
  await view.press('Accept new date');
  assert.equal(view.commands.length, 2);
  assert.notEqual(view.commands[0]?.commandId, view.commands[1]?.commandId);
  const command = view.commands[1];
  assert.equal(command?.kind, 'study.reschedule');
  assert.equal(command.date, newDate);
  assert.equal(command.expectedRevision, view.initial.revision);
  assert.equal((await view.read()).items[0]?.date, newDate);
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
