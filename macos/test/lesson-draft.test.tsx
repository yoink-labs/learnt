import assert from 'node:assert/strict';
import { test } from 'node:test';
import React, { createRef } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, type ReadingState, type ReadingUpdate, type TranscriptAnchor } from '@learnt/protocol';
import type { HostConnection } from '../src/host';
import { EquationTools, type EquationEditorHandle } from '../src/math/EquationTools';
import { saveLocalLessonDrafts, useLessonDraft } from '../src/useLessonDraft';
import { useTranscriptPosition } from '../src/useTranscriptPosition';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('restores a matching Mac selection on return and accepts a newer legacy draft', async (t) => {
  const hostUrl = 'http://localhost:8123';
  const lessonId = 'lesson';
  const writes: ReadingUpdate[] = [];
  const positions = new Map<string, TranscriptAnchor | null>();
  let reading: ReadingState = {
    clientId: 'macos', lessonId, draft: 'Check these units', draftAt: 10, draftSelection: { start: 6, end: 11 },
    anchor: null, anchorAt: 0, openedAt: null, anchorFromOtherClient: false,
  };
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (_url, init) => {
    if (init?.method === 'PUT') {
      const update = JSON.parse(String(init.body)) as ReadingUpdate;
      writes.push(update);
      if (update.draft !== undefined && update.draftAt !== undefined && update.draftAt > reading.draftAt) {
        reading = { ...reading, draft: update.draft, draftAt: update.draftAt, draftSelection: update.draftSelection ?? null };
      }
    }
    return Response.json(reading);
  } });
  const conn: HostConnection = {
    hostUrl, api, openSocket: () => { throw new Error('Unexpected socket'); },
    imageSource: () => { throw new Error('Unexpected image'); },
  };
  const editor = createRef<EquationEditorHandle>();
  let composer: ReturnType<typeof useLessonDraft>;
  let transcript: ReturnType<typeof useTranscriptPosition>;
  function Composer() {
    composer = useLessonDraft(conn, lessonId, true);
    transcript = useTranscriptPosition(conn, lessonId, 'window', positions);
    return <EquationTools ref={editor} text={composer.draft} selection={composer.selection} limit={200}
      onChange={composer.change} onClose={() => {}} />;
  }
  let tree: ReactTestRenderer;
  const open = async () => { await act(async () => { tree = create(<Composer />); }); };
  const leave = async () => { await act(async () => tree.unmount()); };
  t.after(leave);

  await open();
  assert.equal(composer!.draft, 'Check these units');
  assert.deepEqual(composer!.selectionOverride, { start: 6, end: 11 });
  await act(async () => editor.current!.open());
  assert.equal(tree.root.findByProps({ accessibilityLabel: 'LaTeX' }).props.value, 'these');
  await act(async () => tree.root.findByProps({ accessibilityLabel: 'Cancel equation' }).props.onPress());
  await act(async () => composer.select({ start: 12, end: 17 }, true));
  assert.equal(composer!.selectionOverride, undefined);
  const anchor = { messageId: null, offset: 20, atEnd: false };
  transcript!.note(anchor);
  transcript!.flush();
  await saveLocalLessonDrafts(conn);
  assert.deepEqual(writes.map(({ clientId, anchor, draftSelection }) => ({ clientId, anchor, draftSelection })), [
    { clientId: 'macos_window', anchor, draftSelection: undefined },
    { clientId: 'macos', anchor: undefined, draftSelection: { start: 12, end: 17 } },
  ]);
  assert.deepEqual(reading.draftSelection, { start: 12, end: 17 });
  await leave();
  await open();
  assert.deepEqual(composer!.selectionOverride, { start: 12, end: 17 });

  await leave();
  reading = { ...reading, draft: 'Short', draftAt: reading.draftAt + 1, draftSelection: undefined };
  await open();
  assert.equal(composer!.draft, 'Short');
  assert.deepEqual(composer!.selectionOverride, { start: 5, end: 5 });
  await act(async () => composer.sent(composer.revision(), true));
  await saveLocalLessonDrafts(conn);
  assert.equal(reading.draft, '');
  assert.equal(reading.draftSelection, null);

  await act(async () => composer.change('Sent from another window'));
  const pending = composer!;
  const cutoff = pending.revision();
  await leave();
  reading = { ...reading, draft: '', draftSelection: null };
  await open();
  assert.equal(composer!.draft, '');
  assert.deepEqual(composer!.selectionOverride, { start: 0, end: 0 });
  await act(async () => composer.change('Edited after remount'));
  await act(async () => composer.select({ start: 2, end: 5 }, true));
  await act(async () => pending.sent(cutoff));
  await saveLocalLessonDrafts(conn);
  assert.equal(reading.draft, 'Edited after remount');
  assert.deepEqual(reading.draftSelection, { start: 2, end: 5 });

  const sending = composer!;
  const sentAt = sending.revision();
  await leave();
  await open();
  reading = { ...reading, draft: '', draftSelection: null };
  await act(async () => sending.sent(sentAt));
  assert.equal(composer!.draft, '');
  assert.equal(composer!.revision(), sentAt);
});
