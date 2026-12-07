import assert from 'node:assert/strict';
import { test } from 'node:test';
import React, { createRef, useRef } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Settings } from '../src/Settings';
import { DEFAULT_MAC_SHORTCUTS, readMacAppearance } from '../src/appearance';
import { EquationTools, type EquationEditorHandle } from '../src/math/EquationTools';
import { colors } from '../src/theme';
import { useMacAppearance } from '../src/useMacAppearance';
import { NativeModules, nativeEvent } from './notebook-native';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('edits and restores local Appearance with the host unreachable', async (t) => {
  let saved = JSON.stringify({ split: 42, theme: 'dark' });
  let capturing = false;
  const actions: string[] = [];
  Object.assign(NativeModules, { LearntLaunch: {
    readAppearance: async () => saved,
    writeAppearance: (value: string) => { saved = value; },
    captureShortcut: (active: boolean) => { capturing = active; },
  } });
  const editor = createRef<EquationEditorHandle>();
  function Harness({ settings }: { settings: boolean }) {
    const { appearance, change, capture } = useMacAppearance(() => {}, (action) => {
      actions.push(action);
      if (action === 'equation') editor.current?.open();
    });
    const selection = useRef(null);
    return settings
      ? <Settings conn={null} initialSection="appearance" appearance={appearance} change={change} open={() => {}}
        colors={colors} macShortcuts={appearance.shortcuts} captureShortcut={capture} />
      : <EquationTools ref={editor} text="" limit={200} selection={selection} mathKeyboard={appearance.mathKeyboard}
        onChange={() => {}} onClose={() => {}} />;
  }
  let tree!: ReactTestRenderer;
  const restart = async (settings: boolean) => {
    await act(async () => tree?.unmount());
    await act(async () => { tree = create(<Harness settings={settings} />); });
  };
  const show = async (settings: boolean) => {
    await act(async () => tree.update(<Harness settings={settings} />));
  };
  t.after(async () => { await act(async () => tree.unmount()); });
  const label = (accessibilityLabel: string) => tree.root.findByProps({ accessibilityLabel });
  const key = async (event: unknown) => { await act(async () => nativeEvent('LearntKeyboard', event)); };
  const press = async (name: string) => { await act(async () => label(name).props.onPress()); };
  const text = () => tree.root.findAllByType('NativeText').map((node) => node.children.join('')).join('\n');

  await restart(true);
  await act(async () => label('Search settings').props.onChangeText('default chat and canvas split'));
  assert.ok(tree.root.findAllByType('NativeText').some((node) => node.children.join('') === 'Appearance'));
  assert.equal(label('Default chat and canvas split, chat percentage').props.value, '42');
  assert.equal(label('On-screen math keyboard').props.value, false);
  await act(async () => label('Default chat and canvas split, chat percentage').props.onChangeText('80'));
  assert.equal(readMacAppearance(saved).split, 42);
  await act(async () => label('Default chat and canvas split, chat percentage').props.onChangeText('55'));
  await act(async () => label('On-screen math keyboard').props.onValueChange(true));

  await press('Rebind Open equation editor');
  assert.equal(capturing, true);
  await key({ key: 'Mod+K' });
  assert.match(text(), /already has an action/);
  await key({ key: 'Mod+Q' });
  assert.match(text(), /available Command shortcut/);
  await key({ cancel: true });
  assert.equal(capturing, false);
  assert.equal(readMacAppearance(saved).shortcuts.equation, DEFAULT_MAC_SHORTCUTS.equation);
  await press('Rebind Open equation editor');
  await key({ action: 'settings' });
  assert.deepEqual(actions, []);
  await key({ key: 'Mod+Shift+J' });

  await restart(true);
  assert.equal(label('Default chat and canvas split, chat percentage').props.value, '55');
  assert.equal(label('On-screen math keyboard').props.value, true);
  assert.match(text(), /⌘ ⇧ J/);
  assert.equal(readMacAppearance(saved).theme, 'dark');

  await show(false);
  await key({ action: 'equation' });
  assert.ok(label('LaTeX'));
  assert.ok(label('On-screen math keyboard'));
  await press('Fraction');
  assert.equal(label('LaTeX').props.value, '\\frac{a}{b}');
  await show(true);
  await act(async () => label('On-screen math keyboard').props.onValueChange(false));
  await press('Reset all to defaults');
  assert.equal(readMacAppearance(saved).split, 55);
  assert.deepEqual(readMacAppearance(saved).shortcuts, DEFAULT_MAC_SHORTCUTS);
  await show(false);
  await key({ action: 'equation' });
  assert.ok(label('LaTeX'));
  assert.equal(tree.root.findAllByProps({ accessibilityLabel: 'Fraction' }).length, 0);
  await act(async () => label('LaTeX').props.onChangeText('x+1'));
  assert.equal(label('LaTeX').props.value, 'x+1');
});
