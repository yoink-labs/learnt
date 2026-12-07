import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { ReadingUpdate, TranscriptAnchor } from '@learnt/protocol';
import type { HostConnection } from '../src/host';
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
