import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import {
  createHostApi, DEFAULT_APPEARANCE, DEFAULT_PROMPT_ID, DEFAULT_PROMPT_TEXT,
  type PackagePreview, type PromptCollectionManifest, type SettingsCommand, type SettingsSnapshot,
} from '@learnt/protocol';
import catalog from '../../catalog/index.json';
import { CatalogView } from '../src/CatalogView';
import { Settings } from '../src/Settings';
import { colors } from '../src/theme';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const collection = catalog.promptCollections[0] as PromptCollectionManifest;
const lessonPack = catalog.packages.find(({ kind }) => kind === 'lesson-pack')!;

async function mount(t: TestContext, issues: string[] = []) {
  let saved: { filename: string; json: string } | undefined;
  let saveAttempt = 0;
  let chooseResult: string | null = null;
  const calls: string[] = [];
  const snapshot: SettingsSnapshot = {
    schemaVersion: 1, sequence: 0, host: 'Fixture Mac',
    profile: { displayName: '', description: '', timezone: 'UTC', availability: [0, 0, 0, 0, 0, 0, 0] },
    profileSetBy: { displayName: 'default', description: 'default', timezone: 'default', availability: 'default' },
    tutor: { adapter: 'fake', readiness: { ready: false, adapter: 'fake', provider: null, detail: null }, models: [] },
    routingSetBy: 'default', routes: [], defaultPromptId: DEFAULT_PROMPT_ID, defaultPromptSetBy: 'default',
    prompts: [{
      id: DEFAULT_PROMPT_ID,
      current: { title: 'Classroom tutor', text: DEFAULT_PROMPT_TEXT, version: 0, setBy: 'default', savedAt: null },
      history: [],
    }],
    focuses: [], lessons: [], focusInstructions: {}, account: { client: 'mac', webSessions: 0, macSessions: 1 },
  };
  const hostUrl = 'http://127.0.0.1:8144';
  const api = createHostApi({ baseUrl: hostUrl, fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    calls.push(path);
    switch (path) {
      case '/api/v1/catalog':
        return Response.json({ packages: [...catalog.packages, collection].map(
          ({ schemaVersion, kind, id, version, title, author, description }) => ({ schemaVersion, kind, id, version, title, author, description }),
        ) });
      case '/api/v1/catalog/preview': {
        assert.deepEqual(JSON.parse(String(init?.body)), { type: 'catalog', kind: collection.kind, id: collection.id, version: collection.version });
        return Response.json({ manifest: collection, issues, installedVersion: null, dependencies: [], token: 'fixture' } satisfies PackagePreview);
      }
      case '/api/v1/settings':
        return Response.json(snapshot);
      case '/api/v1/settings/instructions':
        return Response.json({ lessonId: null, focus: null, parts: [] });
      case '/api/v1/settings/commands': {
        const command = JSON.parse(String(init?.body)) as SettingsCommand;
        assert.equal(command.kind, 'prompt.import');
        assert.equal(command.expectedSequence, snapshot.sequence);
        assert.equal(new Set(command.prompts.map(({ id }) => id)).size, collection.prompts.length);
        assert.deepEqual(command.prompts.map(({ title, text }) => ({ title, text })), collection.prompts);
        for (const { id, title, text } of command.prompts) {
          snapshot.prompts.push({ id, current: { title, text, version: 1, setBy: 'learner', savedAt: null }, history: [] });
        }
        return Response.json({ sequence: ++snapshot.sequence });
      }
      default:
        assert.fail(`Unexpected host request: ${path}`);
    }
  } });
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<CatalogView api={api} colors={colors} scale={1} windowId="fixture-window"
      onLibraryChange={() => assert.fail('Unexpected lesson pack change')} onOpenLesson={() => assert.fail('Unexpected lesson navigation')}
      savePrompts={async (filename, json) => {
      saveAttempt++;
      if (saveAttempt === 1) return false;
      if (saveAttempt === 2) throw new Error('Destination could not be written.');
      saved = { filename, json };
      return true;
    }} />);
  });
  t.after(async () => { await act(async () => tree.unmount()); });

  return {
    calls, snapshot,
    get saved() { return saved; },
    text: () => tree.root.findAllByType('NativeText').map(({ children }) => children.join('')).join('\n'),
    async press(label: string) {
      const button = tree.root.findAllByType('NativePressable').find(({ props, children }) =>
        props.accessibilityLabel === label || children.some((child) => typeof child !== 'string' && child.children.join('') === label));
      assert.ok(button, `Missing button: ${label}`);
      assert.ok(!button.props.disabled);
      await act(async () => button.props.onPress());
    },
    async openPrompts() {
      await act(async () => tree.update(<Settings conn={{
        hostUrl, api, imageSource: () => { throw new Error('Unexpected image'); }, openSocket: () => { throw new Error('Unexpected socket'); },
      }} appearance={DEFAULT_APPEARANCE} change={() => {}} open={() => {}} colors={colors}
        initialSection="prompts" choosePromptFile={async () => chooseResult} />));
    },
    chooseFile: (json: string) => { chooseResult = json; },
    instructions: () => tree.root.findByProps({ accessibilityLabel: 'Prompt instructions' }).props.value,
  };
}

const previewCollection = `Preview ${collection.title}, version ${collection.version}, by ${collection.author}`;

test('previews, downloads and imports a teaching prompt collection without requesting a package installation', async (t) => {
  const view = await mount(t);
  assert.ok(view.text().includes(lessonPack.title));
  assert.ok(!view.text().includes(collection.title));
  await view.press('Prompt collections');
  assert.ok(!view.text().includes(lessonPack.title));
  await view.press(previewCollection);
  for (const { text } of collection.prompts) assert.ok(view.text().includes(text));
  for (const activity of collection.suggestedActivities!) assert.ok(view.text().includes(activity));
  for (const { title, minimumVersion } of collection.requiresPacks!) {
    assert.ok(view.text().includes(`${title} · v${minimumVersion} or later`));
  }

  await view.press('Download prompts');
  assert.equal(view.saved, undefined);
  assert.ok(!view.text().includes('Prompts downloaded.'));
  await view.press('Download prompts');
  assert.ok(view.text().includes('Destination could not be written.'));
  await view.press('Download prompts');
  assert.ok(view.text().includes('Prompts downloaded.'));
  assert.ok(!view.text().includes('Destination could not be written.'));
  const saved = view.saved!;
  assert.equal(saved.filename, `${collection.id}-${collection.version}.json`);
  assert.deepEqual(JSON.parse(saved.json), { prompts: collection.prompts });

  await view.openPrompts();
  await view.press('Import prompts from file');
  assert.equal(view.snapshot.sequence, 0);
  view.chooseFile(saved.json);
  await view.press('Import prompts from file');
  assert.ok(view.text().includes('2 prompts imported.'));
  assert.equal(view.instructions(), collection.prompts[0]!.text);
  await view.press(collection.prompts[1]!.title);
  assert.equal(view.instructions(), collection.prompts[1]!.text);
  assert.deepEqual(view.calls.filter((path) => path.startsWith('/api/v1/catalog')), ['/api/v1/catalog', '/api/v1/catalog/preview']);
  assert.equal(view.calls.filter((path) => path === '/api/v1/settings/commands').length, 1);
});

test('shows release issues and withholds the download action', async (t) => {
  const issue = 'This release failed content verification.';
  const view = await mount(t, [issue]);
  await view.press('Prompt collections');
  await view.press(previewCollection);
  assert.ok(view.text().includes('Download is blocked'));
  assert.ok(view.text().includes(issue));
  assert.ok(!view.text().includes('Download prompts'));
  assert.equal(view.saved, undefined);
});
