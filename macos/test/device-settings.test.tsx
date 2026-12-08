import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, DEFAULT_APPEARANCE } from '@learnt/protocol';
import { NativeLibraryData } from '../src/DataSettings';
import { Settings } from '../src/Settings';
import { colors } from '../src/theme';
import { NativeModules } from './notebook-native';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('Mac device settings reports authenticated readiness while Settings is unavailable', async (t) => {
  const hostUrl = 'http://127.0.0.1:8176';
  let finishSettings!: (response: Response) => void;
  const settings = new Promise<Response>((resolve) => { finishSettings = resolve; });
  const outcomes = [
    Response.json({ host: { reachable: true }, database: { readable: false }, provider: { ready: false, demo: false } }),
    Response.json({ error: { code: 'internal', message: 'Database fault' } }, { status: 500 }),
    Response.json({ error: { code: 'not_found', message: 'Not found' } }, { status: 404 }),
  ];
  let deviceRequests = 0;
  const api = createHostApi({
    baseUrl: hostUrl,
    fetch: async (url) => {
      switch (new URL(url).pathname) {
        case '/api/v1/settings': return settings;
        case '/api/v1/diagnostics': return outcomes.shift()!;
        case '/api/v1/devices':
          deviceRequests++;
          return Response.json({ devices: [], pairing: null, fingerprint: 'DEMO', lan: { enabled: false, urls: [] } });
        default: throw new Error(`Unexpected request ${url}`);
      }
    },
  });
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<Settings initialSection="devices" appearance={DEFAULT_APPEARANCE} colors={colors}
      change={() => {}} open={() => {}} conn={{ hostUrl, api }} />);
  });
  t.after(async () => { await act(async () => tree.unmount()); });
  const text = () => tree.root.findAllByType('NativeText').map((node) => node.children.join('')).join('\n');
  const button = (label: string) => {
    const found = tree.root.findAllByType('NativePressable').find((node) =>
      node.findByType('NativeText').children.join('') === label);
    assert.ok(found, `Missing button ${label}`);
    return found;
  };
  assert.equal(button('Pair a device').props.disabled, false);
  await act(async () => finishSettings(Response.json({}, { status: 500 })));
  assert.match(text(), /Settings from the Mac host are unavailable/);
  assert.match(text(), /Host · Reachable/);
  assert.match(text(), /Library database · Unable to read/);
  assert.match(text(), /Tutor provider · Unavailable/);
  assert.equal(button('Pair a device').props.disabled, true);
  for (const message of ['Host readiness is unavailable.', 'This host does not provide diagnostics.']) {
    await act(async () => button('Refresh readiness').props.onPress());
    assert.ok(text().includes(message));
    assert.doesNotMatch(text(), /Host · Reachable|Library database ·|Tutor provider ·|Database fault/);
    assert.equal(button('Pair a device').props.disabled, true);
  }
  assert.equal(deviceRequests, 1);
});

test('Mac library export uses the library and window that opened Settings', async (t) => {
  const hostUrl = 'http://127.0.0.1:8177';
  const windowId = 'readonly-fixture-window';
  const exports: string[][] = [];
  Object.assign(NativeModules.LearntLaunch, {
    exportLibrary: async (origin: string, window: string) => {
      exports.push([origin, window]);
      return 'fixture.zip';
    },
  });
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url) => Response.json(
    new URL(url).pathname === '/api/v1/lessons' ? { lessons: [] } : {
      location: 'Fixture library', databaseBytes: 0, imageBytes: 0, otherAssetBytes: 0, assets: [],
    },
  ) });
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<NativeLibraryData conn={{ hostUrl, api }} locked={false} palette={colors} scale={1} windowId={windowId} />);
  });
  t.after(async () => { await act(async () => tree.unmount()); });
  const button = tree.root.findAllByType('NativePressable').find((node) =>
    node.props.accessibilityRole === 'button' && node.findByType('NativeText').children.join('') === 'Export ZIP');
  assert.ok(button);
  assert.equal(button.props.disabled, false);
  await act(async () => button.props.onPress());
  assert.deepEqual(exports, [[hostUrl, windowId]]);
});
