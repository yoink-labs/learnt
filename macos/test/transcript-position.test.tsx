import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DEFAULT_APPEARANCE, createHostApi, type Attempt, type CorrectObservationCommand, type HintEvidence, type LessonObservations, type Observation, type Question,
  type LessonSnapshot, type ReadingState, type ReadingUpdate,
  type ServerFrame, type SocketLike, type TranscriptAnchor } from '@learnt/protocol';
import type { HostConnection } from '../src/host';
import { LessonView } from '../src/LessonView';
import { colors } from '../src/theme';
import { useTranscriptPosition } from '../src/useTranscriptPosition';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('Mac windows seed from saved reading state and flush separate anchor-only writes', async () => {
  const saved: TranscriptAnchor = { messageId: null, offset: 180, atEnd: false };
  const first: TranscriptAnchor = { messageId: 'exchange-a', offset: 5, atEnd: false };
  const second: TranscriptAnchor = { messageId: 'exchange-b', offset: 17, atEnd: false };
  const reads: string[] = [];
  const writes: ReadingUpdate[] = [];
  const conn = {
    api: {
      reading: async (_lesson: string, clientId: string) => {
        reads.push(clientId);
        return { anchor: saved, anchorAt: 10, draft: 'Shared draft', draftAt: 11 };
      },
      saveReading: async (_lesson: string, update: ReadingUpdate) => { writes.push(update); },
    },
  } as unknown as HostConnection;
  const positionsA = new Map<string, TranscriptAnchor | null>();
  const positionsB = new Map<string, TranscriptAnchor | null>();

  async function mount(id: string, positions: Map<string, TranscriptAnchor | null>) {
    let view: ReturnType<typeof useTranscriptPosition>;
    let root: ReactTestRenderer;
    function Window() {
      view = useTranscriptPosition(conn, 'lesson', id, positions);
      return null;
    }
    await act(async () => { root = create(<Window />); });
    return {
      get initial() { return view.initial; },
      note: (anchor: TranscriptAnchor) => view.note(anchor),
      close: () => act(async () => root.unmount()),
    };
  }

  const a = await mount('a', positionsA);
  const b = await mount('b', positionsB);
  assert.deepEqual(a.initial, saved);
  assert.deepEqual(b.initial, saved);
  a.note(first);
  b.note(second);
  await a.close();
  await b.close();
  assert.deepEqual(writes.map(({ anchorAt, ...update }) => update), [
    { clientId: 'macos_a', anchor: first },
    { clientId: 'macos_b', anchor: second },
  ]);
  const returned = await mount('a', positionsA);
  assert.deepEqual(returned.initial, first);
  assert.deepEqual(reads, ['macos_a', 'macos_b']);
  await returned.close();
});

test('Mac chat keeps an older turn and draft in place until Return to latest resumes following', async (t) => {
  const lessonId = 'demo-transcript';
  const stamp = '2026-12-07T12:00:00.000Z';
  const draft = 'How would I check my result?';
  const selection = { start: 12, end: 17 };
  const positions = new Map<string, TranscriptAnchor | null>();
  const reading: ReadingState = {
    lessonId, clientId: 'macos', draft, draftAt: 1, draftSelection: selection,
    anchor: null, anchorAt: 0, openedAt: stamp, anchorFromOtherClient: false,
  };
  const snapshot: LessonSnapshot = {
    schemaVersion: 1, latestSequence: 3, objects: [],
    lesson: { id: lessonId, title: 'Checking fractions', createdAt: stamp, updatedAt: stamp, latestSequence: 3 },
    turns: [],
    messages: [
      { id: 'older-question', lessonId, turnId: 'first', author: 'learner', text: 'How do fractions work?', createdAt: stamp },
      { id: 'older-reply', lessonId, turnId: 'first', author: 'tutor', text: 'Start with equal parts.', createdAt: stamp },
    ],
  };
  const writes: ReadingUpdate[] = [];
  const hostUrl = 'http://127.0.0.1:8000';
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    switch (new URL(String(url)).pathname.split('/').at(-1)) {
      case 'snapshot': return Response.json(snapshot);
      case 'explorations': return Response.json({ origin: null, branches: [], suggestions: {}, pending: null });
      case 'reading':
        if (init?.method === 'PUT') writes.push(JSON.parse(String(init.body)));
        return Response.json(reading);
      default: return new Response(null, { status: 404 });
    }
  } });
  const socket: SocketLike = { onopen: null, onmessage: null, onclose: null, send() {}, close() {} };
  const conn: HostConnection = {
    hostUrl, api, openSocket: () => socket, imageSource() { throw new Error('Unexpected image'); },
  };
  const deliver = (frame: ServerFrame) => socket.onmessage!({ data: JSON.stringify(frame) });
  const endScrolls: { animated: boolean }[] = [];
  const positionScrolls: number[] = [];
  let tree: ReactTestRenderer;
  await act(async () => {
    tree = create(<LessonView conn={conn} lessonId={lessonId} windowId="window" positions={positions}
      onOpen={() => {}} onStudy={() => {}} colors={colors} scale={1}
      appearance={{ ...DEFAULT_APPEARANCE, reducedMotion: true }} settingsOpen={false} />, {
      createNodeMock: (element) => element.props.testID === 'lesson-transcript' ? {
        scrollToEnd: (options: { animated: boolean }) => endScrolls.push(options),
        scrollTo: ({ y }: { y: number }) => positionScrolls.push(y),
      } : null,
    });
  });
  const scroller = () => tree.root.findByProps({ testID: 'lesson-transcript' });
  const returnAction = () => tree.root.findAllByProps({ accessibilityLabel: 'Return to latest' });
  const assertDraft = () => {
    const composer = tree.root.findByProps({ testID: 'composer' });
    assert.equal(composer.props.value, draft);
    assert.deepEqual(composer.props.selection, selection);
  };
  const scroll = (y: number, height: number) => scroller().props.onScroll({ nativeEvent: {
    contentOffset: { y }, layoutMeasurement: { height: 300 }, contentSize: { height },
  } });
  const resize = (height: number) => scroller().props.onContentSizeChange(640, height);
  let sequence = snapshot.latestSequence;
  const commitReply = async (text: string, height: number) => {
    const id = `reply-${++sequence}`;
    await act(async () => deliver({ kind: 'event', event: {
      schemaVersion: 1, sequence, lessonId, commandId: null, type: 'turn.completed',
      result: {
        turn: { id, lessonId, status: 'completed', learnerMessageId: 'older-question', adapter: 'demo',
          model: null, createdAt: stamp, completedAt: stamp },
        message: { id, lessonId, turnId: id, author: 'tutor', text, createdAt: stamp },
      },
    } }));
    await act(async () => resize(height));
    assert.ok(tree.root.findAllByProps({ testID: 'tutor-message' }).at(-1)?.findAll(
      (node) => node.type === 'NativeText' && node.children.includes(text),
    ).length);
  };
  try {
    await act(async () => {
      deliver({ kind: 'subscribed', lessonId, latestSequence: sequence });
      const olderTurn = tree.root.findAllByType('NativeView').find((node) => node.props.collapsable === false && node.props.onLayout);
      assert.ok(olderTurn);
      olderTurn.props.onLayout({ nativeEvent: { layout: { y: 40 } } });
      resize(900);
      scroll(56, 900);
    });
    const olderPlace = { messageId: 'older-question', offset: 16, atEnd: false };
    assert.deepEqual(positions.get(lessonId), olderPlace);
    assert.equal(returnAction().length, 0);
    assert.equal(endScrolls.length, 1);

    await commitReply('Compare the denominators first.', 1050);
    assert.deepEqual(positions.get(lessonId), olderPlace);
    assert.deepEqual(positionScrolls, []);
    assert.equal(endScrolls.length, 1);
    assertDraft();
    assert.equal(returnAction().length, 1);
    assert.equal(returnAction()[0].props.accessibilityRole, 'button');

    await act(async () => returnAction()[0].props.onPress());
    assert.equal(returnAction().length, 0);
    assert.deepEqual(positions.get(lessonId), { messageId: null, offset: 0, atEnd: true });
    assert.equal(endScrolls.length, 2);
    assertDraft();

    await commitReply('Try one more example.', 1200);
    assert.deepEqual(endScrolls, [{ animated: false }, { animated: false }, { animated: false }]);
    assert.equal(returnAction().length, 0);
    assertDraft();

    await act(async () => scroll(56, 1200));
    await commitReply('Check the numerator next.', 1350);
    assert.equal(returnAction().length, 1);
    await act(async () => scroll(1050, 1350));
    assert.equal(returnAction().length, 0);
    assertDraft();
  } finally {
    await act(async () => tree.unmount());
  }
  assert.ok(writes.some(({ anchor }) => anchor?.atEnd));
  assert.ok(writes.every(({ draft: savedDraft }) => savedDraft === undefined));
});

test('Mac chat keeps cited evidence and the draft through stale review and a lost correction receipt', async (t) => {
  const lessonId = 'demo-evidence';
  const stamp = '2026-12-07T12:00:00.000Z';
  const skill = { id: 'fractions.common-denominator', label: 'Finding a common denominator' };
  const question: Question = {
    id: 'fractions-question', lessonId, version: 2, kind: 'open_text', skill, topic: 'fractions',
    prompt: 'Explain how you would add one third and one sixth.', criteria: { kind: 'open_text' }, hintCount: 1,
    author: 'tutor', turnId: 'introduce', createdAt: stamp, target: null,
  };
  const hint: HintEvidence = {
    id: 'hint', lessonId, questionId: question.id, questionVersion: question.version, kind: 'hint', author: 'learner',
    level: 1, text: 'Rewrite one third as two sixths before adding.', turnId: null, messageId: null, sequence: 5, createdAt: stamp,
  };
  const first: Attempt = {
    id: 'first-answer', lessonId, questionId: question.id, questionVersion: question.version, number: 1, selected: [],
    canvasSequence: 4, objectRevisions: {}, assistance: [], result: { kind: 'open_text', status: 'ungraded', correct: false, feedback: 'Answer saved.' },
    answer: 'I would add the denominators.', submittedAt: stamp, revisionOf: null, sequence: 4,
  };
  const revision: Attempt = {
    ...first, id: 'revised-answer', number: 2, answer: 'Two sixths plus one sixth is three sixths.',
    assistance: [{ kind: 'hint', evidenceId: hint.id, level: 1 }], canvasSequence: 6, sequence: 6, revisionOf: first.id,
  };
  const observation: Observation = {
    id: 'observed-step', lessonId, kind: 'observation', topic: 'fractions', skill, questionId: question.id,
    interpretation: 'You found the common denominator after a hint.', status: 'with_help', unresolvedStep: 'Choose the denominator independently.',
    evidence: [{ kind: 'attempt', id: revision.id }, { kind: 'evidence', id: hint.id }], said: null, author: 'tutor',
    turnId: 'earlier-feedback', messageId: null, supersedes: null, sequence: 7, createdAt: stamp,
  };
  const snapshot: LessonSnapshot = {
    schemaVersion: 1, latestSequence: 10, objects: [], turns: [],
    lesson: { id: lessonId, title: 'Adding fractions', createdAt: stamp, updatedAt: stamp, latestSequence: 10 },
    messages: [
      { id: 'feedback', lessonId, author: 'tutor', turnId: 'earlier-feedback', text: 'You used sixths after the hint.', createdAt: stamp },
      { id: 'recommendation', lessonId, author: 'tutor', turnId: 'practice', text: 'Try another pair with different denominators.', createdAt: stamp },
      { id: 'unrelated', lessonId, author: 'tutor', turnId: 'other', text: 'The lesson title is Adding fractions.', createdAt: stamp },
    ],
  };
  const data: LessonObservations = {
    lessonId, topics: ['fractions'], observations: [
      {
        current: observation, history: [], local: true, lessonTitle: snapshot.lesson.title,
        exchanges: [{ turnId: 'earlier-feedback', tutor: snapshot.messages[0],
          learner: { id: 'asked', lessonId, author: 'learner', turnId: 'earlier-feedback', text: 'Is it sixths?', createdAt: stamp } }],
        exercises: [{ questionId: 'new-question', turnId: 'practice', prompt: 'Add one fourth and one eighth.' }],
        evidence: [
          { ref: { kind: 'attempt', id: revision.id }, lessonId, attempt: revision, summary: 'Attempt 2 after hint 1' },
          { ref: { kind: 'evidence', id: hint.id }, lessonId, evidence: hint, summary: 'Hint 1 on finding a common denominator' },
        ],
      },
      {
        current: { ...observation, id: 'unrelated-observation', turnId: 'earlier-feedback', evidence: [],
          skill: { id: 'equivalence', label: 'Equivalent fractions' } },
        history: [], local: true, lessonTitle: snapshot.lesson.title, exchanges: [], exercises: [], evidence: [],
      },
    ],
  };
  const calls: string[] = [];
  const commands: CorrectObservationCommand[] = [];
  const receipts = new Map<string, { commandId: string; lessonId: string; sequence: number; result: { observation: Observation } }>();
  const revisedElsewhere: Observation = {
    ...observation, id: 'other-correction', kind: 'correction', author: 'learner', turnId: null,
    supersedes: observation.id, sequence: 11, status: 'with_help',
    interpretation: 'I opened the hint after choosing sixths.', said: 'I opened the hint after choosing sixths.',
  };
  const hostUrl = 'http://127.0.0.1:8000';
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    const route = path.replace(`/api/v1/lessons/${lessonId}`, '');
    calls.push(route);
    switch (route) {
      case '/snapshot': return Response.json(snapshot);
      case '/observations': return Response.json(data);
      case '/commands': {
        const command = JSON.parse(String(init?.body)) as CorrectObservationCommand;
        assert.equal(command.kind, 'observation.correct');
        commands.push(command);
        const receipt = receipts.get(command.commandId);
        if (receipt) return Response.json(receipt);
        const view = data.observations[0];
        if (command.observationId === observation.id) {
          // Another client has already corrected the interpretation on screen.
          view.history = [observation];
          view.current = revisedElsewhere;
          return Response.json({ error: { code: 'observation_superseded', current: revisedElsewhere } }, { status: 409 });
        }
        assert.equal(command.observationId, view.current.id);
        const saved: Observation = {
          ...view.current, id: 'mac-correction', supersedes: view.current.id, sequence: 12,
          said: command.said, interpretation: command.said, status: command.status!, unresolvedStep: null,
        };
        view.history.push(view.current);
        view.current = saved;
        receipts.set(command.commandId, { commandId: command.commandId, lessonId, sequence: saved.sequence, result: { observation: saved } });
        // The write commits but the receipt is cut off.
        return new Response('{', { status: 200 });
      }
      case '/explorations': return Response.json({ origin: null, branches: [], suggestions: {}, pending: null });
      case `/attempts/${revision.id}`: return Response.json({ attempt: revision, question, objects: [] });
      case `/attempts/${first.id}`: return Response.json({ attempt: first, question, objects: [] });
      default: return new Response(null, { status: 404 });
    }
  } });
  const socket: SocketLike = { onopen: null, onmessage: null, onclose: null, send() {}, close() {} };
  const conn: HostConnection = {
    hostUrl, api, openSocket: () => socket,
    imageSource() { throw new Error('Unexpected image'); },
  };
  const deliver = (frame: ServerFrame) => socket.onmessage!({ data: JSON.stringify(frame) });
  const recorded = (observation: Observation, commandId: string | null) => deliver({
    kind: 'event', event: { schemaVersion: 1, type: 'observation.recorded', lessonId, commandId,
      sequence: observation.sequence, result: { observation } },
  });
  let tree: ReactTestRenderer;
  const opened: unknown[][] = [];
  await act(async () => {
    tree = create(<LessonView conn={conn} lessonId={lessonId} windowId="window" positions={new Map()}
      onOpen={(...to) => opened.push(to)} onStudy={() => {}} colors={colors} scale={1} appearance={DEFAULT_APPEARANCE} settingsOpen={false} />);
  });
  t.after(() => act(async () => tree.unmount()));
  await act(async () => deliver({ kind: 'subscribed', lessonId, latestSequence: snapshot.latestSequence }));
  const [earlier, recommendation, unrelated] = tree.root.findAllByProps({ testID: 'tutor-message' });
  const buttons = (node: typeof tree.root, label: string) => node.findAllByType('NativePressable').filter((button) =>
    button.findAllByType('NativeText').some((text) => text.children.includes(label)));
  const label = 'Why does the tutor think this?';
  assert.ok(calls.includes('/observations'));
  assert.equal(buttons(earlier, label).length, 1);
  assert.equal(buttons(unrelated, label).length, 0);
  assert.equal(tree.root.findAllByProps({ testID: 'reply-evidence' }).length, 0);
  await act(async () => buttons(recommendation, label)[0].props.onPress());
  const panel = () => recommendation.findByProps({ testID: 'reply-evidence' });
  assert.equal(panel().findAllByProps({ testID: 'supporting-observation' }).length, 1);
  const hasText = (node: typeof tree.root, text: string) => node.findAllByType('NativeText').some((item) => item.children.join('') === text);
  assert.ok(hasText(panel(), skill.label));
  assert.ok(!hasText(panel(), 'Equivalent fractions'));
  assert.ok(hasText(panel(), 'Attempt 2 after hint 1'));
  const exchange = panel().findByProps({ testID: 'supporting-exchange' });
  assert.ok(hasText(exchange, 'You used sixths after the hint.'));
  await act(async () => buttons(exchange, 'Show exchange in chat')[0].props.onPress());
  assert.deepEqual(opened, [[lessonId, 'asked']]);

  const press = (text: string) => buttons(panel(), text)[0].props.onPress();
  await act(async () => press('Correct this interpretation'));
  const input = () => panel().findByProps({ accessibilityLabel: 'Correction wording' });
  const said = 'I found sixths on my own before opening the hint.';
  await act(async () => {
    input().props.onChangeText(said);
    press('Solved on your own');
  });
  await act(async () => press('Save correction'));
  assert.equal(commands.length, 1);
  assert.equal(input().props.value, said);
  assert.ok(hasText(panel(), revisedElsewhere.interpretation));
  assert.equal(buttons(panel(), 'Save correction').length, 0);
  assert.equal(receipts.size, 0);
  await act(async () => recorded(revisedElsewhere, null));
  assert.equal(input().props.value, said);
  assert.equal(buttons(panel(), 'Save correction').length, 0);
  await act(async () => press('Use current interpretation'));
  assert.equal(commands.length, 1);
  assert.equal(input().props.value, said);
  await act(async () => {
    const save = buttons(panel(), 'Save correction')[0].props.onPress;
    save();
    save();
  });
  assert.equal(commands.length, 2);
  assert.equal(commands[1].observationId, revisedElsewhere.id);
  assert.equal(commands[1].status, 'independent');
  assert.equal(input().props.value, said);
  assert.equal(input().props.editable, false);
  await act(async () => recorded(data.observations[0].current, commands[1].commandId));
  assert.equal(input().props.value, said);
  await act(async () => press('Retry saving correction'));
  assert.equal(commands.length, 3);
  assert.deepEqual(commands[2], commands[1]);
  assert.equal(receipts.size, 1);
  assert.equal(panel().findAllByProps({ accessibilityLabel: 'Correction wording' }).length, 0);
  assert.ok(hasText(panel(), 'You'));
  assert.ok(hasText(panel(), 'Tutor · Earlier interpretation'));
  assert.ok(hasText(panel(), observation.interpretation));
  assert.ok(hasText(panel(), `corrected: “${said}” — now read as: ${said}`));
  assert.deepEqual(data.observations[0].current.evidence, observation.evidence);

  await act(async () => buttons(panel(), 'Read hint 1')[0].props.onPress());
  assert.ok(hasText(panel().findByProps({ testID: 'cited-evidence-record' }), hint.text));
  await act(async () => buttons(panel(), 'Back to supporting observations')[0].props.onPress());
  await act(async () => buttons(panel(), 'Open submission 2')[0].props.onPress());
  assert.ok(hasText(panel().findByProps({ testID: 'evidence-submission' }), revision.answer!));
  assert.ok(hasText(panel(), question.prompt));
  assert.deepEqual(calls.filter((route) => route.startsWith('/attempts/')), [`/attempts/${revision.id}`]);
  await act(async () => buttons(panel(), 'Open previous submission')[0].props.onPress());
  assert.ok(hasText(panel().findByProps({ testID: 'evidence-submission' }), first.answer!));
  assert.deepEqual(calls.filter((route) => route.startsWith('/attempts/')), [`/attempts/${revision.id}`, `/attempts/${first.id}`]);
  await act(async () => buttons(recommendation, label)[0].props.onPress());
  assert.equal(recommendation.findAllByProps({ testID: 'reply-evidence' }).length, 0);
});
