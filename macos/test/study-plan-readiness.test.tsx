import assert from 'node:assert/strict';
import { test } from 'node:test';
import React, { useState } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { Linking } from 'react-native';
import { AssessmentView, type AssessmentTarget } from '../src/AssessmentView';
import { StudyPlanView } from '../src/StudyPlanView';
import { colors } from '../src/theme';
import { readinessFixture } from './readiness-fixture';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function text(node: ReactTestInstance) {
  return node.findAllByType('NativeText').map((entry) =>
    entry.children.filter((child) => typeof child === 'string').join('')).filter(Boolean).join('\n');
}

test('Mac study readiness links the independent citation and each later help entry to its exact submission', async (t) => {
  const requests: string[] = [];
  const { conn, planId } = readinessFixture('http://fixture.test', requests);
  const loaded = await conn.api.studyPlan(planId);
  const plan = { ...loaded, items: loaded.items.map((item) => item.skillId === 'pagination'
    ? { ...item, date: '2026-12-06', suggestedDate: '2026-12-08' } : { ...item, conceptId: 'idempotency' }) };
  const opened = t.mock.method(Linking, 'openURL', async () => undefined);
  const targets: AssessmentTarget[] = [];
  const classroomTargets: Array<{ goalId: string; lessonId: string; attemptId: string }> = [];
  const concepts: Array<{ goalId: string; conceptId: string }> = [];
  function Fixture() {
    const [target, setTarget] = useState<AssessmentTarget | null>(null);
    return <>
      <StudyPlanView conn={conn} plan={plan} colors={colors} scale={1} visible
        rescheduleRefresh={{ plan, savedRevision: plan.revision + 1 }}
        onRescheduleRefresh={() => assert.fail('The date is already saved')}
        onOpen={() => assert.fail('Evidence must open the specific attempt')}
        onOpenConcept={(goalId, conceptId) => { concepts.push({ goalId, conceptId }); }}
        onImport={() => {}} onAssessment={(next) => { targets.push(next); setTarget(next); }}
        onClassroomAttempt={(goalId, lessonId, attemptId) => { classroomTargets.push({ goalId, lessonId, attemptId }); }}
        onSettings={() => {}} refresh={() => {}} />
      {target && <AssessmentView key={target.attemptId} conn={conn} target={target} onOpenLesson={() => {}} />}
    </>;
  }
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<Fixture />); });
  t.after(async () => { await act(async () => tree.unmount()); });

  const planView = tree.root.findByType(StudyPlanView);
  const link = (label: string) => planView.findByProps({ accessibilityLabel: label });
  const independent = link('View assessment submission');
  const classroom = link('View classroom submission · Earlier feedback · Revealed solution');
  const assessment = link('View assessment submission · Hint');
  const concept = planView.findAllByType('NativePressable').find((node) => text(node) === 'View concept evidence');
  const acceptDate = planView.findAllByType('NativePressable').find((node) => text(node) === 'Accept new date');
  assert.equal(acceptDate?.props.disabled, true);
  assert.match(text(planView), /Date saved\. Waiting for the updated plan\./);
  assert.equal(classroom.parent?.parent, assessment.parent?.parent);
  assert.equal(classroom.parent?.parent?.parent, independent.parent);
  assert.equal(text(classroom.parent!), 'Earlier feedback · Revealed solution\nView classroom submission');
  assert.equal(text(assessment.parent!), 'Hint\nView assessment submission');
  assert.match(text(planView), /Still untested: Cursor pagination/);
  assert.equal(text(planView).match(/Help used on later work/g)?.length, 1);

  assert.ok(concept);
  assert.equal(concept.parent, independent.parent);
  await act(async () => concept.props.onPress());
  assert.deepEqual(concepts, [{ goalId: planId, conceptId: 'idempotency' }]);
  assert.equal(opened.mock.callCount(), 0);

  const cited = () => tree.root.findByType(AssessmentView).findAllByType('NativeView')
    .find((node) => typeof node.props.onLayout === 'function');
  await act(async () => independent.props.onPress());
  assert.match(text(cited()!), /Submission 1\nReuse the original idempotency key/);

  await act(async () => classroom.props.onPress());
  assert.equal(opened.mock.callCount(), 0);
  assert.deepEqual(classroomTargets, [{ goalId: planId, lessonId: 'Retry lab / examples', attemptId: 'classroom attempt/2' }]);

  await act(async () => assessment.props.onPress());
  assert.match(text(cited()!), /Submission 2 · Revision\nCheck the previous result before retrying with the same key/);
  assert.deepEqual(targets, [
    { runId: 'reliability-round', index: 1, attemptId: 'independent' },
    { runId: 'reliability-round', index: 1, attemptId: 'later-assessment' },
  ]);
  assert.deepEqual(requests, [
    'http://fixture.test/api/v1/study/api-reliability',
    'http://fixture.test/api/v1/assessments/runs/reliability-round',
    'http://fixture.test/api/v1/assessments/runs/reliability-round',
  ]);
});
