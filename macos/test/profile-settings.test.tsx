import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React, { type ComponentProps } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, DEFAULT_APPEARANCE, type SettingsCommand, type SettingsSnapshot } from '@learnt/protocol';
import { Settings } from '../src/Settings';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let port = 8000;

async function mount(t: TestContext) {
  const hostUrl = `http://127.0.0.1:${port++}`;
  const snapshot: SettingsSnapshot = {
    schemaVersion: 1, sequence: 0, host: 'Study Mac',
    profile: { displayName: '', description: '', timezone: 'UTC', availability: [0, 20, 0, 0, 0, 0, 0] },
    profileSetBy: { displayName: 'default', description: 'default', timezone: 'default', availability: 'learner' },
    tutor: { adapter: 'fake', readiness: { ready: false, adapter: 'fake', provider: null, detail: null }, models: [] },
    routingSetBy: 'default', routes: [], prompts: [], defaultPromptId: '', defaultPromptSetBy: 'default',
    focuses: [], lessons: [], focusInstructions: {}, account: { client: 'mac', webSessions: 0, macSessions: 1 },
  };
  const commands: SettingsCommand[] = [];
  let online = true;
  const api = createHostApi({
    baseUrl: hostUrl,
    fetch: async (url, init) => {
      if (!online) throw new Error('Offline');
      if (url === `${hostUrl}/api/v1/settings`) return Response.json(snapshot);
      assert.equal(url, `${hostUrl}/api/v1/settings/commands`);
      const command = JSON.parse(String(init?.body)) as SettingsCommand;
      commands.push(command);
      const reject = (status: number, message: string) => Response.json({ error: { message } }, { status });
      if (command.expectedSequence !== snapshot.sequence) return reject(409, 'Settings changed.');
      assert.equal(command.kind, 'profile.set');
      const { key, value } = command;
      if (key === 'timezone' && value === 'invalid/time') return reject(400, 'Enter an IANA timezone.');
      if (key === 'availability') {
        assert.ok(value === null || Array.isArray(value));
        snapshot.profile.availability = value ?? [0, 0, 0, 0, 0, 0, 0];
      } else {
        assert.ok(value === null || typeof value === 'string');
        snapshot.profile[key] = value ?? (key === 'timezone' ? 'UTC' : '');
      }
      snapshot.profileSetBy[key] = value === null ? 'default' : 'learner';
      return Response.json({ sequence: ++snapshot.sequence });
    },
  });
  const props: ComponentProps<typeof Settings> = {
    conn: { hostUrl, api, imageSource: () => { throw new Error('Unexpected image'); }, openSocket: () => { throw new Error('Unexpected socket'); } },
    appearance: DEFAULT_APPEARANCE, change() {}, open() {}, colors,
  };
  let tree: ReactTestRenderer | undefined;
  const reopen = async (section?: 'profile') => {
    await act(async () => tree?.unmount());
    await act(async () => { tree = create(<Settings {...props} initialSection={section} />); });
  };
  t.after(async () => { await act(async () => tree?.unmount()); });
  await reopen();
  const input = (label: string) => tree!.root.findByProps({ accessibilityLabel: label });
  const text = () => tree!.root.findAllByType('NativeText').map((node) => node.children.join('')).join('\n');
  const press = async (label: string) => {
    const button = tree!.root.findAllByType('NativePressable').find((node) => node.findByType('NativeText').children.join('') === label);
    assert.ok(button, `Missing button ${label}`);
    assert.equal(button.props.disabled, false);
    await act(async () => button.props.onPress());
  };
  const type = async (label: string, value: string) => { await act(async () => input(label).props.onChangeText(value)); };
  const blur = async (label: string) => { await act(async () => input(label).props.onBlur()); };
  const edit = async (label: string, value: string) => { await type(label, value); await blur(label); };
  return { snapshot, commands, reopen, input, text, press, type, blur, edit, setOnline: (value: boolean) => { online = value; } };
}

test('finds Profile by field name and saves all four fields through the host contract', async (t) => {
  const view = await mount(t);
  await view.type('Search settings', 'weekly availability');
  await view.press('Profile');
  assert.match(view.text(), /Library\nApp default/);
  await view.edit('Display name', 'Alex Rivera');
  await view.edit('About you', 'I learn from diagrams.\nShow me an example first.');
  await view.edit('Timezone', 'Europe/London');
  await view.edit('Monday study minutes', '45');
  await view.edit('Sunday study minutes', '60');
  assert.deepEqual(view.commands.map(({ expectedSequence, ...edit }) => edit.kind === 'profile.set' &&
    [expectedSequence, edit.key, edit.value]), [
    [0, 'displayName', 'Alex Rivera'],
    [1, 'description', 'I learn from diagrams.\nShow me an example first.'],
    [2, 'timezone', 'Europe/London'],
    [3, 'availability', [45, 20, 0, 0, 0, 0, 0]],
    [4, 'availability', [45, 20, 0, 0, 0, 0, 60]],
  ]);
  assert.equal(new Set(view.commands.map(({ commandId }) => commandId)).size, 5);

  await view.reopen('profile');
  assert.equal(view.input('Display name').props.value, 'Alex Rivera');
  assert.equal(view.input('About you').props.value, 'I learn from diagrams.\nShow me an example first.');
  assert.equal(view.input('Timezone').props.value, 'Europe/London');
  assert.equal(view.input('Sunday study minutes').props.value, '60');
  assert.match(view.text(), /Library\nSet by you/);
  await view.press('Reset timezone');
  await view.press('Reset availability');
  assert.equal(view.input('Timezone').props.value, 'UTC');
  assert.equal(view.input('Monday study minutes').props.value, '0');
  assert.equal(view.input('Tuesday study minutes').props.value, '0');
});

test('shows cached values and keeps an interrupted edit available after Retry', async (t) => {
  const view = await mount(t);
  await view.press('Profile');
  await view.edit('Display name', 'Alex');
  await view.type('Display name', 'Alex Rivera');
  view.setOnline(false);
  await view.blur('Display name');
  assert.match(view.text(), /Study Mac is unreachable\. Last seen /);
  assert.match(view.text(), /Profile · Locked/);
  assert.equal(view.input('Display name').props.value, 'Alex');
  assert.equal(view.input('Display name').props.editable, false);
  assert.equal(view.input('Tuesday study minutes').props.editable, false);
  await view.edit('Tuesday study minutes', '30');
  assert.equal(view.commands.length, 1);

  view.setOnline(true);
  await view.press('Retry');
  assert.equal(view.input('Display name').props.editable, true);
  assert.equal(view.input('Display name').props.value, 'Alex Rivera');
  assert.equal(view.commands.length, 1);
  await view.press('Save display name');
  assert.equal(view.snapshot.profile.displayName, 'Alex Rivera');

  view.setOnline(false);
  await view.reopen('profile');
  assert.equal(view.input('Display name').props.value, 'Alex Rivera');
  assert.equal(view.input('Display name').props.editable, false);
  assert.match(view.text(), /Study Mac is unreachable\. Last seen /);
});

test('keeps invalid input correctable and protects a newer host change from a stale edit', async (t) => {
  const view = await mount(t);
  await view.press('Profile');
  await view.edit('Timezone', 'invalid/time');
  assert.match(view.text(), /Enter an IANA timezone/);
  assert.equal(view.input('Timezone').props.value, 'invalid/time');
  await view.edit('Monday study minutes', '14.5');
  assert.match(view.text(), /Enter a whole number from 0 to 1440/);
  assert.equal(view.commands.length, 1);

  await view.type('Timezone', 'America/New_York');
  view.snapshot.profile.timezone = 'Europe/Paris';
  view.snapshot.sequence++;
  await view.blur('Timezone');
  assert.match(view.text(), /Settings changed while you were editing/);
  assert.equal(view.snapshot.profile.timezone, 'Europe/Paris');
  await view.press('Reload timezone');
  assert.equal(view.input('Timezone').props.value, 'Europe/Paris');
  await view.edit('Timezone', 'America/New_York');
  assert.equal(view.snapshot.profile.timezone, 'America/New_York');
});
