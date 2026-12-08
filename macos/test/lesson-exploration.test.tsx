import assert from 'node:assert/strict';
import { test } from 'node:test';
import React, { useState } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, DEFAULT_APPEARANCE, type Exploration, type ExplorationCommand, type LessonSnapshot,
  type SocketLike, type TranscriptAnchor, type ViewState } from '@learnt/protocol';
import type { HostConnection } from '../src/host';
import { LessonView } from '../src/LessonView';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

for (const hasSavedView of [true, false]) {
  test(`Explore here saves and returns with ${hasSavedView ? 'the Mac window view' : 'no saved window view'}`, async (t) => {
    const parentId = 'lesson';
    const branchId = 'detour';
    const windowId = '0CC844C4-3527-4D41-BB07-3807A783AED1';
    const clientId = 'macview_0cc844c4-3527-4d41-bb07-3807a783aed1';
    const stamp = '2026-12-07T12:00:00.000Z';
    const draft = 'How would I check my result?';
    const selection = { start: 12, end: 17 };
    const anchor = { id: 'first-question', lessonId: parentId, turnId: 'first-turn',
      author: 'learner' as const, text: 'How do fractions work?', createdAt: stamp };
    const view = { viewport: { x: -12, y: 50, zoom: 1.5 }, selectedObjectId: 'fraction-bar',
      selectedQuestionId: null, split: 0.42 };
    const savedView: ViewState = { clientId, lessonId: parentId, updatedAt: stamp, ...view };
    const branch: Exploration = { lessonId: branchId, parentId, anchor, canvasSequence: 3, title: 'Fractions detour', saved: false };
    const commands: Array<[string, ExplorationCommand]> = [];
    const viewReads: string[] = [];
    const hostUrl = 'http://127.0.0.1:8000';
    const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
      const { pathname, search } = new URL(String(url));
      const [, , , , id, endpoint, viewId] = pathname.split('/');
      const isParent = id === parentId;
      switch (endpoint) {
        case 'snapshot': {
          const lessonId = id!;
          const snapshot: LessonSnapshot = {
            schemaVersion: 1, latestSequence: 5, objects: [], turns: [],
            lesson: { id: lessonId, title: isParent ? 'Fraction bars' : branch.title, createdAt: stamp, updatedAt: stamp, latestSequence: 5 },
            messages: isParent ? [anchor, { ...anchor, id: 'later-question', text: 'What about mixed numbers?' }] : [],
          };
          return Response.json(snapshot);
        }
        case 'reading': return Response.json({
          draft: isParent ? draft : '', draftAt: 1, draftSelection: isParent ? selection : null,
          anchor: null, anchorAt: 0,
        });
        case 'views':
          viewReads.push(`${id}/${viewId}${search}`);
          return Response.json({ view: hasSavedView && isParent && viewId === clientId ? savedView : null });
        case 'explorations':
          if (init?.method === 'POST') {
            const command = JSON.parse(String(init.body)) as ExplorationCommand;
            commands.push([id!, command]);
            if (command.kind === 'exploration.save') branch.saved = true;
            return Response.json({ result: { lessonId: branchId, parentId } });
          }
          return Response.json({ origin: isParent ? null : branch, branches: isParent && branch.saved ? [branch] : [], suggestions: {}, pending: null });
        default: return new Response(null, { status: 404 });
      }
    } });
    const socket: SocketLike = { onopen: null, onmessage: null, onclose: null, send() {}, close() {} };
    const conn: HostConnection = {
      hostUrl, api, openSocket: () => socket, imageSource() { throw new Error('Unexpected image'); },
    };
    const positions = new Map<string, TranscriptAnchor | null>();
    function Window() {
      const [lessonId, open] = useState(parentId);
      return <LessonView key={lessonId} conn={conn} lessonId={lessonId} windowId={windowId} positions={positions}
        onOpen={open} onStudy={() => {}} colors={colors} scale={1} appearance={DEFAULT_APPEARANCE} settingsOpen={false} />;
    }
    let tree!: ReactTestRenderer;
    await act(async () => { tree = create(<Window />); });
    t.after(() => act(async () => tree.unmount()));
    const press = async (label: string, scope = tree.root) => {
      const button = scope.findAllByType('NativePressable').find((node) => node.children.some((child) =>
        typeof child !== 'string' && child.type === 'NativeText' && child.children.join('') === label));
      assert.ok(button, `Missing ${label}`);
      await act(async () => button.props.onPress());
    };
    const composer = () => tree.root.findByProps({ testID: 'composer' });

    assert.equal(composer().props.value, draft);
    await press('Explore here', tree.root.findAllByProps({ testID: 'learner-message' })[0]);
    assert.deepEqual(viewReads, [`${parentId}/${clientId}`]);
    const { commandId, ...start } = commands[0]![1];
    assert.ok(commandId);
    assert.deepEqual(start, { kind: 'exploration.start', messageId: anchor.id, ...(hasSavedView && { clientId, view }) });
    assert.equal(composer().props.value, '');

    await press('Save tangent & return');
    assert.deepEqual(commands.map(([id, command]) => [id, command.kind]), [
      [parentId, 'exploration.start'], [branchId, 'exploration.save'],
    ]);
    assert.equal(composer().props.value, draft);
    assert.deepEqual(composer().props.selection, selection);
  });
}
