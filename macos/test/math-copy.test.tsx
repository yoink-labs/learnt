import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React, { type ReactElement } from 'react';
import { Clipboard } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Prose } from '../src/markdown/Prose';
import { MathText } from '../src/math/MathText';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const inline = String.raw`\frac{ 1 }{2} + \text{\$3}`;
const block = '\n  x = 1 \\\\\n  y = x + 2\n';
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
  const fallback = '`$x$` and $\\unknowncommand{x}$\n\n$unfinished';
  await act(async () => tree.update(<Prose text={fallback} copy />));
  assert.equal(buttons().length, 0);
  const text = tree.root.findAllByType('NativeText').map((node) => node.children.join('')).join('\n');
  assert.match(text, /Invalid equation/);
  assert.match(text, /Unclosed equation/);
  assert.deepEqual(clipboard, []);
});
