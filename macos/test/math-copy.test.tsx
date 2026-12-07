import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React, { type ReactElement } from 'react';
import { Clipboard, Platform } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { SavedPractice } from '@learnt/protocol';
import { PracticeView } from '../src/PracticeView';
import { practiceShelf } from '../src/practiceStorage';
import { Prose } from '../src/markdown/Prose';
import { MathText } from '../src/math/MathText';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const inline = String.raw`\frac{ 1 }{2} + \text{\$3}`;
const block = '\n  x = 1 \\\\\n  y = x + 2\n';
const wideBlock = block.replace('y = x + 2', Array(40).fill('x').join(' + '));
const source = `Use $${inline}$ here.\n\n$$${block}$$`;

async function mount(t: TestContext, element: ReactElement) {
  const clipboard: string[] = [];
  t.mock.method(Clipboard, 'setString', (value: string) => clipboard.push(value));
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(element); });
  t.after(async () => { await act(async () => tree.unmount()); });
  const buttons = () => tree.root.findAllByType('NativePressable')
    .filter((node) => node.props.accessibilityLabel === 'Copy LaTeX');
  return { tree, buttons, clipboard };
}

for (const [name, Renderer] of [['Markdown prose', Prose], ['plain math text', MathText]] as const) {
  test(`${name} copies the original inline and block LaTeX`, async (t) => {
    const { tree, buttons, clipboard } = await mount(t, <Renderer text={source} copy />);
    const [inlineButton, blockButton] = buttons();
    assert.equal(buttons().length, 2);
    assert.ok(inlineButton);
    assert.ok(blockButton);
    assert.equal(inlineButton.props.accessibilityRole, 'button');
    const viewport = tree.root.findByType('NativeScrollView');
    assert.equal(viewport.props.horizontal, true);
    assert.equal(viewport.findAllByType('NativePressable').length, 0);
    assert.ok(viewport.findByProps({ accessibilityLabel: block }).props.accessible);
    assert.equal(viewport.findAllByProps({ accessibilityLabel: inline }).length, 0);
    assert.ok(tree.root.findByProps({ accessibilityLabel: inline }).props.accessible);
    assert.deepEqual(clipboard, []);
    await act(async () => inlineButton.props.onPress());
    await act(async () => blockButton.props.onPress());
    assert.deepEqual(clipboard, [inline, block]);
    assert.deepEqual(buttons().map((button) => button.findByType('NativeText').children.join('')), ['Copied', 'Copied']);
  });
}

test('prose copy is opt-in and skips streaming, literal code, and equation fallbacks', async (t) => {
  const { tree, buttons, clipboard } = await mount(t, <Prose text={source} />);
  assert.equal(buttons().length, 0);
  await act(async () => tree.update(<Prose text={source} copy provisional />));
  assert.equal(buttons().length, 0);
  const fallback = '```tex\n$$z$$\n```\n\n`$x$` and $\\unknowncommand{x}$\n\n$unfinished';
  await act(async () => tree.update(<Prose text={fallback} copy />));
  assert.equal(buttons().length, 0);
  const text = tree.root.findAllByType('NativeText').map((node) => node.children.join('')).join('\n');
  assert.match(text, /Invalid equation/);
  assert.match(text, /Unclosed equation/);
  assert.deepEqual(clipboard, []);
});

test('a wide block keeps its copy action outside the horizontal viewport', async (t) => {
  const { tree, buttons, clipboard } = await mount(t, <Prose text={`$$${wideBlock}$$`} copy />);
  const viewport = tree.root.findByType('NativeScrollView');
  assert.equal(viewport.props.horizontal, true);
  assert.ok(viewport.findByProps({ accessibilityLabel: wideBlock }));
  assert.equal(viewport.findAllByType('NativePressable').length, 0);
  await act(async () => buttons()[0]!.props.onPress());
  assert.deepEqual(clipboard, [wideBlock]);
});

test('copy feedback expires and resets immediately on source replacement', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { tree, buttons, clipboard } = await mount(t, <Prose text="$x$" copy />);
  const button = () => buttons()[0]!;
  await act(async () => button().props.onPress());
  assert.equal(button().props.accessibilityValue.text, 'Copied');
  await act(async () => tree.update(<Prose text="$y$" copy />));
  assert.equal(button().props.accessibilityValue, undefined);
  await act(async () => button().props.onPress());
  await act(async () => t.mock.timers.tick(2000));
  assert.equal(button().props.accessibilityValue, undefined);
  assert.deepEqual(clipboard, ['x', 'y']);
});

test('downloaded practice enables prompt and explanation copy only on Mac', async (t) => {
  const packs: SavedPractice[] = [{
    download: { id: 'pack', goal: 'Algebra', fingerprint: 'local', assets: {}, questions: [{
      cardId: 'card', version: 1, lesson: 'Variables', skill: 'Solve', suggested: true,
      kind: 'numeric', prompt: `Use $${inline}$`, explanation: `$$${block}$$`, assets: [], objects: [],
      criteria: { kind: 'numeric', value: 1, tolerance: 0 },
    }] },
    progress: { card: { revealed: true } },
  }];
  t.mock.method(practiceShelf, 'snapshot', () => packs);
  t.mock.method(practiceShelf, 'load', async () => {});
  const { tree, clipboard, buttons } = await mount(t, <PracticeView onClose={() => {}} />);
  const open = tree.root.findAllByType('NativePressable').find((button) =>
    button.findAllByType('NativeText').some((label) => label.children.join('') === 'Open practice'));
  assert.ok(open);
  await act(async () => open.props.onPress());
  for (const button of buttons()) await act(async () => button.props.onPress());
  assert.deepEqual(clipboard, [inline, block]);
  // The phone resolves a different Expression. Verify its shared caller leaves copy disabled.
  t.mock.property(Platform, 'OS', 'ios');
  await act(async () => tree.update(<PracticeView onClose={() => {}} />));
  assert.ok(tree.root.findByProps({ accessibilityLabel: block }));
  assert.equal(buttons().length, 0);
});
