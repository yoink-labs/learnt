import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { studyDate, type StudyCommand, type StudyItem, type StudyPlan, type StudySource } from '@learnt/protocol';
import App from '../src/App';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('Mac Study Plan creates a sourced goal from Profile defaults and keeps the form after a failed save', async (t) => {
  const hostUrl = 'http://127.0.0.1:8027';
  const goalId = 'gol_1234567890123456';
  const timezone = 'Asia/Tokyo';
  const today = studyDate(timezone);
  const deadline = studyDate(timezone, new Date(Date.now() + 14 * 86_400_000));
  const profileAvailability = [20, 25, 30, 35, 40, 45, 50]; // Profile is Monday-first.
  const source: StudySource = { kind: 'official', title: 'Stripe API · Idempotent requests', url: 'https://docs.stripe.com/api/idempotent_requests' };
  const item: StudyItem = { id: 'retries', skillId: 'backend.idempotency', title: 'Practice safe retries', description: 'Retry a failed request.',
    minutes: 25, sourceIndexes: [0], date: today, lessonId: null, completed: false,
    evidence: { status: 'untested', lessonId: null, attemptId: null } };
  const attempts: Extract<StudyCommand, { kind: 'study.create' }>[] = [];
  let plan: StudyPlan | null = null;
  let rejectSave = true;
  let rejectRead = false;
  let releaseRejectedSave!: () => void;
  const rejectedSave = new Promise<void>((resolve) => { releaseRejectedSave = resolve; });
  const originalFetch = globalThis.fetch;
  let tree: ReactTestRenderer;
  t.after(async () => {
    releaseRejectedSave();
    await act(async () => tree?.unmount());
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async (url, init) => {
    const { pathname } = new URL(String(url));
    switch (pathname) {
      case '/api/v1/auth/native': return Response.json({ token: 'fixture-session' });
      case '/api/v1/session': return Response.json({});
      case '/api/v1/lessons': return Response.json({ lessons: [] });
      case '/api/v1/library/packages': return Response.json({ packages: [] });
      case '/api/v1/continue': return Response.json(null);
      case '/api/v1/settings': return Response.json({
        profile: { timezone, availability: profileAvailability },
        profileSetBy: { timezone: 'learner', availability: 'learner' },
      });
      // The fixture deliberately leaves the active-plan lookup empty. The new goal opens by its receipt ID.
      case '/api/v1/study': return rejectRead
        ? Response.json({ error: { message: 'Plan refresh failed.' } }, { status: 503 })
        : Response.json({ goals: [], active: null });
      case `/api/v1/study/${goalId}`: return Response.json(plan);
      case '/api/v1/study/commands': {
        assert.equal(init?.method, 'POST');
        const command: StudyCommand = JSON.parse(String(init?.body));
        assert.equal(command.kind, 'study.create');
        attempts.push(command);
        if (rejectSave) {
          await rejectedSave;
          return Response.json({ error: { message: 'Could not save the study goal.' } }, { status: 503 });
        }
        plan = { ...command.target, id: goalId, revision: 1, today, archivedAt: null, research: 'working',
          researchTurnId: 'turn-fixture', researchError: null, proposal: null, items: [], diagnosticLessonId: null,
          availableMinutes: 200, activeStudyMs: 0, reviewIntervals: [{ amount: 1, unit: 'days' }], reviews: [] };
        return Response.json({ result: { goalId, revision: plan.revision } });
      }
      default: assert.fail(`Unexpected host request ${pathname}`);
    }
  };

  await act(async () => { tree = create(<App hostUrl={hostUrl} windowId="study-goal-fixture" />); });
  const input = (label: string) => tree.root.findByProps({ accessibilityLabel: label });
  const edit = async (label: string, value: string) => { await act(async () => input(label).props.onChangeText(value)); };
  const press = async (props: Record<string, string>) => {
    await act(async () => { tree.root.findByProps(props).props.onPress(); });
  };
  const text = () => tree.root.findAllByType('NativeText').map((node) => node.children.join('')).join('\n');
  const submit = () => {
    const button = tree.root.findAllByType('NativePressable').find((node) => node.findAllByType('NativeText')
      .some((label) => label.children.join('') === 'Research and build plan'));
    assert.ok(button);
    return button.props.onPress as () => Promise<void>;
  };

  await press({ testID: 'open-study-plan' });
  assert.match(text(), /Create a study goal/);
  for (const [index, day] of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].entries()) {
    assert.equal(input(`${day} study minutes`).props.value, String(profileAvailability[index]));
  }
  assert.match(text(), /Asia\/Tokyo/);
  const fields = { Goal: 'Backend API interview', 'Goal details': 'Focus on safe retries.', 'Deadline (YYYY-MM-DD)': deadline, 'Mon study minutes': '75' };
  for (const [label, value] of Object.entries(fields)) await edit(label, value);
  await edit('Deadline (YYYY-MM-DD)', '2099-02-30');
  await act(async () => { await submit()(); });
  assert.match(text(), /Enter a deadline today or later/);
  await edit('Deadline (YYYY-MM-DD)', deadline);
  await edit('Mon study minutes', '1.5');
  await act(async () => { await submit()(); });
  assert.match(text(), /Enter whole minutes from 0 to 1440/);
  assert.equal(attempts.length, 0);
  await edit('Mon study minutes', '75');

  await act(async () => { void submit()(); });
  assert.match(text(), /Starting research…/);
  assert.equal(input('Goal').props.editable, false);
  rejectRead = true;
  await press({ accessibilityLabel: 'Refresh library' });
  await act(async () => { releaseRejectedSave(); });
  assert.match(text(), /Could not save the study goal/);
  for (const [label, value] of Object.entries(fields)) assert.equal(input(label).props.value, value);
  assert.equal(input('Goal').props.editable, true);
  assert.equal(attempts.length, 1);
  assert.equal(plan, null);
  t.diagnostic('A failed create and a failed refresh kept the goal, details, deadline, and availability override editable.');

  rejectRead = false;
  rejectSave = false;
  const createGoal = submit();
  await act(async () => { await Promise.all([createGoal(), createGoal()]); });
  assert.equal(attempts.length, 2, 'Two immediate presses sent one create on the successful attempt');
  assert.notEqual(attempts[0]!.commandId, attempts[1]!.commandId);
  assert.deepEqual(attempts[1]!.target, { title: fields.Goal, description: fields['Goal details'], deadline, timezone,
    availability: [50, 75, 25, 30, 35, 40, 45] });
  assert.match(text(), /The tutor is researching your goal and preparing a sourced plan/);
  assert.match(text(), /Backend API interview/);
  assert.doesNotMatch(text(), /Create a study goal|Research and sources/);
  t.diagnostic('One study.create for the successful attempt sent the Profile timezone, deadline, and Sunday-first availability with the Monday override.');

  assert.ok(plan);
  plan = { ...(plan as StudyPlan), revision: 2, research: 'ready', researchTurnId: undefined,
    proposal: { summary: 'Practice idempotency with the Stripe API.', sources: [source], activities: [item] }, items: [item] };
  const waitUntil = Date.now() + 4000;
  while (!text().includes('Research and sources') && Date.now() < waitUntil) {
    await act(async () => { await delay(40); });
  }
  assert.match(text(), /Your study plan is ready/);
  assert.match(text(), /Stripe API · Idempotent requests/);
  assert.match(text(), /Practice safe retries/);
  assert.equal(attempts.length, 2, 'Updating research and rendering the sourced plan sent no additional commands');
  t.diagnostic('Study Plan opened the receipt goal, rendered research in progress, then polled and rendered the sourced activity.');
});
