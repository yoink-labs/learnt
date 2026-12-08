import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { ASSESSMENT_FORMATS, createHostApi, gradeNumericAnswer, parseNumberAnswer,
  type AssessmentCommand, type AssessmentRun, type AssessmentVersion, type CanvasObject } from '@learnt/protocol';
import { AssessmentView } from '../src/AssessmentView';
import type { HostConnection } from '../src/host';
import type { BankEntry } from '@learnt/protocol';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('saves and reopens an empty questionnaire, then starts its first nonempty version', async (t) => {
  const hostUrl = 'http://127.0.0.1:8000';
  const apiUrl = `${hostUrl}/api/v1`;
  const title = 'Retry practice';
  const objective = 'Explain how to retry a request safely.';
  const prompt = 'How would you prevent a duplicate charge?';
  const skill = { id: 'Retries', label: 'Retries' };
  const rubric = 'Describe how to reuse the same request key.';
  const item = { kind: 'text', prompt, skill, hintCount: 0, canReveal: false } as const;
  const draft = { title, objective, format: 'independent', goalId: null } as const;
  const id = 'retry-questionnaire';
  let saved: AssessmentVersion | undefined;
  let run: AssessmentRun | undefined;
  const commands: AssessmentCommand['kind'][] = [];
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    if (url === `${apiUrl}/study`) return Response.json({ goals: [] });
    if (url === `${apiUrl}/bank`) return Response.json({ cards: [] });
    if (url === `${apiUrl}/assessments`) return Response.json({ questionnaires: saved ? [saved] : [], runs: [] });
    if (url === `${apiUrl}/assessments/runs/round`) return Response.json(run);
    assert.equal(url, `${apiUrl}/assessments/commands`);
    const { commandId, ...command } = JSON.parse(String(init?.body)) as AssessmentCommand;
    assert.ok(commandId);
    commands.push(command.kind);
    if (command.kind === 'save') {
      const version = saved ? 2 : 1;
      assert.deepEqual(command, saved ? {
        kind: 'save', id, expectedVersion: 1,
        questionnaire: { ...draft, items: [{ kind: 'text', prompt, skill, rubric }] },
      } : { kind: 'save', questionnaire: { ...draft, items: [] } });
      saved = { ...draft, id, version, items: version === 1 ? [] : [item] };
      return Response.json({ kind: 'save', id, version });
    }
    assert.deepEqual(command, { kind: 'start', id, version: 2 });
    assert.ok(saved);
    run = { id: 'round', assessmentId: id, title, version: 2, index: 0, state: 'active', revision: 1,
      completed: 0, skipped: 0, remaining: 1, readiness: null, skills: [], questionnaire: saved,
      responses: [{ draft: null, state: 'pending', attempts: [], support: [], notes: [] }] };
    return Response.json({ kind: 'run', id: run.id, revision: run.revision });
  } });
  const conn: HostConnection = {
    api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  const view = <AssessmentView conn={conn} target={null} onOpenLesson={() => {}} />;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(view); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const button = (label: string) => {
    const control = tree.root.findAllByType('NativePressable').find((node) =>
      (node.props.accessibilityLabel ?? node.findByType('NativeText').children.join('')) === label);
    assert.ok(control, `Missing button: ${label}`);
    return control;
  };
  const press = (label: string) => act(async () => {
    const control = button(label);
    assert.ok(!control.props.disabled, `Disabled button: ${label}`);
    await control.props.onPress();
  });
  const fill = (label: string, value: string) => act(async () => {
    const input = tree.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label);
    assert.ok(input, `Missing input: ${label}`);
    input.props.onChangeText(value);
  });
  const text = () => tree.root.findAllByType('NativeText').map((node) => node.children.join(''));

  await press('New questionnaire');
  await fill('Title', title);
  assert.equal(button('Save questionnaire').props.disabled, true);
  await fill('Objective', objective);
  await press('Save questionnaire');
  assert.deepEqual(commands, ['save']);
  t.diagnostic(`Saved ${title} with 0 questions. Objective: ${objective}`);

  await act(async () => tree.unmount());
  await act(async () => { tree = create(view); });
  await press('Preview');
  assert.ok(text().includes(title) && text().includes(objective));
  const emptyVersion = text().find((line) => line === 'Version 1 · 0 questions');
  assert.ok(emptyVersion);
  assert.equal(button('Start round').props.disabled, true);
  t.diagnostic(`Reopened ${emptyVersion}. Start round is disabled.`);

  await press(`New version of ${title}`);
  await press('Write an open-response question');
  assert.equal(button('Save new version').props.disabled, true);
  await fill('Prompt', prompt);
  await fill('Skill', skill.label);
  await fill('Private rubric', rubric);
  await press('Add question');
  await press('Save new version');
  await press('Preview');
  const updatedVersion = text().find((line) => line === 'Version 2 · 1 questions');
  assert.ok(updatedVersion);
  assert.ok(text().includes(prompt));
  assert.equal(button('Start round').props.disabled, false);
  t.diagnostic(`Added one question and saved version 2. Start round is enabled.`);
  await press('Start round');
  assert.ok(text().includes(`${ASSESSMENT_FORMATS.independent.label} · Version 2`));
  assert.ok(text().includes(prompt));
  assert.deepEqual(commands, ['save', 'save', 'start']);
  t.diagnostic(`Started version 2. Question 1: ${prompt}`);
});

test('authors a pair questionnaire and keeps its rules in a running round after an independent version', async (t) => {
  const hostUrl = 'http://127.0.0.1:8000';
  const apiUrl = `${hostUrl}/api/v1`;
  const title = 'Safe retries interview';
  const objective = 'Design a retry that preserves the original operation.';
  const prompt = 'How would you prevent a duplicate charge after a timeout?';
  const skill = { id: 'retries', label: 'Safe retries' };
  const card: BankEntry = {
    card: { id: 'saved-card', lessonId: 'lesson', questionId: 'retry', questionVersion: 1,
      savedBy: 'learner', turnId: null, messageId: null, reason: null, note: null, sequence: 0, createdAt: '2026-01-01' },
    lessonTitle: 'Request handling', question: { id: 'retry', lessonId: 'lesson', version: 1,
      kind: 'open_text', criteria: { kind: 'open_text' }, prompt, author: 'tutor', turnId: null, createdAt: '2026-01-01',
      skill, hintCount: 1, topic: null, target: null }, firstAttempt: null, attempts: 0, hints: 0,
    status: { status: 'unknown', attemptId: null, correctionId: null }, correction: null,
    exchange: { turnId: null, messageId: null }, practice: [],
  };
  const item = { kind: 'text', prompt, skill, hintCount: 1, canReveal: true } as const;
  let latest: AssessmentVersion | undefined;
  let run: AssessmentRun | undefined;
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    if (url === `${apiUrl}/bank`) return Response.json({ cards: [card] });
    if (url === `${apiUrl}/assessments`) return Response.json({ questionnaires: latest ? [latest] : [], runs: run ? [run] : [] });
    if (url === `${apiUrl}/assessments/runs/round`) return Response.json(run);
    assert.equal(url, `${apiUrl}/assessments/commands`);
    const { commandId, ...command } = JSON.parse(String(init?.body)) as AssessmentCommand;
    assert.ok(commandId);
    if (command.kind === 'save') {
      assert.deepEqual(command, latest ? {
        kind: 'save', id: 'questionnaire', expectedVersion: 1,
        questionnaire: { title, objective, format: 'independent', goalId: null, items: [{ kind: 'keep', index: 0 }] },
      } : {
        kind: 'save',
        questionnaire: { title, objective, format: 'pair', goalId: null, items: [{ kind: 'bank', cardId: card.card.id }] },
      });
      latest = { ...command.questionnaire, id: 'questionnaire', version: latest ? 2 : 1, items: [item] };
      return Response.json({ kind: 'save', id: latest.id, version: latest.version });
    }
    assert.deepEqual(command, { kind: 'start', id: 'questionnaire', version: 1 });
    assert.ok(latest);
    run = { id: 'round', assessmentId: latest.id, title, version: latest.version, index: 0,
      state: 'active', revision: 1, completed: 0, skipped: 0, remaining: 1, readiness: null, skills: [], questionnaire: latest,
      responses: [{ draft: null, state: 'pending', attempts: [], support: [], notes: [] }] };
    return Response.json({ kind: 'run', id: run.id, revision: run.revision });
  } });
  const conn: HostConnection = {
    api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<AssessmentView conn={conn} target={null} onOpenLesson={() => {}} />); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const control = (label: string) => {
    const match = tree.root.findAllByType('NativePressable').find((node) =>
      (node.props.accessibilityLabel ?? node.findByType('NativeText').children.join('')) === label);
    assert.ok(match, `Missing control: ${label}`);
    return match;
  };
  const press = (label: string) => act(async () => {
    const node = control(label);
    assert.ok(!node.props.disabled, `Disabled control: ${label}`);
    return node.props.onPress();
  });
  const fill = (label: string, value: string) => act(async () => {
    tree.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label)!.props.onChangeText(value);
  });
  const text = () => tree.root.findAllByType('NativeText').map((node) => node.children.join(''));
  const { pair, independent } = ASSESSMENT_FORMATS;

  await press('New questionnaire');
  assert.equal(control(independent.label).props.accessibilityState.checked, true);
  await fill('Title', title);
  await fill('Objective', objective);
  await press(pair.label);
  assert.equal(control(pair.label).props.accessibilityState.checked, true);
  assert.ok(text().includes(pair.rules));
  await press(`Add card: ${prompt}`);
  await press('Save questionnaire');
  await press('Preview');
  assert.ok(text().includes(pair.label));
  assert.ok(text().includes(pair.rules));
  assert.ok(text().includes('1 hint during the question or in the debrief'));
  await press('Start round');
  await press('Ask the interviewer');
  await fill('Question for the interviewer', 'I would reuse the original request key.');
  assert.equal(control('Ask to collaborate').props.disabled, false);
  assert.equal(control('Show hint').props.disabled, false);

  await press('Back to assessments');
  await press(`New version of ${title}`);
  assert.equal(control(pair.label).props.accessibilityState.checked, true);
  await press(independent.label);
  await press('Save new version');
  await press('Preview');
  assert.ok(text().includes(independent.label));
  assert.ok(text().includes(independent.rules));
  assert.ok(text().includes('1 hint in the debrief'));
  await press('Open round');
  await press('Ask the interviewer');
  await fill('Question for the interviewer', 'I would reuse the original request key.');
  assert.ok(text().includes(`${pair.label} · Version 1`));
  assert.ok(text().includes(pair.rules));
  assert.equal(control('Ask to collaborate').props.disabled, false);
  assert.equal(control('Show hint').props.disabled, false);
});

test('saves, reopens and submits exact LaTeX entered with the Mac fraction control', async (t) => {
  const hostUrl = 'http://127.0.0.1:8000';
  const apiUrl = `${hostUrl}/api/v1/assessments`;
  const questionnaire: AssessmentVersion = {
    id: 'fractions', version: 1, title: 'Fraction practice', objective: 'Enter a fraction.',
    format: 'pair', goalId: null, items: [{
      kind: 'numeric', prompt: 'What is three quarters?', skill: { id: 'fractions', label: 'Fractions' },
      hintCount: 0, canReveal: false,
    }],
  };
  const response: AssessmentRun['responses'][number] = { draft: null, state: 'pending', attempts: [], support: [], notes: [] };
  const run: AssessmentRun = {
    id: 'fraction-round', assessmentId: questionnaire.id, version: questionnaire.version, title: questionnaire.title,
    state: 'active', index: 0, revision: 1, completed: 0, skipped: 0, remaining: 1,
    readiness: null, skills: [], questionnaire, responses: [response],
  };
  const latex = String.raw`\frac{ 3 }{4}`;
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    if (url === apiUrl) return Response.json({ questionnaires: [questionnaire], runs: [run] });
    if (url === `${apiUrl}/runs/${run.id}`) return Response.json(run);
    assert.equal(url, `${apiUrl}/commands`);
    const command = JSON.parse(String(init?.body)) as AssessmentCommand;
    assert.ok(command.commandId);
    assert.equal(command.kind, 'act');
    assert.equal(command.id, run.id);
    assert.equal(command.expectedRevision, run.revision);
    const { action } = command;
    if (action.kind === 'draft') {
      assert.equal(action.answer, latex);
      response.draft = action.answer;
    } else {
      assert.equal(action.kind, 'submit');
      assert.equal(action.answer, response.draft);
      assert.equal(action.answer, latex);
      const number = parseNumberAnswer(action.answer);
      assert.equal(number, 0.75);
      const grade = gradeNumericAnswer({ kind: 'numeric', value: 0.75, tolerance: 0 }, action.answer, number);
      assert.equal(grade.correct, true);
      response.attempts.push({ id: 'submitted', submittedAt: '2026-01-01T00:00:00Z', answer: action.answer,
        revisionOf: null, support: [], grade });
      response.state = 'submitted';
      response.draft = null;
    }
    return Response.json({ kind: 'run', id: run.id, revision: ++run.revision });
  } });
  const conn: HostConnection = {
    api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<AssessmentView conn={conn} target={null} onOpenLesson={() => {}} />); });
  t.after(() => act(async () => tree.unmount()));
  const button = (label: string) => {
    const control = tree.root.findAllByType('NativePressable').find((node) =>
      (node.props.accessibilityLabel ?? node.findByType('NativeText').children.join('')) === label);
    assert.ok(control, `Missing button: ${label}`);
    return control;
  };
  const press = (label: string) => act(async () => {
    const control = button(label);
    assert.ok(!control.props.disabled, `Expected enabled button: ${label}`);
    return control.props.onPress();
  });
  const field = (label: string) => tree.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label)!;

  await press('Open round');
  await press('Equation editor');
  await press('Fraction');
  assert.equal(field('LaTeX').props.value, String.raw`\frac{a}{b}`);
  assert.deepEqual(field('LaTeX').props.selection, { start: 6, end: 7 });
  await act(async () => field('LaTeX').props.onChangeText(latex));
  await press('Use equation');
  assert.equal(field('Your answer').props.value, latex);
  assert.equal(response.draft, latex);
  assert.equal(response.attempts.length, 0);
  await press('Back to assessments');
  await press('Open round');
  assert.equal(field('Your answer').props.value, latex);
  await press('Equation editor');
  assert.equal(field('LaTeX').props.value, latex);
  await act(async () => field('LaTeX').props.onChangeText(`$$${latex}$$`));
  assert.ok(tree.root.findAllByType('NativeView').some((node) => node.props.accessibilityLabel === latex));
  for (const label of ['Submit answer', 'Save draft', 'Skip question', 'Pause round', 'Finish early']) {
    assert.equal(button(label).props.disabled, true, label);
  }
  await press('Cancel equation');
  await press('Submit answer');
  assert.equal(response.attempts[0]?.answer, latex);
  assert.equal(response.attempts[0]?.grade?.correct, true);
  assert.ok(tree.root.findAllByType('NativeText').some((node) => node.children.join('') === latex));
});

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
    const preview = tree.root.findAllByType('NativePressable').find((node) =>
      node.findByType('NativeText').children.join('') === 'Preview');
    assert.ok(preview);
    await act(async () => preview.props.onPress());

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
    assert.deepEqual([...buttons().keys()], ['New questionnaire', 'Close preview', 'New version', 'Start round']);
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

test('reopens a saved Mac questionnaire with the reversed card order and starts on its first card', async (t) => {
  const hostUrl = 'http://127.0.0.1:8000';
  const apiUrl = `${hostUrl}/api/v1`;
  const title = 'Reliable requests';
  const objective = 'Explain safe retries and when to stop.';
  const createdAt = '2026-01-01T00:00:00.000Z';
  const skill = { id: 'retries', label: 'Retries' };
  const first = 'When should a request time out?';
  const second = 'When is a request safe to retry?';
  const cards = [first, second].map((prompt, index): BankEntry => ({
    card: { id: `card-${index}`, lessonId: 'lesson', questionId: `question-${index}`, questionVersion: 2,
      savedBy: 'learner', turnId: null, messageId: null, reason: null, note: null, sequence: index, createdAt },
    lessonTitle: 'Request handling', question: { id: `question-${index}`, lessonId: 'lesson', version: 2,
      kind: 'open_text', criteria: { kind: 'open_text' }, prompt, author: 'tutor', turnId: null, createdAt,
      skill, hintCount: 0, topic: null, target: null }, firstAttempt: null, attempts: 0, hints: 0,
    status: { status: 'unknown', attemptId: null, correctionId: null }, correction: null,
    exchange: { turnId: null, messageId: null }, practice: [],
  }));
  let saved: AssessmentVersion | undefined;
  let saveCommandId: string | undefined;
  let run: AssessmentRun | undefined;
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    if (url === `${apiUrl}/bank`) return Response.json({ cards });
    if (url === `${apiUrl}/assessments`) return Response.json({ questionnaires: saved ? [saved] : [], runs: [] });
    if (url === `${apiUrl}/assessments/runs/round`) return Response.json(run);
    assert.equal(url, `${apiUrl}/assessments/commands`);
    const command = JSON.parse(String(init?.body)) as AssessmentCommand;
    assert.ok(command.commandId);
    if (command.kind === 'save') {
      assert.deepEqual(command.questionnaire, {
        title, objective, format: 'independent', goalId: null,
        items: [{ kind: 'bank', cardId: cards[1]!.card.id }, { kind: 'bank', cardId: cards[0]!.card.id }],
      });
      if (!saved) {
        saved = { ...command.questionnaire, id: 'questionnaire', version: 1,
          items: command.questionnaire.items.map((item) => {
            assert.equal(item.kind, 'bank');
            const entry = cards.find(({ card }) => card.id === item.cardId)!;
            return { kind: 'text', prompt: entry.question.prompt, skill, hintCount: 0, canReveal: false };
          }) };
        saveCommandId = command.commandId;
        throw new Error('Simulated lost save response after commit');
      }
      assert.equal(command.commandId, saveCommandId);
      return Response.json({ kind: 'save', id: saved.id, version: saved.version });
    }
    assert.equal(command.kind, 'start');
    assert.ok(saved);
    assert.equal(command.id, saved.id);
    assert.equal(command.version, saved.version);
    run = { id: 'round', assessmentId: saved.id, title, version: saved.version, index: 0,
      state: 'active', revision: 1, completed: 0, skipped: 0, remaining: 2, readiness: null, skills: [], questionnaire: saved,
      responses: saved.items.map(() => ({ draft: null, state: 'pending', attempts: [], support: [], notes: [] })) };
    return Response.json({ kind: 'run', id: run.id, revision: run.revision });
  } });
  const conn: HostConnection = {
    api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); },
  };
  const view = <AssessmentView conn={conn} target={null} onOpenLesson={() => {}} />;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(view); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const button = (label: string) => {
    const match = tree.root.findAllByType('NativePressable').find((node) =>
      (node.props.accessibilityLabel ?? node.findByType('NativeText').children.join('')) === label);
    assert.ok(match, `Missing button: ${label}`);
    return match;
  };
  const press = (label: string) => act(async () => {
    const control = button(label);
    assert.ok(!control.props.disabled, `Disabled button: ${label}`);
    return control.props.onPress();
  });
  const fill = (label: string, value: string) => act(async () => {
    tree.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label)!.props.onChangeText(value);
  });
  const text = (node = tree.root) => node.findAllByType('NativeText').map((entry) => entry.children.join(''));

  await press('New questionnaire');
  assert.ok(button('Save questionnaire').props.disabled);
  await fill('Title', title);
  await fill('Objective', objective);
  await press(`Add card: ${first}`);
  await press(`Add card: ${second}`);
  assert.ok(text().indexOf(first) < text().indexOf(second));
  await press('Move question 2 up');
  assert.ok(text().indexOf(second) < text().indexOf(first));
  await press('Save questionnaire');
  assert.ok(text().includes("Couldn't reach learnt. Nothing was lost."));
  await press('Save questionnaire');
  assert.ok(text().includes(title));

  // Return to Assessments with a fresh view after the source cards have changed.
  cards[1]!.question.prompt = 'Updated source prompt';
  cards.reverse();
  await act(async () => tree.unmount());
  await act(async () => { tree = create(view); });
  await press('Preview');
  assert.ok(text().includes(objective));
  assert.ok(text(tree.root.findByProps({ testID: 'assessment-preview-question-1' })).includes(second));
  assert.ok(text(tree.root.findByProps({ testID: 'assessment-preview-question-2' })).includes(first));
  assert.ok(!text().includes('Updated source prompt'));
  await press('Start round');
  assert.ok(text().includes('Question 1 · Retries'));
  assert.ok(text().includes(second));
  assert.ok(!text().includes(first));
  t.diagnostic(`Reopened objective: ${objective} Frozen order: 1. ${second} 2. ${first} Round opened on: ${second}`);
});

test('authors an open response, moves it ahead of a saved card, and withholds the rubric until debrief', async (t) => {
  const hostUrl = 'http://127.0.0.1:8000';
  const prompt = 'How would you prevent a duplicate charge after a timeout?';
  const publicCriteria = 'Explain how the retry preserves the original operation.';
  const rubric = 'Full credit requires reuse of the original idempotency key.';
  const skill = { id: 'Safe retries', label: 'Safe retries' };
  const savedPrompt = 'When should a request time out?';
  const createdAt = '2026-01-01T00:00:00.000Z';
  const card: BankEntry = {
    card: { id: 'saved-card', lessonId: 'lesson', questionId: 'timeout', questionVersion: 1, savedBy: 'learner',
      turnId: null, messageId: null, reason: null, note: null, sequence: 0, createdAt },
    lessonTitle: 'Request handling',
    question: { id: 'timeout', lessonId: 'lesson', version: 1, kind: 'open_text', criteria: { kind: 'open_text' },
      prompt: savedPrompt, author: 'tutor', turnId: null, createdAt, skill, hintCount: 0, topic: null, target: null },
    firstAttempt: null, attempts: 0, hints: 0, status: { status: 'unknown', attemptId: null, correctionId: null },
    correction: null, exchange: { turnId: null, messageId: null }, practice: [],
  };
  let saved: AssessmentVersion | undefined;
  let run: AssessmentRun | undefined;
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    if (url === `${hostUrl}/api/v1/bank`) return Response.json({ cards: [card] });
    if (url === `${hostUrl}/api/v1/assessments`) return Response.json({ questionnaires: saved ? [saved] : [], runs: [] });
    if (url === `${hostUrl}/api/v1/assessments/runs/round`) return Response.json(run);
    assert.equal(url, `${hostUrl}/api/v1/assessments/commands`);
    const command = JSON.parse(String(init?.body)) as AssessmentCommand;
    if (command.kind === 'save') {
      assert.deepEqual(command.questionnaire.items, [
        { kind: 'text', prompt, skill, publicCriteria, rubric }, { kind: 'bank', cardId: card.card.id },
      ]);
      saved = { ...command.questionnaire, id: 'questionnaire', version: 1, items: [
        { kind: 'text', prompt, skill, publicCriteria, hintCount: 0, canReveal: false },
        { kind: 'text', prompt: savedPrompt, skill, hintCount: 0, canReveal: false },
      ] };
      return Response.json({ kind: 'save', id: saved.id, version: saved.version });
    }
    if (command.kind === 'start') {
      assert.ok(saved);
      assert.equal(command.id, saved.id);
      assert.equal(command.version, saved.version);
      run = { id: 'round', assessmentId: saved.id, title: saved.title, version: saved.version, index: 0,
        state: 'active', revision: 1, completed: 0, skipped: 0, remaining: 2, readiness: null, skills: [], questionnaire: saved,
        responses: saved.items.map(() => ({ draft: null, state: 'pending', attempts: [], support: [], notes: [] })) };
    } else {
      assert.ok(run);
      assert.equal(command.kind, 'act');
      assert.deepEqual(command.action, { kind: 'finish' });
      run.state = 'finished';
      run.responses[0]!.rubric = rubric;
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
  const text = (node = tree.root) => node.findAllByType('NativeText').map((entry) => entry.children.join(''));
  const button = (label: string) => {
    const match = tree.root.findAllByType('NativePressable').find((node) => (node.props.accessibilityLabel ?? text(node).join('')) === label);
    assert.ok(match, `Missing button: ${label}`);
    return match;
  };
  const press = (label: string) => act(async () => {
    const control = button(label);
    assert.ok(!control.props.disabled, `Disabled button: ${label}`);
    await control.props.onPress();
  });
  const fill = (label: string, value: string) => act(async () => {
    tree.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label)!.props.onChangeText(value);
  });

  await press('New questionnaire');
  await fill('Title', 'Payment retries');
  await fill('Objective', 'Explain safe retry behavior.');
  await press(`Add card: ${savedPrompt}`);
  await press('Write an open-response question');
  await fill('Prompt', prompt);
  await fill('Skill', skill.label);
  await fill('Public evaluation criteria (optional)', publicCriteria);
  await fill('Private rubric', '  ');
  assert.ok(button('Add question').props.disabled);
  assert.ok(button('Save questionnaire').props.disabled);
  await fill('Private rubric', rubric);
  await press('Add question');
  assert.ok(text().indexOf(savedPrompt) < text().indexOf(prompt));
  await press('Move question 2 up');
  assert.ok(text().indexOf(prompt) < text().indexOf(savedPrompt));
  await press('Save questionnaire');
  await press('Preview');
  const first = text(tree.root.findByProps({ testID: 'assessment-preview-question-1' }));
  assert.ok(first.includes(prompt) && first.includes(publicCriteria));
  assert.ok(text(tree.root.findByProps({ testID: 'assessment-preview-question-2' })).includes(savedPrompt));
  assert.ok(!JSON.stringify(tree.toJSON()).includes(rubric));
  await press('Start round');
  assert.ok(text().includes('Question 1 · Safe retries') && text().includes(prompt) && text().includes(publicCriteria));
  assert.ok(!JSON.stringify(tree.toJSON()).includes(rubric));
  await press('Finish early');
  await press('Finish round and open debrief');
  assert.ok(text().includes(rubric));
  t.diagnostic(`Saved and started in order: 1. ${prompt} 2. ${savedPrompt} Public criteria visible in preview and round: ${publicCriteria} Private rubric appeared only in debrief.`);
});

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
