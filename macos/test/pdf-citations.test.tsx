import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { PdfCitations } from '../src/PdfCitations';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('keeps the exact selected PDF page expanded across a refreshed snapshot', async (t) => {
  const imageSource = (hash: string) => ({ uri: '/assets/' + hash, headers: { authorization: 'fixture' } });
  const snapshot = () => <PdfCitations citations={[1, 3].map(page => ({ page, name: 'Ropes.pdf', hash: 'abc' }))}
    imageSource={imageSource} textStyle={{}} />;
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(snapshot()); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const buttons = () => tree.root.findAllByType('NativePressable');
  await act(async () => buttons()[1]!.props.onPress());
  await act(async () => tree.update(snapshot()));
  const image = tree.root.findByType('NativeImage');
  assert.equal(image.props.accessibilityLabel, 'Ropes.pdf · page 3');
  assert.deepEqual(image.props.source, imageSource('abc'));
  assert.deepEqual(buttons().map(button => button.props.accessibilityState.expanded), [false, true]);
  await act(async () => buttons()[1]!.props.onPress());
  assert.equal(tree.root.findAllByType('NativeImage').length, 0);
});
