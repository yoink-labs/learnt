import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React, { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, type StudyCommand, type StudyPlan, type StudyTiming } from '@learnt/protocol';
import { fitSharedStudy, studyCapacity } from '../../host/src/scheduleStudy';
import { StudyPlanView, type RescheduleRefresh } from '../src/StudyPlanView';
import type { HostConnection } from '../src/host';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const today = '2026-03-09'; // Monday
const tomorrow = '2026-03-10';
const mondayMinutes = 'Mon study minutes';
const tuesdayMinutes = 'Tue study minutes';
const deadlineLabel = 'Deadline (YYYY-MM-DD)';
const editLabel = 'Edit deadline and availability';
const saveLabel = 'Save and refit plan';
const activities = ['retries', 'limits'].map((id) => ({
  id, title: `Practice ${id}`, description: `Work through ${id}.`, skillId: id, minutes: 25, sourceIndexes: [],
}));

async function mount(t: TestContext, sharedSchedule: 'flexible' | 'fixed' = 'flexible', archivedAt: string | null = null) {
  const hostUrl = 'http://127.0.0.1:8000';
  const saveTiming = ({ deadline, timezone, availability }: StudyTiming, revision: number): StudyPlan => {
    const dates = fitSharedStudy(activities, today, deadline, availability);
    return {
      id: 'goal', title: 'API reliability', description: 'Prepare for a reliability interview.',
      today, deadline, timezone, availability, revision, sharedSchedule, archivedAt, research: 'ready', researchError: null,
      proposal: { summary: 'Prepare for retries and rate limits.', sources: [], activities },
      items: activities.map((item) => ({
        ...item, date: dates[item.id] ?? null, lessonId: null, completed: false,
        evidence: { status: 'unknown', lessonId: null, attemptId: null },
      })),
      diagnosticLessonId: null, availableMinutes: studyCapacity(today, deadline, availability),
      activeStudyMs: 0, reviewIntervals: [], reviews: [],
    };
  };
  const initial = saveTiming({ deadline: today, timezone: 'America/Los_Angeles', availability: Array(7).fill(25) }, 6);
  let saved = initial;
  const commands: StudyCommand[] = [];
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    if (url === `${hostUrl}/api/v1/study/goal`) return Response.json(saved);
    assert.equal(url, `${hostUrl}/api/v1/study/commands`);
    assert.equal(init?.method, 'POST');
    const command = JSON.parse(String(init?.body)) as StudyCommand;
    commands.push(command);
    assert.equal(command.kind, 'study.edit');
    assert.ok('timing' in command);
    assert.equal(command.goalId, saved.id);
    if (command.expectedRevision !== saved.revision) {
      return Response.json({ error: { code: 'stale_revision', message: 'The plan changed. Refresh it before trying again.' } }, { status: 409 });
    }
    saved = saveTiming(command.timing, saved.revision + 1);
    return Response.json({ result: { goalId: saved.id, revision: saved.revision } });
  } });
  const conn: HostConnection = {
    hostUrl, api, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  const opened = await api.studyPlan('goal');
  function Fixture() {
    const [plan, setPlan] = useState(opened);
    const [rescheduleRefresh, setRescheduleRefresh] = useState<RescheduleRefresh>();
    return <StudyPlanView conn={conn} plan={plan} colors={colors} scale={1} visible
      onOpen={() => assert.fail('Timing edits should stay on the plan')}
      onOpenConcept={() => assert.fail('Timing edits should stay on the plan')}
      onImport={() => {}} onAssessment={() => {}} onClassroomAttempt={() => {}} onSettings={() => {}}
      rescheduleRefresh={rescheduleRefresh} onRescheduleRefresh={setRescheduleRefresh}
      refresh={() => { void api.studyPlan(plan.id).then(setPlan); }} />;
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
  const field = (label: string) => tree.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label);
  const input = async (label: string, value: string) => {
    const control = field(label);
    assert.ok(control, label);
    await act(async () => control.props.onChangeText(value));
  };
  const text = () => tree.root.findAllByType('NativeText').map((node) =>
    node.children.filter((child) => typeof child === 'string').join('')).filter(Boolean).join('\n');
  const changeOnHost = (timing: StudyTiming) => { saved = saveTiming(timing, saved.revision + 1); };
  return { initial, commands, button, press, field, input, text, changeOnHost, read: () => api.studyPlan('goal') };
}

test('Mac extends a flexible goal deadline and refits overflow with one revision-guarded write', async (t) => {
  const view = await mount(t);
  assert.match(view.text(), /50 min planned · 25 min available/);
  assert.match(view.text(), /Practice limits\nWork through limits\.\nBeyond capacity · 25 min/);
  await view.press(editLabel);
  assert.equal(view.field(deadlineLabel)?.props.value, today);
  assert.equal(view.field(mondayMinutes)?.props.value, '25');
  await view.input(deadlineLabel, tomorrow);
  await view.press(saveLabel, 2);

  assert.equal(view.commands.length, 1);
  const { commandId, ...command } = view.commands[0]!;
  assert.ok(commandId);
  assert.deepEqual(command, {
    kind: 'study.edit', goalId: view.initial.id, expectedRevision: view.initial.revision,
    timing: { deadline: tomorrow, timezone: view.initial.timezone, availability: view.initial.availability },
  });
  const revised = await view.read();
  assert.equal(revised.revision, view.initial.revision + 1);
  assert.deepEqual(revised.items.map(({ date }) => date), [today, tomorrow]);
  assert.match(view.text(), /50 min planned · 50 min available/);
  assert.doesNotMatch(view.text(), /Beyond capacity/);
  assert.equal(view.field(deadlineLabel), undefined);
});

test('Mac retains the stale timing draft and refits added minutes after review', async (t) => {
  const view = await mount(t);
  await view.press(editLabel);
  await view.input(mondayMinutes, '55');
  const availability = [...view.initial.availability];
  availability[2] = 35;
  view.changeOnHost({ deadline: today, timezone: view.initial.timezone, availability });
  const concurrent = await view.read();
  await view.press(saveLabel);

  assert.equal(view.commands.length, 1);
  const rejected = view.commands[0]!;
  assert.ok(rejected.kind === 'study.edit' && 'timing' in rejected);
  assert.equal(rejected.expectedRevision, view.initial.revision);
  assert.deepEqual(await view.read(), concurrent);
  assert.match(view.text(), /The plan changed.*Your edits are still here/);
  assert.equal(view.field(mondayMinutes)?.props.value, '55');
  assert.equal(view.button(saveLabel), undefined);

  await view.press('Review latest schedule');
  assert.equal(view.commands.length, 1);
  assert.equal(view.field(mondayMinutes)?.props.value, '55');
  assert.equal(view.field(tuesdayMinutes)?.props.value, '35');
  await view.press(saveLabel);
  assert.equal(view.commands.length, 2);
  const retry = view.commands[1]!;
  assert.ok(retry.kind === 'study.edit' && 'timing' in retry);
  assert.equal(retry.expectedRevision, concurrent.revision);
  assert.deepEqual(retry.timing.availability, [25, 55, 35, 25, 25, 25, 25]);
  assert.match(view.text(), /50 min planned · 55 min available/);
  assert.doesNotMatch(view.text(), /Beyond capacity/);
});

test('Mac hides goal timing controls for fixed calendars and archived goals', async (t) => {
  const fixed = await mount(t, 'fixed');
  assert.match(fixed.text(), /Fixed calendar/);
  assert.equal(fixed.button(editLabel), undefined);
  const archived = await mount(t, 'flexible', today);
  assert.equal(archived.button(editLabel), undefined);
});

test('Mac validates timing locally and cancels without writing', async (t) => {
  const view = await mount(t);
  await view.press(editLabel);
  await view.input(deadlineLabel, '2026-02-31');
  await view.press(saveLabel);
  assert.match(view.text(), /Enter a deadline today or later/);
  await view.input(deadlineLabel, today);
  await view.input(mondayMinutes, '1441');
  await view.press(saveLabel);
  assert.match(view.text(), /Enter whole minutes from 0 to 1440/);
  await view.press('Cancel');
  assert.equal(view.field(deadlineLabel), undefined);
  assert.deepEqual(view.commands, []);
  assert.deepEqual(await view.read(), view.initial);
});
