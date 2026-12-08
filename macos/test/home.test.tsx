// Render the production Mac root with native controls replaced by test elements.
// All reads, commands, events and drafts use a real, isolated Demo host.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { MAX_PACK_FILE_BYTES, createHostApi, dueStudyItems, newCommandId, notebookBlockInput, studyDate,
  type AssessmentCommand, type AssessmentDraft, type CanvasObject, type KeepReplyCommand, type LessonPackManifest,
  type ObjectCommandResult, type PackageReceipt, type SaveCardCommand, type SaveCardResult, type SharedFocusBundle, type StudyCommand,
  type StudyCommandResult, type SubmitAnswerResult } from '@learnt/protocol';
import { AssessmentView } from '../src/AssessmentView';
import type { HostConnection } from '../src/host';
import type { HomeAttempt } from '../src/homeQuestionStorage';
import type { NativeClassroomProps } from '../src/LessonView';
import gridPack from '../../host/src/catalog/grid-pack.json';
import gridTool from '../../host/src/catalog/grid-tool.json';
import { API_PREFIX } from '@learnt/protocol';

const hostBundle = resolve('../host/dist/learnt.mjs');
const WebSocket = createRequire(hostBundle)('ws');
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, WebSocket });

async function startHost(
  library: string,
  times?: { before: Date; after: Date },
  { bundle = hostBundle, catalogUrl }: { bundle?: string; catalogUrl?: string } = {},
) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LEARNT_')));
  const clock = times ? ['--import', `data:text/javascript,${encodeURIComponent(`
    import { mock } from 'node:test';
    mock.timers.enable({ apis: ['Date'], now: ${times.before.getTime()} });
    process.once('SIGUSR2', () => mock.timers.setTime(${times.after.getTime()}));
  `)}`] : [];
  const child = spawn(process.execPath, [...clock, bundle, '--packaged-host', '1'.repeat(64)], {
    env: { ...env, LEARNT_DATA_DIR: library, LEARNT_DEMO_DELAY_MS: '0', LEARNT_CATALOG_URL: catalogUrl },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  const lines = createInterface({ input: child.stdout });
  const stop = async () => {
    child.stdin.end();
    const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { assert.deepEqual(await closed, [0, null]); }
    finally { clearTimeout(kill); }
  };
  try {
    const [line] = await Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(10_000) }),
      closed.then(() => { throw new Error('Demo host exited before Mac sign-in.'); }),
    ]);
    const { hostUrl, token } = JSON.parse(line);
    assert.ok(hostUrl && token, 'Demo host must issue a native launch handoff');
    return { hostUrl: String(hostUrl), token: String(token), stop, advanceClock() {
      assert.ok(times && child.kill('SIGUSR2'), 'advance the running Demo host clock');
    } };
  } catch (err) {
    await stop().catch(() => {});
    throw err;
  } finally {
    lines.close();
  }
}

async function until<T>(read: () => T | Promise<T>, label: string): Promise<T> {
  const deadline = Date.now() + 8000;
  do {
    await act(async () => { await delay(30); });
    let result!: T;
    await act(async () => { result = await read(); });
    if (result) return result;
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

const windowId = '0cc844c4-3527-4d41-bb07-3807a783aed1';
const siblingId = '5dc0252b-1916-4d4d-ba67-b9af7dfbd2ad';
const newWindowId = '6a1f3f0e-52a7-4c0b-9a3e-0d2f6f1f8b11';
const unrestoredId = 'c3b0a6de-7d0c-4c40-8c7e-5f2a9f0d4e21';
const windowKey = (fingerprint: string | undefined, id = windowId) => `library:${fingerprint}:window:${id}`;

function questionFile(path: string) {
  const read = () => readFile(path, 'utf8').catch((err) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  return {
    readHomeQuestions: read,
    writeHomeQuestions: async (json: string, expected: string | null) => {
      if (await read() !== expected) return false;
      await writeFile(path + '.next', json);
      await rename(path + '.next', path);
      return true;
    },
    saved: async () => JSON.parse((await read()) ?? '{}') as Record<string, { text: string; attempt?: HomeAttempt }>,
  };
}

test('Mac Catalog confirms curated packs and tools with a current preview',
  { timeout: 20_000 }, async (t) => {
    const capability = {
      ...gridTool, id: 'survey-grid', title: 'Survey Grid', tool: 'survey-grid', version: '2.1.0',
      permissions: ['read_activity', 'run_engine'],
      engine: { kind: 'npm', package: '@fixture/survey-engine', version: '1.0.0', entry: 'index.js' },
    };
    const pack = {
      ...gridPack, version: '1.2.0', title: 'Surveying a Field', author: 'Field Studies Studio',
      requires: [{ id: capability.id, minimumVersion: '2.0.0' }],
      activities: gridPack.activities.map((activity) => ({ ...activity, title: 'Measure the field diagonal', capabilities: [capability.id] })),
    };
    const contentPack = {
      ...gridPack, id: 'coordinate-basics', title: 'Coordinate Grid Basics', author: 'Field Studies Studio',
      requires: [],
      activities: gridPack.activities.map((activity) => ({ ...activity, capabilities: [] })),
    };
    const availableTool = { ...gridTool, version: '1.1.0' };
    const availablePack = {
      ...gridPack, id: contentPack.id, version: '1.1.0', title: 'Guided Coordinate Grid',
      requires: [{ id: availableTool.id, minimumVersion: availableTool.version }],
    };
    let toolInFeed = true;
    const feed = createServer((_request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ schemaVersion: 1,
        packages: [pack, capability, contentPack, availablePack, ...(toolInFeed ? [availableTool] : [])],
      }));
    }).listen(0, '127.0.0.1');
    t.after(() => new Promise<void>((resolve, reject) => feed.close((err) => err ? reject(err) : resolve())));
    await once(feed, 'listening');
    const address = feed.address();
    assert.ok(address && typeof address !== 'string');

    const fixture = await mkdtemp(resolve('build', 'mac-catalog-'));
    const realFetch = globalThis.fetch;
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    try {
      host = await startHost(resolve(fixture, 'library'), undefined, { catalogUrl: `http://127.0.0.1:${address.port}/index.json` });
      const launch = { token: host.token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
      Object.assign(globalThis, { learntTestLaunch: launch });
      const catalogRequests: { path: string; method: string; body?: BodyInit | null }[] = [];
      const installResponses: { status: number; body: unknown }[] = [];
      let previewToken: string | undefined;
      globalThis.fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === host?.hostUrl && url.pathname.startsWith(`${API_PREFIX}/catalog`)) {
          catalogRequests.push({ path: url.pathname, method: init?.method ?? 'GET', body: init?.body });
        }
        const response = await realFetch(input, init);
        if (url.origin === host?.hostUrl) {
          if (url.pathname === `${API_PREFIX}/catalog/preview` && response.ok) {
            previewToken = (await response.clone().json()).token;
          }
          if (url.pathname === `${API_PREFIX}/catalog/install`) {
            installResponses.push({ status: response.status, body: await response.clone().json() });
          }
        }
        return response;
      };
      const { default: App } = await import(new URL('./mac-home-app.mjs?catalog', import.meta.url).href);
      const hostUrl = host.hostUrl;
      await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
      await until(() => launch.session, 'native bearer sign-in');
      assert.deepEqual(catalogRequests, []);
      const openCatalog = await until(() => tree?.root.findAllByProps({ testID: 'open-catalog' })[0], 'Catalog sidebar button');
      await act(async () => openCatalog.props.onPress());
      const row = await until(() => tree?.root.findAllByProps({
        accessibilityLabel: `Preview ${pack.title}, version ${pack.version}, by ${pack.author}`,
      })[0], 'the lesson pack from the release feed');
      const listRequest = { path: `${API_PREFIX}/catalog`, method: 'GET', body: undefined };
      assert.deepEqual(catalogRequests, [listRequest]);

      await act(async () => row.props.onPress());
      const previewText = () => tree?.root.findAllByProps({ testID: 'catalog-pack-preview' })[0]
        ?.findAllByType('NativeText').map((node) => node.children.join('')) ?? [];
      await until(() => previewText().includes('Installation blocked'), 'the unavailable capability preview');
      const find = (id: string) => tree?.root.findAllByProps({ testID: id })[0];
      assert.equal(find('confirm-catalog-install'), undefined);
      const visible = previewText();
      for (const expected of [pack.title, `By ${pack.author}`, `Lesson pack · v${pack.version}`, 'Required capabilities',
        capability.title, 'Unavailable', 'Requires v2.0.0 or later in the same major version',
        'Content only. This pack requests no permissions.', 'Capability permissions',
        'Read the activity’s position and content', 'Run its declared engine on the host', 'Used by Measure the field diagonal']) {
        assert.ok(visible.includes(expected), `Preview should show ${expected}`);
      }
      const backToPacks = async () => {
        const back = tree!.root.findAllByType('NativePressable').find((button) =>
          button.findAllByType('NativeText').some((label) => label.children.join('') === 'Back to lesson packs'));
        assert.ok(back);
        await act(async () => back.props.onPress());
      };
      await backToPacks();
      assert.deepEqual(previewText(), []);
      assert.deepEqual(catalogRequests, [listRequest, {
        path: `${API_PREFIX}/catalog/preview`, method: 'POST',
        body: JSON.stringify({ type: 'catalog', kind: 'lesson-pack', id: pack.id, version: pack.version }),
      }], 'Browsing, previewing and returning to the catalog issue zero install requests');

      const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
      assert.deepEqual(await api.installedPackages(), { latestSequence: 0, packages: [] });

      const previewPack = async (release: typeof contentPack | typeof availablePack) => {
        const button = await until(() => tree?.root.findAllByProps({
          accessibilityLabel: `Preview ${release.title}, version ${release.version}, by ${release.author}`,
        })[0], release.title);
        await act(async () => button.props.onPress());
      };
      const installs = () => catalogRequests.filter(({ path }) => path === `${API_PREFIX}/catalog/install`);
      await previewPack(contentPack);
      const confirm = await until(() => find('confirm-catalog-install'), 'the content pack confirmation');
      assert.ok(previewText().includes('No capabilities required.'));
      const [activity] = contentPack.activities;
      assert.ok(previewText().includes(activity.title));
      assert.ok(previewToken);
      assert.equal(installs().length, 0);
      assert.deepEqual(await api.installedPackages(), { latestSequence: 0, packages: [] });
      assert.equal(find(`installed-pack-${contentPack.id}`), undefined);
      await act(async () => {
        const confirmation = confirm.props.onPress();
        confirm.props.onPress();
        await confirmation;
      });
      await until(() => previewText().includes('Installed in your library'), 'the install receipt');
      assert.equal(installs().length, 1);
      const command = JSON.parse(String(installs()[0].body));
      assert.equal(command.kind, 'package.install');
      assert.ok(command.commandId);
      assert.equal(command.previewToken, previewToken);
      assert.deepEqual(command.source, { type: 'catalog', kind: 'lesson-pack', id: contentPack.id, version: contentPack.version });
      const library = await api.installedPackages();
      assert.equal(library.latestSequence, 1);
      assert.deepEqual(library.packages.map(({ manifest }) => [manifest.kind, manifest.id, manifest.version]),
        [['lesson-pack', contentPack.id, contentPack.version]]);
      assert.deepEqual((await api.packageEvents(0)).events.map(({ type, commandId }) => [type, commandId]),
        [['package.installed', command.commandId]]);

      const installedRow = await until(() => find(`installed-pack-${contentPack.id}`), 'the installed library entry');
      await act(async () => installedRow.props.onPress());
      const openActivity = await until(() => find(`installed-pack-activity-${contentPack.id}-${activity.id}`), 'the installed activity');
      await act(async () => openActivity.props.onPress());
      const classroom = await until(() => find('pack-activity'), 'the native pack activity');
      assert.ok(classroom.findAllByType('NativeText').some((node) => node.children.join('') === activity.prompt));
      const { lessons } = await api.lessons();
      assert.equal(lessons.length, 1);
      const opened = await api.snapshot(lessons[0].id);
      assert.equal(opened.packMaterial?.activity.id, activity.id);
      assert.deepEqual(opened.messages, []);
      assert.equal(installs().length, 1);
      t.diagnostic('Catalog preview wrote zero packages. Confirmation wrote one package event. The library entry opened the activity with empty learning history.');

      await act(async () => find('open-catalog')?.props.onPress());
      await previewPack(availablePack);
      const upgrade = await until(() => find('confirm-catalog-install'), 'confirmation for a pack with an available tool');
      const [guidedActivity] = availablePack.activities;
      for (const expected of [guidedActivity.title, `Used by ${guidedActivity.title}`, availableTool.title,
        'Ready to install', 'Read the activity’s position and content', 'Confirm installation of pack and required tools']) {
        assert.ok(previewText().includes(expected), `Preview should show ${expected}`);
      }
      const staleToken = previewToken;
      assert.ok(staleToken);
      assert.equal(installs().length, 1);
      assert.deepEqual(await api.installedPackages(), library, 'Review leaves the prior installation untouched');

      toolInFeed = false;
      await act(async () => upgrade.props.onPress());
      assert.equal(installResponses[1].status, 409);
      assert.equal((installResponses[1].body as { error: { code: string } }).error.code, 'package_preview_changed');
      assert.equal(JSON.parse(String(installs()[1].body)).previewToken, staleToken);
      assert.equal(find('confirm-catalog-install'), undefined);
      const review = tree!.root.findAllByType('NativePressable').find((button) =>
        button.findAllByType('NativeText').some((label) => label.children.join('') === 'Review updated preview'));
      assert.ok(review);
      await act(async () => review.props.onPress());
      await until(() => previewText().includes('Installation blocked'), 'the fresh preview with the unavailable tool');
      assert.notEqual(previewToken, staleToken);
      assert.ok(previewText().includes('Unavailable'));
      assert.equal(find('confirm-catalog-install'), undefined);
      assert.equal(installs().length, 2);
      assert.deepEqual(await api.installedPackages(), library, 'Both failed confirmation and fresh review preserve the prior version');
      assert.deepEqual(await api.installedPackDependencyIssues({ id: contentPack.id, version: contentPack.version }), { issues: [] });

      toolInFeed = true;
      await backToPacks();
      await previewPack(availablePack);
      const confirmBoth = await until(() => find('confirm-catalog-install'), 'the reviewed upgrade and tool');
      const reviewedToken = previewToken;
      assert.ok(reviewedToken);
      await act(async () => {
        const confirmation = confirmBoth.props.onPress();
        confirmBoth.props.onPress();
        await confirmation;
      });
      assert.ok(previewText().includes('Installed in your library'));
      assert.ok(previewText().includes('Installed'));
      assert.equal(installs().length, 3);
      const upgradeCommand = JSON.parse(String(installs()[2].body));
      assert.equal(upgradeCommand.previewToken, reviewedToken);
      assert.notEqual(upgradeCommand.commandId, JSON.parse(String(installs()[1].body)).commandId);
      assert.equal(installResponses[2].status, 200);
      const receipt = installResponses[2].body as PackageReceipt;
      assert.equal(receipt.commandId, upgradeCommand.commandId);
      assert.deepEqual(receipt.result.installed.map(({ manifest }) => [manifest.kind, manifest.id, manifest.version]), [
        ['capability', availableTool.id, availableTool.version],
        ['lesson-pack', availablePack.id, availablePack.version],
      ]);
      assert.deepEqual(await api.installedPackages(), { latestSequence: 3, packages: receipt.result.installed });
      assert.deepEqual((await api.packageEvents(library.latestSequence)).events.map(({ commandId }) => commandId),
        [upgradeCommand.commandId, upgradeCommand.commandId]);
      t.diagnostic('Mac Catalog required fresh review when the tool disappeared. The prior pack stayed usable. One confirmed upgrade returned both installs.');
    } finally {
      globalThis.fetch = realFetch;
      try { await act(async () => tree?.unmount()); }
      finally {
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    }
  });

test('Mac reopens the saved pack preview with an unavailable tool and curated feed',
  { timeout: 30_000 }, async (t) => {
    const [toolActivity] = gridPack.activities;
    const contentActivity = {
      ...toolActivity, id: 'read-the-grid', title: 'Read the grid by hand',
      prompt: 'How many units does the grid move to the right?', capabilities: [],
    };
    const pack = {
      ...gridPack, id: 'field-grid', title: 'Field Grid Practice', activities: [toolActivity, contentActivity],
    };
    const feed = createServer((_request, response) => {
      response.end(JSON.stringify({ schemaVersion: 1, packages: [pack] }));
    }).listen(0, '127.0.0.1');
    const closeFeed = () => new Promise<void>((done, reject) => feed.close((err) => err ? reject(err) : done()));
    t.after(async () => { if (feed.listening) await closeFeed(); });
    await once(feed, 'listening');
    const address = feed.address();
    assert.ok(address && typeof address !== 'string');
    const catalogUrl = `http://127.0.0.1:${address.port}/index.json`;
    const fixture = await mkdtemp(resolve('build', 'mac-installed-pack-'));
    const library = resolve(fixture, 'library');
    const realFetch = globalThis.fetch;
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    try {
      host = await startHost(library, undefined, { catalogUrl });
      const exchange = await fetch(`${host.hostUrl}${API_PREFIX}/auth/native`, {
        method: 'POST', headers: { authorization: `Bearer ${host.token}` },
      });
      assert.equal(exchange.status, 200);
      const { token } = await exchange.json();
      const seed = createHostApi({ baseUrl: host.hostUrl, headers: () => ({ authorization: `Bearer ${token}` }) });
      const selection = { id: pack.id, version: pack.version };
      const source = { type: 'catalog', kind: 'lesson-pack', ...selection } as const;
      const preview = await seed.previewPackage(source);
      await seed.installPackage({ kind: 'package.install', commandId: newCommandId(), source, previewToken: preview.token });
      assert.deepEqual(await seed.installedPackDependencyIssues(selection), { issues: [] });
      await seed.uninstallCapability({
        kind: 'capability.uninstall', commandId: newCommandId(), id: gridTool.id, version: gridTool.version,
        after: (await seed.installedPackages()).latestSequence,
      });
      await host.stop();
      host = undefined;
      await closeFeed();
      await assert.rejects(realFetch(catalogUrl));

      host = await startHost(library, undefined, { catalogUrl });
      const hostUrl = host.hostUrl;
      const launch = { token: host.token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
      Object.assign(globalThis, { learntTestLaunch: launch });
      const requests: string[] = [];
      globalThis.fetch = (input, init) => {
        const url = new URL(String(input));
        if (url.origin === hostUrl) requests.push(url.pathname);
        return realFetch(input, init);
      };
      const { default: App } = await import(new URL('./mac-home-app.mjs?installed-pack', import.meta.url).href);
      await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
      const find = (id: string) => tree?.root.findAllByProps({ testID: id })[0];
      const text = (node?: ReactTestInstance) => node?.findAllByType('NativeText').map((child) => child.children.join('')) ?? [];
      const packRow = await until(() => find(`installed-pack-${pack.id}`), 'saved pack row');
      assert.deepEqual(text(packRow), [pack.title, `v${pack.version} · ${pack.author}`]);
      await act(async () => packRow.props.onPress());

      const savedPreview = () => find(`installed-pack-preview-${pack.id}`);
      const reason = `Tool unavailable. Install ${gridTool.id} ${gridTool.version} or a compatible release first.`;
      await until(() => text(savedPreview()).includes(reason), 'missing tool reason before launch');
      assert.ok(text(savedPreview()).includes(pack.description));
      const activityRow = (id: string) => find(`installed-pack-activity-${pack.id}-${id}`)?.parent;
      assert.deepEqual(text(activityRow(toolActivity.id)), [toolActivity.title, toolActivity.prompt, reason]);
      assert.deepEqual(text(activityRow(contentActivity.id)), [contentActivity.title, contentActivity.prompt]);
      assert.equal(requests.some((path) => path.startsWith(`${API_PREFIX}/catalog`)), false);
      assert.equal(requests.includes(`${API_PREFIX}/library/packages/open-activity`), false);

      const openContent = find(`installed-pack-activity-${pack.id}-${contentActivity.id}`)!;
      assert.equal(openContent.props.disabled, false);
      await act(async () => openContent.props.onPress());
      const classroom = await until(() => find('pack-activity'), 'opened content-only activity');
      assert.ok(text(classroom).includes(contentActivity.prompt));
      assert.ok(text(savedPreview()).includes(reason));

      const api = createHostApi({ baseUrl: hostUrl, fetch: realFetch, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
      const { lessons } = await act(async () => api.lessons());
      assert.equal(lessons.length, 1);
      const opened = await act(async () => api.snapshot(lessons[0].id));
      assert.equal(opened.packMaterial?.activity.id, contentActivity.id);

      const refresh = tree!.root.findByProps({ accessibilityLabel: 'Refresh library' });
      const toolSource = { type: 'catalog', kind: 'capability', id: gridTool.id, version: gridTool.version } as const;
      const installTool = () => act(async () => {
        const { token } = await api.previewPackage(toolSource);
        await api.installPackage({ kind: 'package.install', commandId: newCommandId(), source: toolSource, previewToken: token });
      });
      const healthy = () => text(activityRow(toolActivity.id)).length === 2;
      requests.length = 0;

      await installTool();
      await act(async () => refresh.props.onPress());
      await until(healthy, 'the warning to clear after tool installation');
      await act(async () => {
        await api.uninstallCapability({
          kind: 'capability.uninstall', commandId: newCommandId(), id: gridTool.id, version: gridTool.version,
          after: (await api.installedPackages()).latestSequence,
        });
      });
      await until(() => text(activityRow(toolActivity.id)).includes(reason), 'the library poll to restore the warning');
      assert.ok(text(savedPreview()).includes(pack.description));
      assert.deepEqual(text(activityRow(contentActivity.id)), [contentActivity.title, contentActivity.prompt]);
      await installTool();
      await act(async () => refresh.props.onPress());
      await until(healthy, 'the warning to clear after tool reinstallation');
      assert.deepEqual(text(activityRow(toolActivity.id)), [toolActivity.title, toolActivity.prompt]);
      assert.equal(find(`installed-pack-${pack.id}`)?.props.accessibilityState.expanded, true);
      assert.equal(requests.some((path) => path.startsWith(`${API_PREFIX}/catalog`)), false);
      assert.equal(requests.includes(`${API_PREFIX}/library/packages/open-activity`), false);
      t.diagnostic('With the curated feed unreachable, the saved preview showed both prompts and the missing tool reason beside the affected activity. The content-only activity opened.');
      t.diagnostic('The expanded preview updated when the tool was uninstalled and reinstalled without a catalog lookup from the Mac renderer.');
    } finally {
      globalThis.fetch = realFetch;
      try { await act(async () => tree?.unmount()); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    }
  });

test('Mac previews a private lesson pack before import and opens an activity with fresh history',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'mac-pack-import-'));
    const realFetch = globalThis.fetch;
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    t.after(async () => {
      globalThis.fetch = realFetch;
      try { await act(async () => tree?.unmount()); }
      finally {
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });

    const pack: LessonPackManifest = {
      ...gridPack,
      id: 'garden-geometry',
      title: 'Garden Geometry',
      author: 'Field Studies Studio',
      description: 'Use measurements from a garden plan to find the length of a path.',
      requires: [],
      activities: [{
        id: 'measure-the-garden-path',
        title: 'Measure the garden path',
        prompt: 'A rectangular garden measures 3 metres by 4 metres. How long is its diagonal path?',
        explanation: 'The sides form a right triangle with a 5 metre hypotenuse.',
        capabilities: [],
        sourceIds: ['garden-exercise'],
      }],
      sources: [{ id: 'garden-exercise', title: 'Garden path exercise', author: 'Field Studies Studio' }],
    };
    const activity = pack.activities[0]!;
    const packPath = resolve(fixture, 'garden-geometry.json');
    const invalidPath = resolve(fixture, 'invalid.json');
    const capabilityPath = resolve(fixture, 'requires-tool.json');
    await writeFile(packPath, JSON.stringify(pack));
    await writeFile(invalidPath, JSON.stringify({ ...pack, activities: [{ ...activity, attempts: [{ answer: 'private' }] }] }));
    await writeFile(capabilityPath, JSON.stringify(gridPack));
    let pickedPath: string | null = null;

    host = await startHost(resolve(fixture, 'library'));
    const hostUrl = host.hostUrl;
    const launch = {
      token: host.token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')),
      async chooseLessonPack(owner: string, maxBytes: number) {
        assert.equal(owner, windowId);
        assert.equal(maxBytes, MAX_PACK_FILE_BYTES);
        return pickedPath === null ? null : readFile(pickedPath, 'utf8');
      },
    };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const writes: string[] = [];
    globalThis.fetch = (input, init) => {
      const url = new URL(String(input));
      if (url.origin === hostUrl && url.pathname.startsWith(API_PREFIX) && init?.method === 'POST') {
        if (url.pathname.endsWith('/catalog/install') || url.pathname.endsWith('/library/packages/open-activity')) {
          writes.push(url.pathname.slice(API_PREFIX.length));
        }
      }
      return realFetch(input, init);
    };
    const { default: App } = await import(new URL('./mac-home-app.mjs?private-pack', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const [initialPackages, initialLessons] = await act(async () => Promise.all([api.installedPackages(), api.lessons()]));
    const button = (id: string) => tree!.root.findAllByType('NativePressable').find((node) => node.props.testID === id);
    const press = async (id: string) => {
      const control = await until(() => button(id), id);
      assert.ok(control && !control.props.disabled, `${id} must be enabled`);
      await act(async () => control.props.onPress());
    };
    const visible = () => tree!.root.findAllByType('NativeText').map((node) => node.children.join(''));
    const hasText = (text: string) => visible().some((line) => line.includes(text));
    const assertUntouched = async () => {
      assert.deepEqual(writes, []);
      await act(async () => {
        assert.deepEqual(await api.installedPackages(), initialPackages);
        assert.deepEqual(await api.lessons(), initialLessons);
      });
    };

    await press('open-catalog');
    await press('choose-lesson-pack');
    assert.ok(!button('confirm-pack-import'));
    await assertUntouched();

    pickedPath = invalidPath;
    await press('choose-lesson-pack');
    await until(() => hasText('attempts: unexpected field'), 'invalid file rejected by host validation');
    assert.ok(!button('confirm-pack-import'));
    await assertUntouched();

    pickedPath = capabilityPath;
    await press('choose-lesson-pack');
    await until(() => hasText('Import requires all listed capabilities to be installed.'), 'new capability blocked');
    assert.ok(!button('confirm-pack-import'));
    await assertUntouched();
    const back = tree!.root.findAllByType('NativePressable').find((node) =>
      node.findAllByType('NativeText').some((label) => label.children.join('') === 'Back to lesson packs'));
    assert.ok(back);
    await act(async () => back.props.onPress());

    pickedPath = packPath;
    await press('choose-lesson-pack');
    await until(() => button('confirm-pack-import'), 'validated private lesson pack preview');
    for (const text of [pack.title, `By ${pack.author}`, `Lesson pack · v${pack.version}`, activity.title, 'No capabilities required.']) {
      assert.ok(hasText(text), `Preview should show ${text}`);
    }
    await assertUntouched();
    await press('confirm-pack-import');
    const openButton = `open-pack-activity-${activity.id}`;
    await until(() => button(openButton), 'the imported activity');
    assert.deepEqual(writes, ['/catalog/install']);
    assert.deepEqual(await api.lessons(), initialLessons);
    const installed = await api.installedPackages();
    assert.equal(installed.packages.length, initialPackages.packages.length + 1);
    assert.deepEqual(installed.packages.find(({ manifest }) => manifest.id === pack.id)?.manifest, pack);
    await until(() => tree!.root.findAllByProps({
      accessibilityLabel: `${pack.title}, version ${pack.version}, by ${pack.author}`,
    }).length, 'the pack in the Mac library');

    await press(openButton);
    const lesson = await until(async () => (await api.lessons()).lessons.find(({ title }) => title === activity.title), 'the imported lesson');
    assert.ok(lesson);
    await until(() => hasText(activity.prompt), 'activity prompt in the native classroom');
    assert.deepEqual(writes, ['/catalog/install', '/library/packages/open-activity']);
    const snapshot = await api.snapshot(lesson.id);
    assert.deepEqual(snapshot.packMaterial?.activity, activity);
    assert.deepEqual(snapshot.messages, []);
    assert.deepEqual((await api.questions(lesson.id)).questions, []);
    t.diagnostic('File cancellation, host validation and preview left packages and lessons untouched. Confirm installed the content only. Opening the activity created a classroom with no messages or question history.');
  });

test('Mac Back from a notebook passage restores the filtered search, selected row and exact scroll offset',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'notebook-search-'));
    let runningHost: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    t.after(async () => {
      try {
        await act(async () => tree?.unmount());
      } finally {
        try { await runningHost?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    const host = runningHost = await startHost(resolve(fixture, 'library'));
    const launch = { token: host.token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?notebook-search', import.meta.url).href);
    const offsets: { y: number; animated: boolean }[] = [];
    await act(async () => {
      tree = create(<App hostUrl={host.hostUrl} windowId={windowId} />, {
        createNodeMock: (element) => element.props.testID === 'search-results'
          ? { scrollTo: (offset: typeof offsets[number]) => offsets.push(offset) }
          : null,
      });
    });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: host.hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const { result: { lesson } } = await api.createLesson('Field notes');
    const pages = Array.from({ length: 14 }, (_, index) => ({
      title: `Observation ${index + 1}`,
      passage: `Parallax measurement for observation ${index + 1}.`,
    }));
    for (const page of pages) {
      await api.command(lesson.id, {
        kind: 'notebook.compose', pageId: newCommandId(), commandId: newCommandId(), title: page.title,
        blocks: [{ kind: 'passage', id: newCommandId(), text: page.passage }],
      });
    }

    const find = (id: string) => tree?.root.findAllByProps({ testID: id })[0];
    const node = (id: string) => until(() => find(id), id);
    const press = async (id: string) => {
      const button = await node(id);
      await act(async () => button.props.onPress());
    };
    const hits = () => tree!.root.findAllByType('NativePressable').filter((row) => row.props.testID === 'search-hit');
    const labels = () => hits().map((row) => row.props.accessibilityLabel);
    const query = ' parallax ';
    await press('open-search');
    await press('search-filter-lessons');
    const input = await node('search-input');
    await act(async () => input.props.onChangeText(query));
    await until(() => hits().length === pages.length, '14 matching notebook passages');
    const originalOrder = labels();

    for (const [index, y] of [[11, 417.5], [12, 489]] as const) {
      const scroller = await node('search-results');
      await act(async () => scroller.props.onScroll({ nativeEvent: { contentOffset: { y } } }));
      const hit = hits()[index]!;
      const page = pages.find(({ title }) => hit.props.accessibilityLabel === `Notebook: ${title}, in ${lesson.title}`);
      assert.ok(page);
      await act(async () => hit.props.onPress());
      assert.equal(find('search-input'), undefined);
      await until(() => tree?.root.findAllByType('NativeText').find((text) => text.children.join('') === page.passage), page.passage);
      await press('back-to-search');
      assert.equal(find('back-to-search'), undefined);
      assert.equal(find('search-input')?.props.value, query);
      assert.equal(find('search-filter-lessons')?.props.accessibilityState.selected, true);
      assert.deepEqual(labels(), originalOrder);
      assert.deepEqual(hits().filter((row) => row.props.accessibilityState.selected).map((row) => row.props.accessibilityLabel),
        [originalOrder[index]]);
      const restored = await node('search-results');
      const previousScrolls = offsets.length;
      await act(async () => {
        restored.props.onScroll({ nativeEvent: { contentOffset: { y: 0 } } });
        restored.props.onContentSizeChange(680, 0);
      });
      assert.equal(offsets.length, previousScrolls);
      await act(async () => {
        restored.props.onContentSizeChange(680, 1100);
        restored.props.onContentSizeChange(680, 1104);
      });
      assert.deepEqual(offsets.slice(previousScrolls), [{ y, animated: false }]);
      console.log(`Opened ${page.title}; Back restored “${query}”, Lessons, the same selected row and ${y} pt.`);
    }

    await press('search-filter-diagrams');
    await node('search-no-match');
    assert.equal(find('search-filter-diagrams')?.props.accessibilityState.selected, true);
    await press('open-home');
    await press('open-search');
    assert.equal(find('search-input')?.props.value, '');
    assert.equal(find('search-filter-all')?.props.accessibilityState.selected, true);
  });

test('Mac Concept map shows two appearances and opens a notebook backlink at the exact passage in the same window',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'concept-map-'));
    let runningHost: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    t.after(async () => {
      try {
        await act(async () => tree?.unmount());
      } finally {
        try { await runningHost?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    const host = runningHost = await startHost(resolve(fixture, 'library'));
    const launch = { token: host.token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?concept-map', import.meta.url).href);
    const scrolls: { y: number; animated: boolean }[] = [];
    await act(async () => {
      tree = create(<App hostUrl={host.hostUrl} windowId={windowId} />, {
        createNodeMock: ({ props }) => props.scrollEventThrottle === 16 && !props.testID
          ? { scrollTo: (offset: typeof scrolls[number]) => scrolls.push(offset) } : null,
      });
    });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: host.hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const { result: { lesson: clockLesson } } = await api.createLesson('Distributed systems');
    const { result: { lesson: signalLesson } } = await api.createLesson('GPS measurements');
    const drift = 'Clock drift makes physical timestamps disagree across machines.';
    const timing = 'The signal travel time determines the measured distance.';
    const timingAgain = 'Signal timing gives another estimate of the distance.';
    const compose = async (lessonId: string, pageId: string, title: string, ...passages: string[]) => {
      await api.command(lessonId, {
        kind: 'notebook.compose', commandId: newCommandId(), pageId, title,
        blocks: passages.map((text, index) => ({ kind: 'passage', id: `${pageId}-${index}`, text })),
      });
      return { kind: 'notebook' as const, lessonId, pageId, blockId: `${pageId}-${passages.length - 1}`, revision: 1 };
    };
    await compose(clockLesson.id, 'overview', 'Experiment overview', 'Calibrate the equipment before taking a reading.');
    const source = await compose(clockLesson.id, 'clock', 'Clock lab notes', 'Each machine has a physical clock.', drift);
    const first = await compose(signalLesson.id, 'receiver', 'Receiver timing', 'Start by calibrating the receiver.', timing);
    const second = await compose(signalLesson.id, 'repeat', 'Repeat measurement', timingAgain);
    const rings = { kind: 'object' as const, lessonId: signalLesson.id, objectId: 'rings', revision: 1 };
    await api.command(signalLesson.id, {
      kind: 'object.create', commandId: newCommandId(), objectId: rings.objectId,
      object: { kind: 'text', x: 120, y: -60, width: 200, height: 60, text: 'The distance rings cross at two candidate positions.' },
    });
    const before = await api.snapshot(signalLesson.id);
    for (const [left, right] of [[source, first], [second, rings]] as const) {
      const { result } = await api.connectConcepts({ commandId: newCommandId(), source: left, target: right });
      assert.ok(result.connectionId, 'the packaged Demo adapter saves the fixture relationship');
    }
    const graph = await api.concepts();
    assert.deepEqual(graph.concepts.map(({ name, referenceCount }) => [name, referenceCount]),
      [['Clock drift', 1], ['Signal timing', 2], ['Distance rings', 1]]);
    assert.deepEqual((await api.snapshot(signalLesson.id)).objects, before.objects, 'saving edges preserves the arranged canvas');

    const find = (id: string) => tree?.root.findAllByProps({ testID: id })[0];
    const press = async (id: string) => {
      const button = await until(() => find(id), id);
      await act(async () => button.props.onPress());
    };
    const hasText = (root: typeof tree.root, value: string) =>
      root.findAllByType('NativeText').some((text) => text.children.join('') === value);
    await press('open-concept-map');
    assert.equal(find('open-concept-map')?.props.accessibilityState.selected, true);
    const board = await until(() => find('concept-graph'), 'global concept graph');
    const nodes = board.findAllByType('NativePressable');
    assert.deepEqual(nodes.map((item) => item.props.accessibilityLabel), ['Clock drift, 1 reference', 'Signal timing, 2 references', 'Distance rings, 1 reference']);
    assert.ok(hasText(board, 'relates to') && hasText(board, 'explains'), 'the graph labels its connections');
    assert.ok(nodes[1]!.props.style.at(-1).width > nodes[0]!.props.style.at(-1).width, 'distinct appearances size the nodes');
    await act(async () => nodes[1]!.props.onPress());
    const detail = await until(() => find('concept-details'), 'Signal timing details');
    const appearances = detail.findAllByType('NativeView').filter((item) => item.props.testID === 'concept-appearance');
    assert.equal(appearances.length, 2);
    assert.ok(hasText(appearances[0]!, timing) && hasText(appearances[1]!, timingAgain));
    await press('concept-connection-open');
    await until(() => detail.findAllByProps({ accessibilityLabel: 'Canvas object at revision 1' })[0], 'native cited canvas preview');
    const backlink = await until(() => find('concept-backlink'), 'notebook backlink');
    assert.ok(hasText(backlink, drift));
    console.log('Mac sidebar → global map → Signal timing, 2 distinct notebook appearances, and a native canvas preview.');
    await press('concept-backlink-open');
    assert.equal(find('concept-map'), undefined);
    const notebook = await until(() => tree?.root.findAllByType('NativeView').find((item) =>
      item.props.accessibilityLabel === 'Lesson notebook' && hasText(item, drift)), 'Clock lab notes in the same Mac root');
    assert.equal(find('lesson-title')?.props.children, clockLesson.title);
    const page = notebook.findAllByType('NativePressable').find((button) => hasText(button, 'Clock lab notes'));
    assert.equal(page?.props.accessibilityState.selected, true);
    const scroller = notebook.findAllByType('NativeScrollView').find((item) => item.props.scrollEventThrottle === 16)!;
    const layout = (height: number, y = 0) => ({ nativeEvent: { layout: { height, y } } });
    const [document, passage] = scroller.findAllByType('NativeView').filter((item) => item.props.onLayout);
    assert.ok(passage && hasText(passage, drift) && !hasText(passage, 'Each machine has a physical clock.'));
    await act(async () => {
      scroller.props.onLayout(layout(400));
      document!.props.onLayout(layout(1200));
      passage.props.onLayout(layout(60, 380));
    });
    assert.deepEqual(scrolls, [{ y: 368, animated: false }]);
    console.log('Notebook backlink → Distributed systems → Clock lab notes → exact second passage at 368 pt in the same window.');

    await t.test('matched study skill opens its exact concept and source and returns to the same goal', async (story) => {
      const today = studyDate('UTC');
      const createGoal = async (title: string) => (await api.studyCommand({
        kind: 'study.import', commandId: newCommandId(),
        share: {
          format: 'learnt.study-plan', version: 1,
          target: { title, description: 'Explain how a GPS receiver calculates distance.', deadline: today, timezone: 'UTC' },
          timeline: { kind: 'fixed', dates: { timing: today } },
          proposal: {
            summary: 'Connect signal travel time to the receiver’s distance measurement.',
            sources: [{ kind: 'reference', title: 'Receiver timing primer', url: 'https://example.com/receiver-timing' }],
            activities: [{ id: 'timing', skillId: 'gps.timing', title: 'Explain signal travel time',
              description: 'Explain how the receiver uses timing to calculate distance.', minutes: 20, sourceIndexes: [0] }],
          },
        },
      })).result.goalId;
      const goalTitle = 'GPS navigation interview';
      const goalId = await createGoal(goalTitle);
      const conceptId = graph.concepts[1]!.id;
      const original = await api.studyPlan(goalId);
      // Fixture for #130's match. The packaged Demo researcher does not assign concept IDs.
      const matched = { ...original, items: original.items.map((item) => ({ ...item, conceptId })) };
      const fetchHost = globalThis.fetch;
      story.mock.method(globalThis, 'fetch', async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (path === `/api/v1/study/${goalId}`) return Response.json(matched);
        const response = await fetchHost(input, init);
        if (path !== '/api/v1/study') return response;
        const library = await response.json();
        return Response.json(library.active?.id === goalId ? { ...library, active: matched } : library);
      });
      const pressEvidence = async () => {
        const button = await until(() => tree?.root.findAllByType('NativePressable')
          .find((item) => hasText(item, 'View concept evidence')), 'View concept evidence');
        assert.equal(button.props.accessibilityRole, 'button');
        await act(async () => button.props.onPress());
        const details = await until(() => find('concept-details'), 'automatically selected Signal timing');
        assert.ok(hasText(details, 'Signal timing') && hasText(details, timing));
        assert.equal(find(`concept-node-${conceptId}`)?.props.accessibilityState.selected, true);
        assert.equal(find(`concept-node-${graph.concepts[0]!.id}`)?.props.accessibilityState.selected, false);
      };
      const goalIsOpen = () => tree && hasText(tree.root, goalTitle);
      await press('open-study-plan');
      await until(goalIsOpen, goalTitle);
      await pressEvidence();
      await press('back-to-study-goal');
      await until(goalIsOpen, 'return from the concept map');
      await pressEvidence();
      await press('concept-appearance-open');
      const receiver = await until(() => tree?.root.findAllByType('NativeView').find((item) =>
        item.props.accessibilityLabel === 'Lesson notebook' && hasText(item, timing)), 'Receiver timing notebook');
      assert.equal(find('lesson-title')?.props.children, signalLesson.title);
      assert.equal(receiver.findAllByType('NativePressable').find((item) =>
        hasText(item, 'Receiver timing'))?.props.accessibilityState.selected, true);
      const receiverScroll = receiver.findAllByType('NativeScrollView').find((item) => item.props.scrollEventThrottle === 16)!;
      const [receiverDocument, citedPassage] = receiverScroll.findAllByType('NativeView').filter((item) => item.props.onLayout);
      assert.ok(citedPassage && hasText(citedPassage, timing) && !hasText(citedPassage, 'Start by calibrating the receiver.'));
      await act(async () => {
        receiverScroll.props.onLayout(layout(400));
        receiverDocument!.props.onLayout(layout(1200));
        citedPassage.props.onLayout(layout(60, 300));
      });
      assert.deepEqual(scrolls.at(-1), { y: 288, animated: false });

      const newerGoal = await createGoal('New active goal');
      assert.equal((await api.studyLibrary()).active?.id, newerGoal);
      await press('back-to-study-goal');
      await until(goalIsOpen, 'return from the cited passage to the original goal');
      assert.equal(find('back-to-study-goal'), undefined);
      await press('open-concept-map');
      await until(() => find('concept-graph'), 'sidebar map');
      assert.equal(find('concept-details'), undefined);
      assert.equal(find('back-to-study-goal'), undefined);
    });

    // A newer host can return live photo placements before this client updates its protocol package.
    const photo = { kind: 'photo', lessonId: signalLesson.id, objectId: 'receiver-photo' };
    const evidence = { source: photo, available: true, quote: timing, lessonTitle: signalLesson.title };
    const fetchHost = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', (input, init) => String(input).endsWith('/concepts')
      ? Promise.resolve(Response.json({
        concepts: [{ id: 'receiver', name: 'Receiver', referenceCount: 1, appearances: [evidence] }], connections: [],
      }))
      : fetchHost(input, init));
    await press('open-home');
    await press('open-concept-map');
    await press('concept-node-receiver');
    assert.equal(find('concept-appearance-open')?.props.accessibilityLabel, 'Open photo, GPS measurements');
    await press('concept-appearance-open');
    await until(() => find('search-target'), 'live photo destination');
    assert.ok(tree!.root.findAll((item) => item.props.target?.kind === 'object').some((item) =>
      item.props.target.lessonId === photo.lessonId && item.props.target.objectId === photo.objectId &&
      item.props.target.revision === undefined));

  });

test('Mac lesson Connections filters links and returns to the same draft and transcript position',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'lesson-connections-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    t.after(async () => {
      try {
        await act(async () => tree?.unmount());
      } finally {
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    host = await startHost(resolve(fixture, 'library'));
    const launch = { token: host.token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?lesson-connections', import.meta.url).href);
    const scrolls: { y: number; animated: boolean }[] = [];
    await act(async () => {
      tree = create(<App hostUrl={host!.hostUrl} windowId={windowId} />, {
        createNodeMock: ({ props }) => props.testID === 'lesson-transcript'
          ? { scrollTo: (offset: typeof scrolls[number]) => scrolls.push(offset), scrollToEnd() {} }
          : null,
      });
    });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: host.hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const makeSource = async (title: string, quote: string) => {
      const { result: { lesson } } = await api.createLesson(title);
      const pageId = 'notes';
      const blockId = 'passage';
      await api.command(lesson.id, {
        kind: 'notebook.compose', commandId: newCommandId(), pageId, title: `${title} notes`,
        blocks: [{ kind: 'passage', id: blockId, text: quote }],
      });
      return { lesson, quote, source: { kind: 'notebook' as const, lessonId: lesson.id, pageId, blockId, revision: 1 } };
    };
    const origin = await makeSource('GPS measurements', 'The signal travel time determines the measured distance.');
    const incoming = await makeSource('Distributed systems', 'Clock drift makes physical timestamps disagree across machines.');
    const outgoing = await makeSource('Position estimates', 'The distance rings cross at two candidate positions.');
    const unrelated = await makeSource('Repeat measurements', 'Signal timing gives another estimate of the distance.');
    for (const [left, right] of [[incoming, origin], [origin, outgoing], [incoming, unrelated]] as const) {
      const { result } = await api.connectConcepts({ commandId: newCommandId(), source: left.source, target: right.source });
      assert.ok(result.connectionId, `fixture connection from ${left.lesson.title} to ${right.lesson.title}`);
    }
    assert.equal((await api.concepts()).connections.length, 3);
    const question = 'How does the receiver use signal timing?';
    const { result: { messageId } } = await api.command(origin.lesson.id, {
      kind: 'message.send', commandId: newCommandId(), text: question,
    });
    await until(async () => (await api.snapshot(origin.lesson.id)).turns.some((turn) => turn.status === 'completed'), 'Demo reply');

    const root = () => tree!.root;
    const find = (id: string) => root().findAllByProps({ testID: id })[0];
    const press = async (id: string) => {
      const button = await until(() => find(id), id);
      await act(async () => button.props.onPress());
    };
    const hasText = (view: typeof tree.root, value: string) =>
      view.findAllByType('NativeText').some((text) => text.children.join('') === value);
    const originalRow = await until(() => root().findAllByType('NativePressable').find((row) =>
      hasText(row, origin.lesson.title)), 'original lesson in sidebar');
    await act(async () => originalRow.props.onPress());
    await until(() => find('tutor-message'), 'original transcript');
    const draft = 'Would a drifting clock change this estimate?';
    const selection = { start: 8, end: 16 };
    const layoutTranscript = () => {
      const transcript = find('lesson-transcript')!;
      const anchor = transcript.findAllByType('NativeView').find((view) => view.props.collapsable === false && hasText(view, question));
      assert.ok(anchor, 'working position is anchored to the learner message');
      anchor.props.onLayout({ nativeEvent: { layout: { y: 92 } } });
      transcript.props.onContentSizeChange(700, 1000);
      return transcript;
    };
    await act(async () => {
      const transcript = layoutTranscript();
      transcript.props.onScroll({ nativeEvent: { contentOffset: { y: 116 }, layoutMeasurement: { height: 420 }, contentSize: { height: 1000 } } });
      find('composer')!.props.onChangeText(draft);
    });
    await act(async () => find('composer')!.props.onSelectionChange({ nativeEvent: { selection } }));

    const filterRequests: string[] = [];
    const fetchHost = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', (input, init) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/concepts')) filterRequests.push(url.searchParams.get('lesson') ?? '');
      return fetchHost(input, init);
    });
    await press('open-lesson-connections');
    const fromLesson = await until(() => find('lesson-connections-outgoing'), 'outgoing links');
    const backlinks = find('lesson-connections-incoming')!;
    const panel = find('lesson-connections')!;
    assert.deepEqual(filterRequests, [origin.lesson.id]);
    assert.equal(panel.findAllByProps({ testID: 'lesson-connection' }).length, 2);
    assert.ok(hasText(fromLesson, origin.quote) && hasText(fromLesson, outgoing.quote));
    assert.ok(hasText(backlinks, incoming.quote) && hasText(backlinks, origin.quote));
    assert.equal(hasText(panel, unrelated.quote), false);
    await press('close-lesson-connections');
    assert.equal(find('lesson-connections'), undefined);
    assert.equal(find('composer')?.props.value, draft);
    assert.deepEqual(scrolls, []);

    await press('open-lesson-connections');
    await press('lesson-connection-incoming-source-open');
    const notebook = await until(() => root().findAllByType('NativeView').find((view) =>
      view.props.accessibilityLabel === 'Lesson notebook' && hasText(view, incoming.quote)), 'backlink notebook passage');
    assert.equal(find('lesson-title')?.props.children, incoming.lesson.title);
    assert.ok(notebook.findAllByType('NativePressable').some((button) =>
      button.props.accessibilityState?.selected && hasText(button, 'Distributed systems notes')));

    await press('back-to-connection-lesson');
    await until(() => find('tutor-message'), 'original transcript after return');
    assert.equal(find('lesson-title')?.props.children, origin.lesson.title);
    assert.equal(find('composer')?.props.value, draft);
    assert.deepEqual(find('composer')?.props.selection, selection);
    await act(async () => { layoutTranscript(); });
    assert.deepEqual(scrolls, [{ y: 116, animated: false }]);
    assert.equal(find('back-to-connection-lesson'), undefined);

    // A citation in this same lesson writes a new reading position under the same key.
    await api.command(origin.lesson.id, {
      kind: 'notebook.compose', commandId: newCommandId(), pageId: 'clock', title: 'Receiver clock',
      blocks: [{ kind: 'passage', id: 'drift', text: incoming.quote }],
    });
    const { result: { connectionId } } = await api.connectConcepts({
      commandId: newCommandId(), source: { kind: 'message', lessonId: origin.lesson.id, messageId },
      target: { kind: 'notebook', lessonId: origin.lesson.id, pageId: 'clock', blockId: 'drift', revision: 1 },
    });
    assert.ok(connectionId, 'the fixture saves a same-lesson chat citation');
    await press('open-lesson-connections');
    const openChat = await until(() => root().findAllByProps({ testID: 'lesson-connection-outgoing-source-open' })
      .find((button) => button.props.accessibilityLabel === 'Open in chat, GPS measurements'), 'same-lesson chat citation');
    await act(async () => openChat.props.onPress());
    const cited = await until(() => find('search-target-message'), 'cited message highlighted');
    await act(async () => {
      cited.props.onLayout({ nativeEvent: { layout: { y: 50 } } });
      const transcript = find('lesson-transcript')!;
      transcript.props.onContentSizeChange(700, 1000);
      transcript.props.onScroll({ nativeEvent: { contentOffset: { y: 10 }, layoutMeasurement: { height: 420 }, contentSize: { height: 1000 } } });
    });
    assert.deepEqual(scrolls.at(-1), { y: 10, animated: false });
    const clientId = `macos_${windowId}`;
    await until(async () => (await api.reading(origin.lesson.id, clientId)).anchor?.offset === 10, 'citation position saved');

    await press('back-to-connection-lesson');
    await until(() => find('tutor-message'), 'original transcript after same-lesson citation');
    await act(async () => { layoutTranscript(); });
    assert.deepEqual(scrolls.map(({ y }) => y), [116, 10, 116]);
    assert.equal(find('composer')?.props.value, draft);
    assert.deepEqual(find('composer')?.props.selection, selection);
    assert.equal(find('search-target-message'), undefined);
    await until(async () => {
      const { anchor } = await api.reading(origin.lesson.id, clientId);
      return anchor?.messageId === messageId && anchor.offset === 24;
    }, 'original reading position saved again');
  });

test('Mac follows a saved concept from a committed tutor reply and returns to the reply and draft',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'tutor-concept-citation-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    t.after(async () => {
      try {
        await act(async () => tree?.unmount());
      } finally {
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    const library = resolve(fixture, 'library');
    host = await startHost(library);
    const signIn = await fetch(`${host.hostUrl}${API_PREFIX}/auth/native`, {
      method: 'POST', headers: { authorization: `Bearer ${host.token}` },
    });
    assert.ok(signIn.ok);
    const { token } = await signIn.json();
    const api = createHostApi({ baseUrl: host.hostUrl, headers: () => ({ authorization: `Bearer ${token}` }) });
    const { result: { lesson: clocks } } = await api.createLesson('Distributed systems');
    const { result: { lesson } } = await api.createLesson('Satellite ranging');
    const quote = 'Clock drift makes physical timestamps disagree across machines.';
    const source = { kind: 'notebook', lessonId: clocks.id, pageId: 'notes', blockId: 'drift', revision: 1 } as const;
    await api.command(clocks.id, {
      kind: 'notebook.compose', commandId: newCommandId(), pageId: 'overview', title: 'Overview',
      blocks: [{ kind: 'passage', id: 'intro', text: 'Each machine has a physical clock.' }],
    });
    await api.command(clocks.id, {
      kind: 'notebook.compose', commandId: newCommandId(), pageId: source.pageId, title: 'Clock lab notes',
      blocks: [
        { kind: 'passage', id: 'measure', text: 'Measure how two machines report the same event.' },
        { kind: 'passage', id: source.blockId, text: quote },
        { kind: 'passage', id: 'logical', text: 'Logical clocks order events without synchronized time.' },
      ],
    });
    const { result: { connectionId } } = await api.connectConcepts({
      commandId: newCommandId(), source, target: { ...source, blockId: 'logical' },
    });
    assert.ok(connectionId);

    const tutorReplies = async () => (await api.snapshot(lesson.id)).messages.filter(({ author }) => author === 'tutor');
    await api.command(lesson.id, { kind: 'message.send', commandId: newCommandId(),
      text: 'How does signal travel time tell us distance?' });
    await until(async () => (await tutorReplies()).length === 1, 'uncited reply committed');
    await api.command(lesson.id, { kind: 'message.send', commandId: newCommandId(),
      text: 'How does clock drift affect the calculated distance?' });
    await until(async () => (await tutorReplies()).length === 2, 'cited reply committed');
    const [, cited] = await tutorReplies();
    // Seed the committed event metadata while the fixture host is stopped.
    await host.stop();
    host = undefined;
    const citationMetadata = { name: 'Clock drift', lessonTitle: clocks.title, quote, source };
    const db = new DatabaseSync(resolve(library, 'library.sqlite3'));
    try {
      const { changes } = db.prepare(`UPDATE events SET result_json = json_set(result_json, '$.message.conceptCitation', json(?))
        WHERE lesson_id = ? AND type = 'turn.completed' AND json_extract(result_json, '$.message.id') = ?`)
        .run(JSON.stringify(citationMetadata), lesson.id, cited.id);
      assert.equal(changes, 1);
    } finally {
      db.close();
    }

    host = await startHost(library);
    const launch = { token: host.token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?tutor-concept-citation', import.meta.url).href);
    const notebookScrolls: { y: number; animated: boolean }[] = [];
    const transcriptScrolls: { y: number; animated: boolean }[] = [];
    await act(async () => {
      tree = create(<App hostUrl={host!.hostUrl} windowId={windowId} />, {
        createNodeMock: ({ type, props }) => props.testID === 'lesson-transcript'
          ? { scrollTo: (offset: typeof transcriptScrolls[number]) => transcriptScrolls.push(offset), scrollToEnd() {} }
          : type === 'NativeScrollView' && props.scrollEventThrottle === 16
            ? { scrollTo: (offset: typeof notebookScrolls[number]) => notebookScrolls.push(offset) }
            : null,
      });
    });
    await until(() => launch.session, 'native bearer sign-in');
    const restoredApi = createHostApi({ baseUrl: host.hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const restored = await restoredApi.snapshot(lesson.id);
    assert.deepEqual(restored.messages.filter(({ author }) => author === 'tutor')
      .map(({ conceptCitation }) => conceptCitation), [undefined, citationMetadata]);

    const root = () => tree!.root;
    const find = (id: string) => root().findAllByProps({ testID: id })[0];
    const hasText = (view: ReactTestInstance, value: string) =>
      view.findAllByType('NativeText').some((text) => text.children.join('') === value);
    const lessonRow = await until(() => root().findAllByType('NativePressable').find((button) =>
      hasText(button, lesson.title)), 'ranging lesson in sidebar');
    await act(async () => lessonRow.props.onPress());
    const replies = () => root().findAllByProps({ testID: 'tutor-message' });
    await until(() => replies().length === 2, 'both committed replies in the Mac transcript');
    const links = (view: ReactTestInstance) => view.findAllByType('NativePressable')
      .filter((button) => button.props.accessibilityRole === 'link');
    assert.equal(links(replies()[0]).length, 0);
    const citation = links(replies()[1]).find((button) => hasText(button, 'Clock drift · Distributed systems'));
    assert.ok(citation);
    const draft = 'Would a clock correction improve the range estimate?';
    const selection = { start: 8, end: 26 };
    await act(async () => {
      find('composer').props.onChangeText(draft);
      find('composer').props.onSelectionChange({ nativeEvent: { selection } });
    });
    await act(async () => citation.props.onPress());

    const notebook = await until(() => root().findAllByType('NativeView').find((view) =>
      view.props.accessibilityLabel === 'Lesson notebook' && hasText(view, quote)), 'source notebook');
    assert.equal(find('lesson-title').props.children, clocks.title);
    assert.ok(notebook.findAllByType('NativePressable').some((button) =>
      button.props.accessibilityState?.selected && hasText(button, 'Clock lab notes')));
    const scroll = notebook.findAllByType('NativeScrollView').find((view) => view.props.scrollEventThrottle === 16)!;
    const document = scroll.children[0] as ReactTestInstance;
    const landings = document.children.filter((child): child is ReactTestInstance =>
      typeof child !== 'string' && typeof child.props.onLayout === 'function');
    assert.equal(landings.length, 1);
    const [landing] = landings;
    assert.ok(hasText(landing, quote), 'only the cited block receives the notebook landing callback');
    await act(async () => {
      scroll.props.onLayout({ nativeEvent: { layout: { height: 160 } } });
      document.props.onLayout({ nativeEvent: { layout: { height: 540 } } });
      landing.props.onLayout({ nativeEvent: { layout: { y: 208 } } });
    });
    assert.deepEqual(notebookScrolls, [{ y: 196, animated: false }]);

    const back = find('back-to-connection-lesson');
    assert.ok(hasText(back, 'Back to tutor reply'));
    await act(async () => back.props.onPress());
    const returned = await until(() => find('search-target-message'), 'originating reply after return');
    assert.equal(find('lesson-title').props.children, lesson.title);
    assert.ok(returned.findAll((view) => view.props.text === cited.text).length);
    await act(async () => returned.props.onLayout({ nativeEvent: { layout: { y: 360 } } }));
    assert.deepEqual(transcriptScrolls, [{ y: 320, animated: false }]);
    assert.equal(find('composer').props.value, draft);
    assert.deepEqual(find('composer').props.selection, selection);
    assert.equal(find('back-to-connection-lesson'), undefined);
  });

test('Mac creates a connection from a notebook passage and preserves the draft and canvas',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'connect-passages-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    t.after(async () => {
      try {
        await act(async () => tree?.unmount());
      } finally {
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    const demo = host = await startHost(resolve(fixture, 'library'));
    const launch = { token: demo.token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?connect-passages', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={demo.hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: demo.hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const { result: { lesson: origin } } = await api.createLesson('Distributed systems');
    const { result: { lesson: other } } = await api.createLesson('GPS measurements');
    const clock = 'Clock drift makes physical timestamps disagree across machines.';
    const timing = 'The signal travel time determines the measured distance.';
    const pageId = 'lab-notes', blockId = 'reading';
    for (const [lesson, title, quote] of [[origin, 'Clock lab notes', clock], [other, 'Receiver timing', timing]] as const) {
      await api.command(lesson.id, { kind: 'notebook.compose', commandId: newCommandId(), pageId, title,
        blocks: [{ kind: 'passage', id: blockId, text: 'First draft of the lab notes.' }] });
      await api.command(lesson.id, { kind: 'notebook.compose', commandId: newCommandId(), pageId, expectedRevision: 1,
        blocks: [{ kind: 'passage', id: blockId, text: quote }, ...(lesson === origin
          ? [{ kind: 'passage' as const, id: 'control', text: 'Record the signal travel time in the lab log.' }] : [])] });
      await api.command(lesson.id, { kind: 'object.create', commandId: newCommandId(), objectId: newCommandId(),
        object: { kind: 'text', x: 220, y: -85, width: 210, height: 65, text: 'Lab setup' } });
    }
    const canvasBefore = await Promise.all([origin, other].map(async (lesson) => (await api.snapshot(lesson.id)).objects));
    const find = (id: string) => tree?.root.findAllByProps({ testID: id })[0];
    const hasText = (view: ReactTestInstance, value: string) =>
      view.findAllByType('NativeText').some((text) => text.children.join('') === value);
    const press = async (read: () => ReactTestInstance | undefined, label: string) => {
      const button = await until(read, label);
      await act(async () => button.props.onPress());
    };
    const pressId = (id: string) => press(() => find(id), id);
    const pressText = (label: string, scope = () => tree?.root) => press(() =>
      scope()?.findAllByType('NativePressable').find((button) => hasText(button, label)), label);
    await pressText(origin.title);
    const composer = await until(() => find('composer'), 'chat composer');
    const draft = 'Would a drifting clock change this estimate?';
    const selection = { start: 8, end: 16 };
    await act(async () => composer.props.onChangeText(draft));
    await act(async () => composer.props.onSelectionChange({ nativeEvent: { selection } }));
    await pressText('Notebook');
    const notebook = () => tree?.root.findAllByType('NativeView').find((view) => view.props.accessibilityLabel === 'Lesson notebook');
    await until(() => notebook() && hasText(notebook()!, clock), 'clock notebook passage');
    const clockPassage = () => notebook()?.findAllByType('NativeView').find((view) =>
      view.findAllByType('NativePressable').filter((button) => hasText(button, 'Connect passage')).length === 1 && hasText(view, clock));
    await pressText('Connect passage', clockPassage);
    assert.ok(hasText(find('connect-passages')!, clock));
    await pressText('Cancel comparison');
    assert.equal(find('connect-passages'), undefined);
    assert.equal((await api.concepts(origin.id)).connections.length, 0);

    await pressText('Connect passage', clockPassage);
    const search = await until(() => find('connection-search'), 'passage search');
    await act(async () => search.props.onChangeText('signal travel time'));
    const hit = await until(() => find('connection-passage-hit'), 'GPS notebook result');
    assert.equal(tree!.root.findAllByProps({ testID: 'connection-passage-hit' }).length, 1, 'same-lesson matches are excluded');
    assert.ok(hasText(hit, `${other.title} · Receiver timing`));
    await pressId('connection-passage-hit');
    await pressId('save-concept-connection');
    const outgoing = await until(() => find('lesson-connections-outgoing'), 'saved connection in this lesson');
    assert.ok(hasText(outgoing, clock) && hasText(outgoing, timing), 'native Connections shows both citations');
    const { connections } = await api.concepts(origin.id);
    assert.equal(connections.length, 1);
    assert.deepEqual(connections.map(({ source, target }) => [source, target].map((evidence) => [evidence.source, evidence.quote])), [[
      [{ kind: 'notebook', lessonId: origin.id, pageId, blockId, revision: 2 }, clock],
      [{ kind: 'notebook', lessonId: other.id, pageId, blockId, revision: 2 }, timing],
    ]]);
    assert.equal((await api.concepts(other.id)).connections[0]?.id, connections[0]?.id, 'the other lesson has the backlink');
    await pressId('close-lesson-connections');
    assert.equal(find('lesson-connections'), undefined);
    assert.ok(hasText(notebook()!, clock));
    await pressText('Chat');
    assert.equal(find('composer'), composer, 'the composer stays mounted');
    assert.equal(composer.props.value, draft);
    const reading = await until(async () => {
      const value = await api.reading(origin.id, 'macos');
      return value.draft === draft && value;
    }, 'saved composer draft');
    assert.deepEqual(reading.draftSelection, selection);
    assert.deepEqual(await Promise.all([origin, other].map(async (lesson) => (await api.snapshot(lesson.id)).objects)), canvasBefore);
  });

test('Mac Home persists isolated question retries, respects Settings, continues drafts and opens due practice',
  { timeout: 45_000 }, async () => {
    const fixture = await mkdtemp(resolve('build', 'home-journey-'));
    const library = resolve(fixture, 'first-library');
    const secondLibrary = resolve(fixture, 'second-library');
    const storage = questionFile(resolve(fixture, 'home-questions.json'));
    const savedQuestions = storage.saved;
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    const unmount = async () => {
      if (tree) await act(async () => tree?.unmount());
      tree = undefined;
    };
    const mount = async (run: number, lessonId?: string) => {
      assert.ok(host);
      const { hostUrl, token } = host;
      const launch = { token, session: '', ...storage };
      Object.assign(globalThis, { learntTestLaunch: launch });
      // A fresh bundle instance drops every in-memory draft and launch session.
      const { default: App } = await import(new URL(`./mac-home-app.mjs?run=${run}`, import.meta.url).href);
      await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} lessonId={lessonId} />); });
      await until(() => launch.session, 'native bearer sign-in');
      return createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    };
    const find = (id: string) => tree?.root.findAllByProps({ testID: id })[0];
    const node = (id: string) => until(() => find(id), id);
    const value = (id: string) => find(id)?.props.value;
    const input = async (id: string, text: string) => {
      const field = await node(id);
      await act(async () => field.props.onChangeText(text));
    };
    const press = async (id: string) => {
      const button = await node(id);
      assert.ok(!button.props.disabled, `${id} is enabled`);
      await act(async () => { button.props.onPress(); });
    };
    const question = 'Why do we need a common denominator for fractions?';
    const otherQuestion = 'How does a pendulum keep time?';
    const draft = 'Can you explain the second step using a drawing?';

    try {
      host = await startHost(library);
      let api = await mount(1);
      await node('mac-home');
      assert.deepEqual((await api.lessons()).lessons, []);
      const field = await until(() => find('home-question')?.props.editable && find('home-question'), 'editable Home question');
      assert.equal(field.props.autoFocus, true);
      assert.equal(find('home-continue'), undefined);
      assert.equal((await node('home-start')).props.disabled, true);
      await input('home-question', question);
      const firstKey = windowKey((await api.session()).fingerprint);
      await until(async () => (await savedQuestions())[firstKey]?.text === question, 'persisted unsent question');
      // The host commits the learner message. Only its reply to the client is lost.
      const realFetch = globalThis.fetch;
      let lost = 0;
      globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
        const response = await realFetch(...args);
        if (!lost && String(args[1]?.body ?? '').includes('"message.send"')) {
          assert.ok(response.ok);
          lost++;
          throw new TypeError('Network request failed');
        }
        return response;
      };
      try {
        await press('home-start');
        await until(() => tree?.root.findAll((item) => item.props.accessibilityRole === 'alert' && typeof item.type === 'string').length, 'failed start alert');
      } finally {
        globalThis.fetch = realFetch;
      }
      assert.equal(lost, 1);
      const partial = (await api.lessons()).lessons;
      assert.equal(partial.length, 1);
      const id = partial[0]!.id;
      const originalMessage = (await api.snapshot(id)).messages.filter((message) => message.author === 'learner');
      assert.equal(originalMessage.length, 1);
      const savedAttempt = (await savedQuestions())[firstKey]?.attempt;
      assert.ok(savedAttempt?.lesson && savedAttempt.message);
      await press('open-search');
      await until(() => !find('mac-home'), 'Search instead of Home');
      await press('open-home');
      await until(() => value('home-question') === question, 'the unsent question after leaving Home');
      await until(async () => (await api.snapshot(id)).turns[0]?.status === 'completed', 'committed Demo reply before restart');
      await unmount();
      await host.stop();

      host = await startHost(secondLibrary);
      const otherApi = await mount(2);
      const secondKey = windowKey((await otherApi.session()).fingerprint);
      assert.notEqual(firstKey, secondKey);
      await until(() => find('home-question')?.props.editable, 'second library Home question');
      assert.equal(value('home-question'), '');
      await input('home-question', otherQuestion);
      await until(async () => (await savedQuestions())[secondKey]?.text === otherQuestion, 'persisted second library question');
      assert.deepEqual((await savedQuestions())[firstKey]?.attempt, savedAttempt);
      await unmount();
      await host.stop();

      host = await startHost(library);
      api = await mount(3);
      await until(() => value('home-question') === question, 'first question after app and host restart');
      let retryReplyReady = false;
      let releaseRetry!: () => void;
      const retryReply = new Promise<void>((resolve) => { releaseRetry = resolve; });
      globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
        const response = await realFetch(...args);
        const command = JSON.parse(String(args[1]?.body ?? '{}'));
        if (args[1]?.method === 'POST' && String(args[0]).endsWith('/lessons')) {
          assert.equal(command.commandId, savedAttempt.lesson);
          assert.ok(response.ok);
        }
        if (command.kind === 'message.send') {
          assert.equal(command.commandId, savedAttempt.message);
          assert.ok(response.ok);
          retryReplyReady = true;
          await retryReply;
        }
        return response;
      };
      try {
        const start = await node('home-start');
        await act(async () => {
          start.props.onPress();
          start.props.onPress();
        });
        await until(() => retryReplyReady, 'held retry response');
        await press('toggle-settings');
        assert.equal(find('toggle-settings')?.props.accessibilityState.selected, true);
        await act(async () => { releaseRetry(); });
        await until(() => value('home-question') === '', 'successful retry clears Home question');
        assert.equal(find('toggle-settings')?.props.accessibilityState.selected, true);
        assert.equal(find('lesson-title'), undefined);
      } finally {
        releaseRetry();
        globalThis.fetch = realFetch;
      }
      assert.equal((await savedQuestions())[firstKey], undefined);
      assert.equal((await savedQuestions())[secondKey]?.text, otherQuestion);
      await press('toggle-settings');
      await press('home-continue');
      await node('tutor-message');
      const { lessons } = await api.lessons();
      assert.equal(lessons.length, 1);
      assert.equal(lessons[0]?.id, id);
      const snapshot = await api.snapshot(id);
      assert.equal(snapshot.lesson.title, question);
      assert.deepEqual(snapshot.messages.filter((message) => message.author === 'learner'), originalMessage);
      assert.equal(snapshot.messages[0]?.text, question);
      assert.equal(snapshot.turns[0]?.status, 'completed');
      console.log('Committed send with lost reply → restart → same lesson and message after retry');
      console.log('Home questions and retry IDs stayed isolated between two libraries');
      console.log('Settings stayed open during retry success while Home cleared the saved question and IDs');

      await input('composer', draft);
      await press('open-home');
      await node('home-continue-draft');
      assert.equal(value('home-question'), '');
      await until(async () => (await api.reading(id, 'macos')).draft === draft, 'saved Mac draft');
      await unmount();
      await host.stop();

      host = await startHost(library);
      api = await mount(4);
      await until(() => find('home-question')?.props.editable, 'Home ready after successful retry and restart');
      assert.equal(value('home-question'), '');
      const preview = await node('home-continue-title');
      assert.equal(preview.props.children, question);
      assert.match((await node('home-continue-draft')).props.children.join(''), /second step using a drawing/);
      await node('home-canvas-preview');
      await press('home-continue');
      await until(() => value('composer') === draft, 'draft in the reopened composer');
      assert.equal((await node('lesson-title')).props.children, question);
      assert.equal((await api.continuePreview('macos')).lesson?.id, id);
      assert.ok((await api.reading(id, 'macos')).openedAt);
      assert.equal(find('mac-home'), undefined);
      console.log('Host and Mac root restart → Continue preview → same lesson ID and full unsent draft');

      const today = studyDate('UTC');
      const tomorrow = studyDate('UTC', new Date(Date.now() + 24 * 60 * 60 * 1000));
      const { result: { goalId } } = await api.studyCommand({
        kind: 'study.import', commandId: newCommandId(),
        share: {
          format: 'learnt.study-plan', version: 1,
          target: { title: 'API interview', description: 'Practice API integration', deadline: tomorrow, timezone: 'UTC' },
          timeline: { kind: 'fixed', dates: { retries: today, paging: tomorrow } },
          proposal: {
            summary: 'Practice API essentials.',
            sources: [{ kind: 'official', title: 'Stripe API', url: 'https://docs.stripe.com/api/idempotent_requests' }],
            activities: [
              { id: 'retries', skillId: 'backend.idempotency', title: 'Safe retries', description: 'Handle a lost response.', minutes: 15, sourceIndexes: [0] },
              { id: 'paging', skillId: 'backend.pagination', title: 'Cursor pagination', description: 'Check page boundaries.', minutes: 15, sourceIndexes: [0] },
            ],
          },
        },
      });
      await press('open-home');
      await node('home-due-retries');
      assert.equal(find('home-due-paging'), undefined);
      await press('home-due-retries');
      await until(() => find('lesson-title')?.props.children === 'Safe retries', 'due practice classroom');
      await node('tutor-message');
      const sessionId = (await api.studyPlan(goalId)).items.find((item) => item.id === 'retries')?.lessonId;
      assert.ok(sessionId);
      assert.equal((await api.snapshot(sessionId)).turns[0]?.status, 'completed');
      await press('open-home');
      await until(() => find('home-due-retries')?.props.accessibilityLabel === 'Resume Safe retries', 'resumable due practice');
      await press('home-due-retries');
      await until(() => find('lesson-title')?.props.children === 'Safe retries', 'resumed due classroom');
      assert.equal((await api.studyPlan(goalId)).items.find((item) => item.id === 'retries')?.lessonId, sessionId);
      console.log('Due item → new practice classroom → Resume returns to the same study lesson');

      await unmount();
      await host.stop();
      host = await startHost(library);
      await mount(5, id);
      await until(() => find('lesson-title')?.props.children === question, 'explicit lesson handoff');
      assert.equal(find('mac-home'), undefined);
      await until(() => value('composer') === draft, 'draft after explicit lesson handoff');
      console.log('Explicit launcher lesson handoff opens the requested classroom directly');

      await unmount();
      await host.stop();
      host = await startHost(secondLibrary);
      await mount(6);
      await until(() => value('home-question') === otherQuestion, 'never-started second question after restart');
      await press('home-start');
      await until(() => find('lesson-title')?.props.children === otherQuestion, 'normal start opens its classroom');
      assert.equal((await savedQuestions())[secondKey], undefined);
      console.log('Never-started draft survived restart and a normal start opened the new classroom');
    } finally {
      await unmount();
      try { await host?.stop(); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        await rm(fixture, { recursive: true, force: true });
      }
    }
  });

test('Mac Home starts the only due review, resumes it, and hides finished and upcoming reviews',
  { timeout: 45_000 }, async () => {
    const fixture = await mkdtemp(resolve('build', 'home-review-'));
    const library = resolve(fixture, 'library');
    const storage = questionFile(resolve(fixture, 'home-questions.json'));
    const today = studyDate('UTC');
    const lateToday = new Date(`${today}T23:30:00Z`);
    const reviewTime = new Date(lateToday.getTime() + 60 * 60 * 1000);
    const realFetch = globalThis.fetch;
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    const find = (id: string) => tree?.root.findAllByProps({ testID: id })[0];
    const node = (id: string) => until(() => find(id), id);
    const press = async (id: string) => {
      const button = await node(id);
      assert.ok(!button.props.disabled, `${id} is enabled`);
      await act(async () => { button.props.onPress(); });
    };

    try {
      host = await startHost(library, { before: lateToday, after: reviewTime });
      const { hostUrl, token } = host;
      const launch = { token, session: '', ...storage };
      Object.assign(globalThis, { learntTestLaunch: launch });
      const { default: App } = await import(new URL('./mac-home-app.mjs?due-review', import.meta.url).href);
      await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
      await until(() => launch.session, 'native bearer sign-in');
      const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
      const { result: { goalId } } = await api.studyCommand({
        kind: 'study.import', commandId: newCommandId(),
        share: {
          format: 'learnt.study-plan', version: 1,
          target: { title: 'API interview', description: 'Practice API integration', deadline: studyDate('UTC', reviewTime), timezone: 'UTC' },
          timeline: { kind: 'fixed', dates: { retries: today } },
          proposal: {
            summary: 'Practice API essentials.',
            sources: [{ kind: 'official', title: 'Stripe API', url: 'https://docs.stripe.com/api/idempotent_requests' }],
            activities: [
              { id: 'retries', skillId: 'backend.idempotency', title: 'Safe retries', description: 'Handle a lost response.', minutes: 15, sourceIndexes: [0] },
            ],
          },
        },
      });
      await press('home-due-retries');
      await node('tutor-message');
      const sessionId = (await api.studyPlan(goalId)).items[0]?.lessonId;
      assert.ok(sessionId);

      const answer = async (lessonId: string, value: string, correct = true) => {
        const question = await until(async () => (await api.questions(lessonId)).questions.at(-1)?.question, 'Demo question');
        const { result: { attempt } } = await api.command<SubmitAnswerResult>(lessonId, {
          kind: 'question.submit', commandId: newCommandId(), questionId: question.id, questionVersion: question.version, answer: value,
        });
        assert.equal(attempt.result.correct, correct);
      };
      const emptyDue = () => tree?.root.findAllByType('NativeText').find((item) => item.props.children === 'Nothing due today.');
      const reviewButton = 'home-review-retries-0';
      const reviewAction = (label: string) => until(() => find(reviewButton)?.props.accessibilityLabel === label, label);
      await answer(sessionId, '2');
      const completedPractice = await api.studyPlan(goalId);
      assert.deepEqual(dueStudyItems(completedPractice), []);
      assert.deepEqual(completedPractice.reviews.map(({ status }) => status), ['upcoming']);
      await press('open-home');
      await until(emptyDue, 'empty due card while the first review is upcoming');
      assert.equal(find(reviewButton), undefined);

      // Cross the plan's UTC date boundary within the same native session.
      host.advanceClock();
      const duePlan = await until(async () => {
        const plan = await api.studyPlan(goalId);
        return plan.today === studyDate('UTC', reviewTime) ? plan : undefined;
      }, 'host plan on the next UTC date');
      await press('open-search');
      await press('open-home');
      assert.deepEqual(dueStudyItems(duePlan), []);
      assert.deepEqual(duePlan.reviews.map(({ status }) => status), ['due']);
      await reviewAction('Start review: Safe retries');
      assert.equal(emptyDue(), undefined);
      assert.equal(find('home-due-retries'), undefined);

      const opened = async (lessonId: string) => {
        await until(() => find('lesson-title')?.props.children === 'Review · Safe retries', 'review classroom');
        assert.ok(tree?.root.findAllByProps({ lessonId, windowId }).length, 'Mac mounts the classroom with the receipt lesson ID');
      };
      const reviewCommands: { step: number; fresh: boolean }[] = [];
      let reviewId: string | undefined;
      globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
        const command = JSON.parse(String(args[1]?.body ?? '{}'));
        const response = await realFetch(...args);
        if (command.kind === 'study.review') {
          assert.equal(command.goalId, goalId);
          assert.equal(command.activityId, 'retries');
          reviewCommands.push({ step: command.step, fresh: command.fresh });
          assert.ok(response.ok);
          const { result } = await response.clone().json() as { result: StudyCommandResult };
          reviewId = result.sessionLessonId;
        }
        return response;
      };
      await press(reviewButton);
      const startedReview = await until(() => reviewId, 'study.review receipt');
      await opened(startedReview);
      console.log('One due review and zero due activities → Start review opens the exact study.review receipt lesson');

      await press('open-home');
      await reviewAction('Resume review: Safe retries');
      await press(reviewButton);
      await opened(startedReview);
      assert.deepEqual(reviewCommands, [{ step: 0, fresh: false }]);
      console.log('Resume review reopens the same lesson without another study.review command');

      await answer(startedReview, '6', false);
      await until(async () => (await api.studyPlan(goalId)).reviews[0]?.needsFresh, 'review ready for a fresh problem');
      await press('open-home');
      await reviewAction('Try a fresh problem: Safe retries');
      await press(reviewButton);
      await until(async () => (await api.questions(startedReview)).questions.length === 2, 'fresh question in the same review');
      await opened(startedReview);
      assert.equal(reviewId, startedReview);
      assert.deepEqual(reviewCommands, [{ step: 0, fresh: false }, { step: 0, fresh: true }]);
      console.log('Try a fresh problem opens the same review with a new exercise');

      await answer(startedReview, '9');
      const reviewed = await api.studyPlan(goalId);
      assert.deepEqual(reviewed.reviews.map(({ status }) => status), ['upcoming', 'completed']);
      await press('open-home');
      await until(emptyDue, 'empty due card after review completion');
      assert.equal(find(reviewButton), undefined);
      assert.equal(find('home-review-retries-1'), undefined);
      console.log('Completed and upcoming reviews are omitted and Home shows Nothing due today');
    } finally {
      globalThis.fetch = realFetch;
      if (tree) await act(async () => tree?.unmount());
      try { await host?.stop(); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        await rm(fixture, { recursive: true, force: true });
      }
    }
  });

test('Mac passage history keeps tutor and learner wording attached to the same passage after rename, reorder and restart',
  { timeout: 45_000 }, async () => {
    const fixture = await mkdtemp(resolve('build', 'notebook-history-'));
    const library = resolve(fixture, 'library');
    const storage = questionFile(resolve(fixture, 'home-questions.json'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    const mount = async (run: number, lessonId?: string) => {
      host = await startHost(library);
      const { token, hostUrl } = host;
      const launch = { token, session: '', ...storage };
      Object.assign(globalThis, { learntTestLaunch: launch });
      const { default: App } = await import(new URL(`./mac-home-app.mjs?history=${run}`, import.meta.url).href);
      await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} lessonId={lessonId} />); });
      await until(() => launch.session, 'native bearer sign-in');
      return createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    };
    const unmount = async () => {
      await act(async () => tree?.unmount());
      tree = undefined;
      await host?.stop();
      host = undefined;
    };
    const text = (root: ReactTestInstance | undefined, label: string) =>
      root?.findAllByType('NativeText').find((node) => node.children.join('') === label);
    const buttons = (label: string) => tree?.root.findAllByType('NativePressable').filter((button) => text(button, label)) ?? [];
    const press = async (label: string, index = 0) => {
      const button = await until(() => buttons(label)[index], label);
      assert.ok(!button.props.disabled, `${label} is enabled`);
      await act(async () => button.props.onPress());
    };
    const input = async (name: string, value: string) => {
      const field = await until(() => tree?.root.findAllByType('NativeTextInput').find((node) =>
        node.props.accessibilityLabel === name || node.props.testID === name), name);
      await act(async () => field.props.onChangeText(value));
    };
    const original = 'Where two rings cross, both distance measurements agree. A third ring can resolve the ambiguity.';
    const firstCorrection = 'Two distance rings can cross twice.';
    const corrected = 'A third range can distinguish the two candidate positions.';
    const title = 'Checking the two crossings';
    const panel = () => tree?.root.findAllByType('NativeView').find((node) => node.props.accessibilityLabel === 'Earlier passage wording');
    try {
      let api = await mount(1);
      await until(() => tree?.root.findAllByProps({ testID: 'home-question' })[0]?.props.editable, 'editable Home question');
      await input('home-question', 'How do distance rings help locate a receiver?');
      const start = await until(() => tree?.root.findAllByProps({ testID: 'home-start' })[0], 'Start lesson');
      await act(async () => start.props.onPress());
      const lesson = await until(async () => (await api.lessons()).lessons[0], 'saved lesson');
      const notebook = async () => (await api.snapshot(lesson.id)).notebook ?? [];
      await until(async () => (await api.snapshot(lesson.id)).turns[0]?.status === 'completed', 'initial Demo reply');
      await api.command(lesson.id, { kind: 'message.send', commandId: newCommandId(), text: 'Create a notebook page for this example.' });
      const tutorPage = await until(async () => (await notebook())[0], 'Demo tutor notebook page');
      const passage = tutorPage.blocks.find((block) => block.kind === 'passage');
      assert.ok(passage?.author === 'tutor' && passage.text.includes(original));
      await press('Notebook');
      await until(() => text(tree?.root, original), 'original tutor wording');
      const savePassage = async (wording: string) => {
        await press('Edit passage');
        await input('Notebook passage', `${wording}\n\n$r=ct$`);
        await press('Save passage');
        await until(() => text(tree?.root, wording), 'saved learner correction');
      };
      await savePassage(firstCorrection);
      const [firstSaved] = await notebook();
      assert.ok(firstSaved);
      for (let edit = 1; edit <= 9; edit++) {
        await api.command(lesson.id, { kind: 'notebook.compose', commandId: newCommandId(), pageId: firstSaved.id,
          expectedRevision: firstSaved.revision + edit - 1, blocks: firstSaved.blocks.map((block) => block.id === passage.id
            ? { kind: 'passage', id: block.id, text: `Learner working note ${edit}.` } : notebookBlockInput(block)) });
      }
      await until(() => text(tree?.root, 'Learner working note 9.'), 'synced learner revisions');
      await savePassage(corrected);
      await press('Rename');
      await input('Page title', title);
      await press('Save title');
      await until(async () => (await notebook())[0]?.title === title, 'saved new title');
      const [saved] = await notebook();
      assert.ok(saved);
      await api.command(lesson.id, { kind: 'notebook.compose', commandId: newCommandId(), pageId: saved.id, expectedRevision: saved.revision,
        blocks: [{ kind: 'passage', id: 'sibling-passage', text: 'An independent note.' }, ...saved.blocks.map(notebookBlockInput)] });
      await api.command(lesson.id, { kind: 'notebook.compose', commandId: newCommandId(), pageId: 'sibling-page', title: 'More notes' });
      await until(() => buttons('More notes')[0], 'second notebook page');
      await press('Move page down');
      await until(async () => (await notebook())[1]?.id === tutorPage.id, 'reordered notebook page');
      await unmount();

      api = await mount(2, lesson.id);
      await press('Notebook');
      await press(title);
      await until(() => text(tree?.root, corrected), 'current wording after restart');
      assert.equal(text(tree?.root, original), undefined);
      await press('Passage history');
      await until(() => text(panel(), 'No earlier wording for this passage.'), 'empty history on the neighboring passage');
      await press('Passage history');
      await press('Passage history', 1);
      await until(() => text(panel(), 'You · Revision 2'), 'first page of history');
      assert.equal(text(panel(), original), undefined);
      await press('Show older versions');
      await until(() => text(panel(), original), 'original tutor wording after restart');
      assert.ok(text(text(panel(), 'Tutor · Revision 1')?.parent, original));
      assert.ok(text(text(panel(), 'You · Revision 2')?.parent, firstCorrection));
      assert.equal(buttons('Show older versions').length, 0);
      assert.equal(text(panel(), corrected), undefined);
      assert.ok(text(tree?.root, corrected));
      assert.ok(text(panel(), 'Copy LaTeX'));
      assert.equal(panel()?.findAllByType('NativePressable').some((node) => node.props.accessibilityLabel?.startsWith('Edit equation: ')), false);
      const equation = tree?.root.findAllByType('NativePressable').find((node) => node.props.accessibilityLabel === 'Edit equation: r=ct');
      assert.ok(equation && !equation.props.disabled);
      await act(async () => equation.props.onPress());
      await until(() => tree?.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === 'LaTeX'), 'live equation editor');
      await press('Cancel equation');
      await press('Passage history', 1);
      assert.equal(panel(), undefined);
      assert.equal((await notebook())[1]?.blocks.find((block) => block.id === passage.id && block.kind === 'passage')?.author, 'learner');
    } finally {
      try { await unmount(); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        await rm(fixture, { recursive: true, force: true });
      }
    }
  });

test('a committed Home start reuses its IDs after a sibling starts another question and the app restarts',
  { timeout: 45_000 }, async () => {
    const fixture = await mkdtemp(resolve('build', 'home-two-windows-'));
    const library = resolve(fixture, 'library');
    const storage = questionFile(resolve(fixture, 'home-questions.json'));
    const trees = new Map<string, ReactTestRenderer>();
    const fetchFromHost = globalThis.fetch;
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    const unmount = async () => {
      await act(async () => trees.forEach((tree) => tree.unmount()));
      trees.clear();
    };
    const boot = async (run: number) => {
      host = await startHost(library);
      const { hostUrl, token } = host;
      const launch = { token, session: '', ...storage };
      Object.assign(globalThis, { learntTestLaunch: launch });
      const { default: App } = await import(new URL(`./mac-home-app.mjs?two-windows=${run}`, import.meta.url).href);
      return {
        stop: host.stop,
        api: createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) }),
        open: async (id: string) => {
          await act(async () => { trees.set(id, create(<App hostUrl={hostUrl} windowId={id} />)); });
          await until(() => find(id, 'home-question')?.props.editable, `editable Home in ${id}`);
        },
      };
    };
    const find = (id: string, testID: string) => trees.get(id)?.root.findAllByProps({ testID })[0];
    const input = async (id: string, text: string) => {
      const field = await until(() => find(id, 'home-question'), `question in ${id}`);
      await act(async () => { field.props.onChangeText(text); });
    };
    const press = async (id: string, testID: string) => {
      const button = await until(() => find(id, testID), `${testID} in ${id}`);
      assert.equal(!!button.props.disabled, false);
      await act(async () => { button.props.onPress(); });
    };
    const firstQuestion = 'Why do we need a common denominator for fractions?';
    const secondQuestion = 'What is the difference between speed and velocity?';
    const nextDraft = 'What makes a pendulum swing?';
    try {
      let session = await boot(1);
      await session.open(windowId);
      const { fingerprint } = await session.api.session();
      const firstKey = windowKey(fingerprint);
      const secondKey = windowKey(fingerprint, siblingId);
      await input(windowId, firstQuestion);
      let lost = false;
      globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
        const response = await fetchFromHost(...args);
        if (!lost && String(args[1]?.body ?? '').includes('"message.send"')) {
          assert.ok(response.ok);
          lost = true;
          throw new TypeError('Reply lost after the host committed the message');
        }
        return response;
      };
      try {
        await press(windowId, 'home-start');
        await until(() => lost && !find(windowId, 'home-start')?.props.disabled, 'first window can retry after lost response');
      } finally {
        globalThis.fetch = fetchFromHost;
      }
      const firstAttempt = (await storage.saved())[firstKey]?.attempt;
      assert.ok(firstAttempt);
      const { lessons: [firstLesson] } = await session.api.lessons();
      assert.ok(firstLesson);
      const firstLearner = (await session.api.snapshot(firstLesson.id)).messages.filter((message) => message.author === 'learner');
      assert.deepEqual(firstLearner.map((message) => message.text), [firstQuestion]);

      await session.open(siblingId);
      assert.equal(find(siblingId, 'home-question')?.props.value, '');
      await input(siblingId, secondQuestion);
      assert.equal(find(windowId, 'home-question')?.props.value, firstQuestion);
      await press(siblingId, 'home-start');
      await until(() => find(siblingId, 'tutor-message'), 'sibling starts a different lesson');
      assert.deepEqual((await storage.saved())[firstKey]?.attempt, firstAttempt);
      assert.equal((await storage.saved())[secondKey], undefined);
      await press(siblingId, 'open-home');
      await input(siblingId, nextDraft);
      await until(async () => (await storage.saved())[secondKey]?.text === nextDraft, 'sibling draft saved');
      await until(async () => (await session.api.snapshot(firstLesson.id)).turns[0]?.status === 'completed', 'first response saved');
      await unmount();
      await session.stop();

      session = await boot(2);
      await session.open(siblingId);
      await session.open(windowId);
      assert.equal(find(siblingId, 'home-question')?.props.value, nextDraft);
      assert.equal(find(windowId, 'home-question')?.props.value, firstQuestion);
      await session.open(newWindowId);
      assert.equal(find(newWindowId, 'home-question')?.props.value, '');
      const replayed: string[] = [];
      globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
        const body = JSON.parse(String(args[1]?.body ?? '{}'));
        if (args[1]?.method === 'POST' && (String(args[0]).endsWith('/lessons') || body.kind === 'message.send')) {
          replayed.push(body.commandId);
        }
        return fetchFromHost(...args);
      };
      try {
        await press(windowId, 'home-start');
        await until(() => find(windowId, 'lesson-title')?.props.children === firstQuestion, 'retry opens the first lesson');
      } finally {
        globalThis.fetch = fetchFromHost;
      }
      assert.deepEqual(replayed, [firstAttempt.lesson, firstAttempt.message]);
      assert.equal(find(siblingId, 'home-question')?.props.value, nextDraft);
      assert.equal((await storage.saved())[firstKey], undefined);
      assert.equal((await storage.saved())[secondKey]?.text, nextDraft);
      const { lessons } = await session.api.lessons();
      assert.deepEqual(lessons.map((lesson) => lesson.title).sort(), [firstQuestion, secondQuestion].sort());
      const secondLesson = lessons.find((lesson) => lesson.title === secondQuestion);
      assert.ok(secondLesson);
      const firstSnapshot = await session.api.snapshot(firstLesson.id);
      const secondSnapshot = await session.api.snapshot(secondLesson.id);
      assert.deepEqual(firstSnapshot.messages.filter((message) => message.author === 'learner'), firstLearner);
      assert.deepEqual(secondSnapshot.messages.filter((message) => message.author === 'learner').map((message) => message.text), [secondQuestion]);
      console.log('Two Mac windows → A reply lost after commit → B saves and starts → restart → A reuses both IDs with exactly one lesson and learner message each');

      // macOS did not restore the windows: the only window has an ID no saved question knows.
      await unmount();
      await session.stop();
      session = await boot(3);
      await session.open(unrestoredId);
      assert.equal(find(unrestoredId, 'home-question')?.props.value, nextDraft);
      assert.deepEqual(Object.keys(await storage.saved()), [windowKey(fingerprint, unrestoredId)]);
      console.log('Quit without window restoration → the new window takes the question its closed window left');
    } finally {
      await unmount();
      try { await host?.stop(); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        await rm(fixture, { recursive: true, force: true });
      }
    }
  });

test('Mac saves the second question in a tutor reply and revisits one frozen card after retry and restart',
  { timeout: 30_000 }, async () => {
    const fixture = await mkdtemp(resolve('build', 'save-question-'));
    const library = resolve(fixture, 'library');
    const realFetch = globalThis.fetch;
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    const mount = async (lessonId?: string) => {
      const running = host = await startHost(library);
      const launch = { token: running.token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
      Object.assign(globalThis, { learntTestLaunch: launch });
      const { default: App } = await import(new URL(`./mac-home-app.mjs?save-question=${lessonId ? 'reopen' : 'start'}`, import.meta.url).href);
      await act(async () => { tree = create(<App hostUrl={running.hostUrl} windowId={windowId} lessonId={lessonId} />); });
      await until(() => launch.session, 'native bearer sign-in');
      return createHostApi({
        baseUrl: running.hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }), fetch: realFetch,
      });
    };
    const find = (id: string) => tree?.root.findAllByProps({ testID: id })[0];
    const hasText = (node: NonNullable<ReturnType<typeof find>>, text: string) =>
      node.findAllByType('NativeText').some((child) => child.props.children === text);
    const action = (questionId: string, label: string) => find(`transcript-question-${questionId}`)
      ?.findAllByType('NativePressable').find((button) => hasText(button, label));
    try {
      const api = await mount();
      const prompt = await until(() => find('home-question'), 'Home question');
      await act(async () => prompt.props.onChangeText('Why do fractions need a common denominator?'));
      const start = await until(() => !find('home-start')?.props.disabled && find('home-start'), 'enabled Home start');
      await act(async () => start.props.onPress());
      const tutor = await until(() => find('tutor-message'), 'committed tutor reply');
      const [lesson] = (await api.lessons()).lessons;
      assert.ok(lesson);
      const { questions } = await api.questions(lesson.id);
      assert.equal(questions.length, 2);
      const [first, second] = questions.map(({ question }) => question);
      assert.ok(first && second && first.turnId && first.turnId === second.turnId);
      assert.match(second.prompt, /^Step 2 —/);
      const original = await api.snapshot(lesson.id);
      const exchange = original.messages.filter((message) => message.turnId === second.turnId);
      const source = exchange.find((message) => message.author === 'tutor');
      assert.ok(source);
      const frozen = original.objects?.find((object) => object.text === '$\\frac{1}{4} + \\frac{2}{3}$');
      assert.ok(frozen);
      for (const answer of ['11/12', '22/24']) {
        await act(async () => {
          await api.command<SubmitAnswerResult>(lesson.id, {
            kind: 'question.submit', commandId: newCommandId(), questionId: second.id, questionVersion: second.version, answer,
          });
        });
      }
      const beforeSave = await api.questions(lesson.id);
      const attempts = beforeSave.questions.find(({ question }) => question.id === second.id)?.attempts;
      assert.equal(attempts?.length, 2);
      await act(async () => {
        await api.command(lesson.id, {
          kind: 'object.update', commandId: newCommandId(), objectId: frozen.id,
          expectedRevision: frozen.revision, patch: { text: 'Updated canvas after the questions' },
        });
      });
      assert.deepEqual((await api.bank()).cards, []);
      const save = await until(() => action(second.id, 'Save to question bank'), 'save on the second question');
      const nativeQuestions = tutor.findAllByType('NativeView')
        .filter((node) => node.props.testID?.startsWith('transcript-question-'));
      assert.deepEqual(nativeQuestions.map((node) => node.props.testID),
        [`transcript-question-${first.id}`, `transcript-question-${second.id}`]);
      assert.ok(find(`transcript-question-${second.id}`)?.findAllByProps({ text: second.prompt }).length);

      const commands: SaveCardCommand[] = [];
      globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
        const response = await realFetch(...args);
        const cmd = JSON.parse(String(args[1]?.body ?? '{}'));
        if (cmd.kind === 'card.save') {
          commands.push(cmd);
          if (commands.length === 1) {
            assert.ok(response.ok, 'the host saved the card before the response was lost');
            throw new TypeError('Network request failed after save');
          }
        }
        return response;
      };
      await act(async () => {
        void save.props.onPress();
        void save.props.onPress();
      });
      const retry = await until(() => action(second.id, 'Retry saving to question bank'), 'retry after a lost response');
      assert.equal(commands.length, 1, 'rapid presses issue one save');
      const [committed] = (await api.bank()).cards;
      assert.ok(committed);
      assert.equal(committed.card.questionId, second.id);
      await act(async () => { await retry.props.onPress(); });
      assert.deepEqual(commands, [commands[0], commands[0]], 'retry replays the same second-question command');
      await until(() => {
        const row = find(`transcript-question-${second.id}`);
        return row && hasText(row, 'Saved to question bank');
      }, 'save confirmation');
      assert.ok(action(first.id, 'Save to question bank'));

      // A separate save intent, for example from the embedded classroom, uses the same persisted card.
      const duplicate = await api.command<SaveCardResult>(lesson.id, {
        kind: 'card.save', commandId: newCommandId(), questionId: second.id,
      });
      assert.equal(duplicate.result.created, false);
      assert.equal(duplicate.result.card.id, committed.card.id);

      globalThis.fetch = realFetch;
      await act(async () => tree?.unmount());
      tree = undefined;
      await host?.stop();
      host = undefined;
      const reopened = await mount(lesson.id);
      await until(() => {
        const row = find(`transcript-question-${second.id}`);
        return row && hasText(row, 'Saved to question bank');
      }, 'persisted saved state in the reopened transcript');
      assert.ok(action(first.id, 'Save to question bank'));
      const bank = await until(() => find('open-bank'), 'native Question Bank');
      await act(async () => bank.props.onPress());
      const revisit = await until(() => find('revisit'), 'Revisit on the persisted card');
      assert.equal(tree?.root.findAllByType('NativeView').filter((node) => node.props.testID === 'bank-card').length, 1);
      const beforeRevisit = await reopened.snapshot(lesson.id);
      await act(async () => revisit.props.onPress());
      const detail = await until(() => find('card-detail'), 'native Revisit detail');
      assert.ok(detail.findAllByProps({ text: second.prompt }).length);
      const diagram = detail.findByProps({ accessibilityLabel: 'The diagram as it was when the question was asked' });
      assert.ok(hasText(diagram, frozen.text.replace(/\$/g, '')));
      assert.ok(hasText(detail, '“11/12”'));
      assert.equal((await reopened.bank()).cards.length, 1);
      const saved = await reopened.revisitCard(lesson.id, committed.card.id);
      assert.deepEqual(saved.question, second);
      assert.equal(saved.card.savedBy, 'learner');
      assert.equal(saved.card.questionVersion, second.version);
      assert.deepEqual(saved.exchange, { turnId: second.turnId, messageId: source.id });
      assert.deepEqual(saved.messages, exchange);
      assert.deepEqual(saved.objects, original.objects);
      assert.deepEqual(saved.firstAttempt, attempts?.[0]);
      assert.equal(saved.attempts, attempts?.length);
      assert.deepEqual(await reopened.questions(lesson.id), beforeSave);
      assert.deepEqual(await reopened.snapshot(lesson.id), beforeRevisit);
      console.log('Saved question 2 of 2 from one native tutor reply. The lost receipt retry and a fresh duplicate command left one learner-saved card after the app and host restarted.');
      console.log('Native Revisit showed the exact second prompt, the as-asked diagram and first answer. The original source exchange and both attempts were preserved.');
    } finally {
      globalThis.fetch = realFetch;
      if (tree) await act(async () => tree?.unmount());
      try { await host?.stop(); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        await rm(fixture, { recursive: true, force: true });
      }
    }
  });

test('Mac transcript recovers pins across lost requests, lost receipts and another client saving',
  { timeout: 30_000 }, async () => {
    const fixture = await mkdtemp(resolve('build', 'keep-reply-'));
    const realFetch = globalThis.fetch;
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    try {
      host = await startHost(resolve(fixture, 'library'));
      const { hostUrl, token } = host;
      const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
      Object.assign(globalThis, { learntTestLaunch: launch });
      const { default: App } = await import(new URL('./mac-home-app.mjs?run=keep-reply', import.meta.url).href);
      await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
      await until(() => launch.session, 'native bearer sign-in');
      const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
      const find = (id: string) => tree?.root.findAllByProps({ testID: id })[0];
      const question = await until(() => find('home-question'), 'Home question');
      await act(async () => question.props.onChangeText('Why do fractions need a common denominator?'));
      const start = await until(() => !find('home-start')?.props.disabled && find('home-start'), 'enabled Home start');
      await act(async () => { start.props.onPress(); });

      const tutor = await until(() => find('tutor-message'), 'committed tutor reply');
      const action = (label: string) => tutor.findAllByType('NativePressable').find((node) =>
        node.findAllByType('NativeText').some((text) => text.props.children === label));
      const keep = action('Keep this on the canvas');
      assert.ok(keep);
      const learner = await until(() => find('learner-message'), 'learner message');
      assert.ok(!learner.findAllByType('NativeText').some((text) => text.props.children === 'Keep this on the canvas'));
      const [lesson] = (await api.lessons()).lessons;
      assert.ok(lesson);
      const before = await api.snapshot(lesson.id);
      const reply = before.messages.find((message) => message.author === 'tutor');
      assert.ok(reply);

      const commands: KeepReplyCommand[] = [];
      let committed = false;
      globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
        const response = await realFetch(...args);
        const command = JSON.parse(String(args[1]?.body ?? '{}'));
        if (command.kind === 'canvas.keep_reply') {
          commands.push(command);
          if (commands.length === 1) {
            committed = response.ok;
            throw new TypeError('Network request failed');
          }
        }
        return response;
      };

      await act(async () => {
        void keep.props.onPress();
        void keep.props.onPress();
      });
      const retry = await until(() => action('Retry keeping on canvas'), 'pin retry after lost response');
      assert.ok(committed);
      assert.equal(commands.length, 1, 'rapid presses submit only one request');
      const embedded = () => tree?.root.findByType('LearntClassroom');
      assert.equal(embedded()?.parent?.props.accessibilityElementsHidden, true);
      const saved = (await api.snapshot(lesson.id)).objects?.filter((object) => object.sourceMessageId === reply.id) ?? [];
      assert.equal(saved.length, 1);
      const [note] = saved;
      assert.ok(note);
      assert.equal(note.text, reply.text);
      await until(() => tree?.root.findAll((node) => Array.isArray(node.props.objects) &&
        node.props.objects.some((object: CanvasObject) => object.id === note?.id)).length, 'saved note in the Mac feed');

      await act(async () => { void retry.props.onPress(); });
      const canvas = await until(() => embedded()?.props.request.objectId && embedded(), 'focused embedded canvas');
      assert.equal(commands.length, 2);
      assert.ok(commands[0]?.commandId);
      assert.equal(commands[0].messageId, reply.id);
      assert.deepEqual(commands[1], commands[0], 'retry reuses the full command payload');
      assert.equal(canvas.props.request.mode, 'canvas');
      assert.equal(canvas.props.request.lessonId, lesson.id);
      assert.equal(canvas.props.request.objectId, note?.id);
      assert.equal(canvas.parent?.props.accessibilityElementsHidden, false);
      const after = await api.snapshot(lesson.id);
      assert.deepEqual(after.objects?.filter((object) => object.sourceMessageId === reply.id), saved);
      assert.deepEqual(after.messages, before.messages);

      const backToChat = async () => {
        const back = tree?.root.findAllByType('NativePressable').find((node) =>
          node.findAllByType('NativeText').some((text) => text.props.children === 'Back to chat'));
        assert.ok(back);
        await act(async () => { back.props.onPress(); });
      };
      await backToChat();
      const show = action('Show on canvas');
      assert.ok(show);
      await act(async () => { void show.props.onPress(); });
      assert.equal(embedded()?.props.request.objectId, note?.id);
      assert.equal(embedded()?.parent?.props.accessibilityElementsHidden, false);
      assert.equal(commands.length, 2, 'reopening a saved note sends no new pin command');
      console.log('Host committed the pin before the response was lost. Retry replayed the same command and focused the one saved note. The note links to the original reply.');

      await backToChat();
      const deleteNote = (objectId: string, expectedRevision: number) => api.command(lesson.id, {
        kind: 'object.delete', commandId: newCommandId(), objectId, expectedRevision,
      });
      await act(async () => { await deleteNote(note.id, note.revision); });
      const pinAgain = await until(() => action('Keep this on the canvas'), 'keep action after deleting the first note');
      let rejected = 0;
      globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
        const command = JSON.parse(String(args[1]?.body ?? '{}'));
        if (command.kind === 'canvas.keep_reply' && !rejected) {
          rejected++;
          return Response.json({ error: { code: 'not_found', message: 'Pin rejected for this test' } }, { status: 404 });
        }
        return realFetch(...args);
      };
      await act(async () => { await pinAgain.props.onPress(); });
      assert.ok(action('Retry keeping on canvas'));
      const alerts = () => tutor.findAllByType('NativeText').filter((node) => node.props.accessibilityRole === 'alert');
      assert.ok(alerts().some((node) => node.props.children === 'Pin rejected for this test'));

      const remote = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }), fetch: realFetch });
      const { result: remoteNote } = await remote.command<ObjectCommandResult>(lesson.id, {
        kind: 'canvas.keep_reply', commandId: newCommandId(), messageId: reply.id, x: 40, y: 50,
      });
      const showRemote = await until(() => action('Show on canvas'), 'show action for the note from another client');
      assert.equal(alerts().length, 0);
      await act(async () => { await showRemote.props.onPress(); });
      assert.equal(embedded()?.props.request.objectId, remoteNote.objectId);
      await backToChat();
      await act(async () => { await deleteNote(remoteNote.objectId, remoteNote.revision); });
      await until(() => action('Keep this on the canvas'), 'fresh keep action after removing the remote note');
      assert.equal(alerts().length, 0);
      console.log('A definitive rejection cleared when a separate client saved the reply. The Mac reopened the remote note and the old error stayed cleared when that note was removed.');

      const keepAfterDelete = action('Keep this on the canvas');
      assert.ok(keepAfterDelete);
      const lostRequests: KeepReplyCommand[] = [];
      globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
        const command = JSON.parse(String(args[1]?.body ?? '{}'));
        if (command.kind === 'canvas.keep_reply') {
          lostRequests.push(command);
          if (lostRequests.length === 1) throw new TypeError('Request lost before reaching the host');
        }
        return realFetch(...args);
      };
      await act(async () => { await keepAfterDelete.props.onPress(); });
      const retryLostRequest = await until(() => action('Retry keeping on canvas'), 'retry before any pin committed');
      assert.equal(lostRequests.length, 1);
      assert.equal((await api.snapshot(lesson.id)).objects?.filter((object) => object.sourceMessageId === reply.id).length, 0);
      const { result: otherNote } = await remote.command<ObjectCommandResult>(lesson.id, {
        kind: 'canvas.keep_reply', commandId: newCommandId(), messageId: reply.id, x: 60, y: 70,
      });
      await until(() => tree?.root.findAll((node) => Array.isArray(node.props.objects) &&
        node.props.objects.some((object: CanvasObject) => object.id === otherNote.objectId)).length, 'other client pin delivered to Mac');
      await act(async () => { await retryLostRequest.props.onPress(); });
      assert.deepEqual(lostRequests, [lostRequests[0], lostRequests[0]], 'retry preserves its original command');
      const liveNotes = (await api.snapshot(lesson.id)).objects?.filter((object) => object.sourceMessageId === reply.id);
      assert.deepEqual(liveNotes?.map((object) => object.id), [otherNote.objectId], 'retry reuses the note from the other device');
      assert.equal(embedded()?.props.request.objectId, otherNote.objectId);
      console.log('The first Mac request never reached the host. After another client pinned, the identical retry focused its note without creating a copy.');
    } finally {
      globalThis.fetch = realFetch;
      if (tree) await act(async () => tree?.unmount());
      try { await host?.stop(); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        await rm(fixture, { recursive: true, force: true });
      }
    }
  });

test('Mac Notebook exports selected teaching pages into a fresh library without private attempts',
  { timeout: 30_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'notebook-export-'));
    let tree: ReactTestRenderer | undefined;
    const hosts: Awaited<ReturnType<typeof startHost>>[] = [];
    t.after(async () => {
      try {
        await act(async () => tree?.unmount());
        await Promise.all(hosts.map((host) => host.stop()));
      } finally {
        delete (globalThis as { learntSaveLessonPack?: unknown }).learntSaveLessonPack;
        await rm(fixture, { recursive: true, force: true });
      }
    });
    const host = await startHost(resolve(fixture, 'source'));
    hosts.push(host);
    const launch = { token: host.token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    const destination = resolve(fixture, 'teaching-pack.json');
    let cancelSave = true;
    Object.assign(globalThis, {
      learntTestLaunch: launch,
      async learntSaveLessonPack(owner: string, filename: string, json: string) {
        assert.equal(owner, windowId);
        assert.match(filename, /^share-[a-f0-9]{24}-1\.0\.0\.json$/);
        if (cancelSave) return false;
        await writeFile(destination, json);
        return true;
      },
    });
    const { default: App } = await import(new URL('./mac-home-app.mjs?run=notebook-export', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={host.hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: host.hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const { result: { lesson } } = await api.createLesson('Simple machines');
    const selectedTitle = 'Fixed pulleys';
    const passage = 'A fixed pulley changes the direction of the pull. Trace the rope from the load to the free end.';
    const excludedPassage = 'My private Notebook reflection';
    const privateAnswer = '371.562';
    const creditTitle = 'Pulley teaching notes';
    const revisedCreditTitle = 'Workshop pulley teaching notes';
    const author = 'Workshop Studio';
    const imageTitle = 'Pulley sketch';
    const caption = 'Follow the rope from the hanging load to the free end.';
    const sharp = createRequire(hostBundle)('sharp');
    const diagram = Buffer.from('<svg width="360" height="150" xmlns="http://www.w3.org/2000/svg"><rect width="360" height="150" fill="#e7f2f7"/><path d="M55 20H305 M180 20V45 M123 121V86a57 57 0 0 1 114 0v42" fill="none" stroke="#1e4560" stroke-width="5"/><circle cx="180" cy="84" r="35" fill="#f6c971" stroke="#1e4560" stroke-width="5"/><circle cx="180" cy="84" r="6" fill="#1e4560"/><rect x="102" y="114" width="42" height="25" rx="4" fill="#357991"/><path d="m227 119 10 13 10-13" fill="none" stroke="#1e4560" stroke-width="5"/></svg>');
    const image = await api.uploadImage(new Blob([await sharp(diagram).png().toBuffer()], { type: 'image/png' }));
    await api.command(lesson.id, {
      kind: 'object.create', commandId: newCommandId(), objectId: 'pulley',
      importSource: { name: imageTitle, source: 'web' },
      object: { kind: 'image', assetHash: image.hash, text: imageTitle, x: 0, y: 0, width: 360, height: 150 },
    });
    await api.captionAsset(lesson.id, image.hash, caption);
    await api.command(lesson.id, {
      kind: 'notebook.compose', commandId: newCommandId(), pageId: 'pulleys', title: selectedTitle,
      blocks: [{ kind: 'passage', id: 'principle', text: passage }, { kind: 'diagram', id: 'sketch', objectIds: ['pulley'] }],
    });
    await api.command(lesson.id, {
      kind: 'notebook.compose', commandId: newCommandId(), pageId: 'private', title: 'Practice notes',
      blocks: [{ kind: 'passage', id: 'reflection', text: excludedPassage }],
    });
    await api.command(lesson.id, { kind: 'message.send', commandId: newCommandId(), text: 'How do I add fractions?' });
    const question = await until(async () => (await api.questions(lesson.id)).questions[0]?.question, 'Demo fractions question');
    const { result: { attempt } } = await api.command<SubmitAnswerResult>(lesson.id, {
      kind: 'question.submit', commandId: newCommandId(), questionId: question.id, questionVersion: question.version, answer: privateAnswer,
    });
    assert.equal(attempt.answer, privateAnswer);

    const root = () => tree!.root;
    const exportPanel = () => root().findAllByType('NativeView').find((node) => node.props.accessibilityLabel === 'Lesson pack export');
    const button = (label: string) => (exportPanel() ?? root()).findAllByType('NativePressable').find((node) =>
      node.props.accessibilityRole === 'button' && node.findAllByType('NativeText').some((text) => text.children.join('') === label));
    const press = async (label: string) => {
      const action = await until(() => {
        const candidate = button(label);
        return candidate && !candidate.props.disabled && candidate;
      }, `enabled ${label}`);
      await act(async () => action.props.onPress());
    };
    const checkbox = (label: string) => exportPanel()!.findAllByType('NativePressable').find((node) =>
      node.props.accessibilityRole === 'checkbox' && node.props.accessibilityLabel === label)!;
    const changeField = async (label: string, value: string) => {
      const input = exportPanel()!.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label)!;
      await act(async () => input.props.onChangeText(value));
    };
    const text = (value: string) => exportPanel()!.findAllByType('NativeText').some((node) => node.children.join('') === value);
    const capture = async (name: string) => {
      const directory = process.env.LEARNT_NOTEBOOK_EXPORT_PROOF_DIR;
      if (!directory) return;
      const json = tree!.toJSON();
      await writeFile(resolve(directory, name + '.json'), JSON.stringify(json));
    };

    const open = await until(() => root().findAllByProps({ testID: `lesson-${lesson.id}` })[0], 'lesson in sidebar');
    await act(async () => open.props.onPress());
    await press('Notebook');
    await press('Export lesson pack');
    assert.equal(button('Preview export')?.props.disabled, true);
    assert.deepEqual([checkbox(selectedTitle), checkbox('Practice notes')].map((row) => row.props.accessibilityState.checked),
      [false, false]);
    await changeField('Source title', creditTitle);
    await changeField('Author or creator', author);
    await capture('00-options');
    await act(async () => checkbox(selectedTitle).props.onPress());
    await capture('01-selection');
    await press('Preview export');
    assert.ok(text(passage));
    assert.ok(text(`${creditTitle} · ${author}`));
    assert.ok(text(`${selectedTitle} · ${caption}`));
    assert.ok(!text(excludedPassage));
    const previewImage = () => exportPanel()!.findAllByType('NativeImage').find((node) => node.props.accessibilityLabel === imageTitle);
    assert.match(previewImage()?.props.source.uri, /^data:image\/png;base64,/);
    await capture('02-preview');

    const imageToggle = `Include ${imageTitle}`;
    await act(async () => checkbox(imageToggle).props.onPress());
    assert.equal(checkbox(imageToggle).props.accessibilityState.checked, false);
    assert.equal(previewImage(), undefined);
    assert.ok(!text(`${selectedTitle} · ${caption}`));
    await press('Edit selection');
    await changeField('Source title', revisedCreditTitle);
    await press('Preview export');
    assert.ok(text(`${revisedCreditTitle} · ${author}`));
    assert.equal(checkbox(imageToggle).props.accessibilityState.checked, false);
    assert.equal(previewImage(), undefined);
    await capture('03-omitted');
    await press('Save lesson pack');
    assert.ok(!text('Lesson pack saved'));
    await assert.rejects(readFile(destination), { code: 'ENOENT' });
    cancelSave = false;
    await press('Save lesson pack');
    assert.ok(text('Lesson pack saved'));
    const bytes = await readFile(destination, 'utf8');
    const manifest = JSON.parse(bytes);
    assert.deepEqual(manifest.sources, [{ id: 'teaching-material', title: revisedCreditTitle, author }]);
    assert.deepEqual(manifest.activities, [{
      id: 'page-1', title: selectedTitle, prompt: 'Review Fixed pulleys.', explanation: passage,
      sourceIds: ['teaching-material'], capabilities: [],
    }]);
    assert.equal(manifest.assets, undefined);
    for (const excluded of [image.hash, imageTitle, caption, excludedPassage, privateAnswer, attempt.id, lesson.id]) {
      assert.ok(!bytes.includes(excluded));
    }

    const fresh = await startHost(resolve(fixture, 'recipient'));
    hosts.push(fresh);
    const session = await fetch(fresh.hostUrl + '/api/v1/auth/native', {
      method: 'POST', headers: { authorization: `Bearer ${fresh.token}` },
    });
    assert.ok(session.ok);
    const { token } = await session.json();
    const recipient = createHostApi({ baseUrl: fresh.hostUrl, headers: () => ({ authorization: `Bearer ${token}` }) });
    const source = { type: 'file' as const, manifest };
    const preview = await recipient.previewPackage(source);
    assert.deepEqual(preview.issues, []);
    await recipient.installPackage({ kind: 'package.install', commandId: newCommandId(), source, previewToken: preview.token });
    const opened = await recipient.openPackActivity({ id: manifest.id, version: manifest.version, activityId: 'page-1' });
    const snapshot = await recipient.snapshot(opened.lessonId);
    assert.deepEqual(snapshot.packMaterial?.activity, manifest.activities[0]);
    assert.deepEqual(snapshot.packMaterial?.sources, manifest.sources);
    assert.deepEqual(snapshot.messages, []);
    assert.deepEqual((await recipient.questions(opened.lessonId)).questions, []);
    assert.deepEqual((await recipient.bank()).cards, []);
    assert.deepEqual((await recipient.lessonAssets(opened.lessonId)).assets, []);
    await capture('04-saved');
    console.log('Mac Notebook exported one selected passage and credit. The saved manifest omitted the declined image and private attempt, and opened in a fresh library.');
  });

test('Mac edits an unstarted duration, refits overflow and preserves a stale draft', { timeout: 30_000 }, async () => {
  const fixture = await mkdtemp(resolve('build', 'study-duration-'));
  const realFetch = globalThis.fetch;
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  let tree: ReactTestRenderer | undefined;
  try {
    const before = new Date('2026-01-05T23:59:00Z');
    const after = new Date('2026-01-06T00:01:00Z');
    host = await startHost(resolve(fixture, 'library'), { before, after });
    const { hostUrl, token } = host;
    const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?run=duration', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }), fetch: realFetch });
    const writes: { command: StudyCommand; status: number }[] = [];
    let beforeMacWrite: (() => Promise<unknown>) | undefined;
    globalThis.fetch = async (input, init) => {
      if (input === `${hostUrl}/api/v1/study/commands` && typeof init?.body === 'string') {
        const write = beforeMacWrite;
        beforeMacWrite = undefined;
        await write?.();
        const response = await realFetch(input, init);
        writes.push({ command: JSON.parse(init.body), status: response.status });
        return response;
      }
      return realFetch(input, init);
    };

    const today = studyDate('UTC', before);
    const tomorrow = studyDate('UTC', after);
    const timing = { deadline: tomorrow, timezone: 'UTC', availability: Array<number>(7).fill(30) };
    const share: SharedFocusBundle = {
      format: 'learnt.study-plan', version: 2, prompts: [], milestoneIds: ['integration'], timeline: { kind: 'flexible' },
      target: { title: 'API interview practice', description: 'Practice safe API requests.', deadline: tomorrow, timezone: 'UTC' },
      proposal: {
        summary: 'Practice retries before API integration.',
        sources: [{ kind: 'official', title: 'Stripe API', url: 'https://docs.stripe.com/api/idempotent_requests' }],
        activities: [
          { id: 'retries', title: 'Safe retries', description: 'Handle a lost response.',
            skillId: 'backend.idempotency', minutes: 30, sourceIndexes: [0] },
          { id: 'integration', title: 'API integration drill', description: 'Use retries in a payment API.',
            skillId: 'backend.integration', minutes: 45, sourceIndexes: [0], prerequisiteIds: ['retries'] },
        ],
      },
    };
    const { result: { goalId } } = await api.studyCommand({ kind: 'study.import', commandId: newCommandId(), timing, share });
    const original = await api.studyPlan(goalId);
    const find = (predicate: Parameters<ReactTestRenderer['root']['findAll']>[0]) => tree?.root.findAll(predicate)[0];
    const field = () => find((node) => node.props.accessibilityLabel === 'Estimated minutes');
    const text = (pattern: RegExp) => find((node) => node.type === 'NativeText'
      && pattern.test(React.Children.toArray(node.props.children).join('')));
    const control = (label: string) => find((node) => node.type === 'NativePressable'
      && (node.props.accessibilityLabel === label || node.props.testID === label
        || node.findAll((child) => child.type === 'NativeText' && child.props.children === label).length > 0));
    const press = async (label: string) => {
      const button = await until(() => control(label), label);
      assert.ok(!button.props.disabled, `${label} is enabled`);
      await act(async () => { button.props.onPress(); });
    };
    const enter = async (value: string) => {
      const input = await until(field, 'estimated minutes field');
      await act(async () => { input.props.onChangeText(value); });
    };
    const editLabel = 'Edit duration for API integration drill';
    const expectedWrite = (index: number, status: number, expectedRevision: number, minutes: number, target = goalId) => {
      const { command, status: actualStatus } = writes[index]!;
      const { commandId, ...payload } = command;
      assert.ok(commandId);
      assert.equal(actualStatus, status);
      assert.deepEqual(payload, { kind: 'study.edit', goalId: target, expectedRevision, activity: { id: 'integration', minutes } });
    };

    await press('open-study-plan');
    await until(() => text(/Beyond capacity · 45 min/), 'overflow estimate');
    await until(() => text(/75 min planned/), 'original planned minutes');
    await press(editLabel);
    assert.equal(field()?.props.value, '45');
    assert.equal(control('Save and refit')?.props.disabled, true);
    await enter('0');
    assert.equal(control('Save and refit')?.props.disabled, true);
    await enter('20');
    await press('Save and refit');
    await until(() => text(new RegExp(`${tomorrow} · 20 min`)), 'refitted integration date');
    assert.ok(text(new RegExp(`${today} · 30 min`)));
    assert.ok(text(/50 min planned/));
    assert.equal(text(/Beyond capacity/), undefined);
    assert.equal(field(), undefined);
    expectedWrite(0, 200, original.revision, 20);
    const refitted = await api.studyPlan(goalId);
    assert.deepEqual(refitted.items.map(({ date }) => date), [today, tomorrow]);
    console.log('Mac duration fixture: 45-minute overflow moved onto the calendar at 20 minutes, with 50 minutes planned.');

    await press(editLabel);
    await enter('22');
    beforeMacWrite = () => api.studyCommand({ kind: 'study.edit', commandId: newCommandId(), goalId, expectedRevision: refitted.revision,
      activity: { id: 'integration', minutes: 25 } });
    await press('Save and refit');
    await until(() => text(/The plan changed. The current estimate is 25 min/), 'stale draft review');
    expectedWrite(1, 409, refitted.revision, 22);
    assert.equal(field()?.props.value, '22');
    assert.equal(control('Save and refit'), undefined);
    const newer = await api.studyPlan(goalId);
    assert.equal(newer.items[1]?.minutes, 25);
    await press('Use latest plan');
    assert.equal(field()?.props.value, '22');
    await press('Save and refit');
    await until(() => text(new RegExp(`${tomorrow} · 22 min`)), 'reviewed duration on the latest revision');
    expectedWrite(2, 200, newer.revision, 22);
    console.log('Mac duration fixture: the host rejected the stale revision with 409, and the 22-minute draft survived for explicit review.');

    const { result: { sessionLessonId } } = await api.studyCommand({
      kind: 'study.start', commandId: newCommandId(), goalId, activityId: 'retries',
    });
    assert.ok(sessionLessonId);
    const question = await until(async () => (await api.questions(sessionLessonId)).questions[0]?.question, 'Demo practice question');
    await press('Refresh library');
    await until(() => control('Open lesson'), 'started practice');
    assert.equal(control('Edit duration for Safe retries'), undefined);
    await api.command(sessionLessonId, { kind: 'question.submit', commandId: newCommandId(),
      questionId: question.id, questionVersion: question.version, answer: '2' });
    await press('Refresh library');
    await until(() => text(/Completed · 30 min/), 'completed practice');
    assert.equal(control('Edit duration for Safe retries'), undefined);
    assert.ok(control(editLabel));

    const current = await api.studyPlan(goalId);
    await api.studyCommand({ kind: 'study.archive', commandId: newCommandId(), goalId, expectedRevision: current.revision });
    const { result: { goalId: fixedGoal } } = await api.studyCommand({ kind: 'study.import', commandId: newCommandId(), share: {
      ...share, timeline: { kind: 'fixed', dates: { retries: today, integration: tomorrow } },
    } });
    await press('open-study-plan');
    await until(() => text(/Fixed calendar/), 'fixed-date plan');
    assert.equal(control('Edit duration for Safe retries'), undefined);
    assert.equal(control(editLabel), undefined);
    assert.equal(writes.length, 3);
    console.log('Mac duration fixture: started and completed practice and fixed-date activities offered no editor.');

    const fixed = await api.studyPlan(fixedGoal);
    await api.studyCommand({ kind: 'study.archive', commandId: newCommandId(), goalId: fixed.id, expectedRevision: fixed.revision });
    const replacementDate = '2026-01-07';
    const { result: { goalId: missedGoal } } = await api.studyCommand({
      kind: 'study.import', commandId: newCommandId(),
      timing: { ...timing, deadline: replacementDate, availability: [0, 25, 0, 20, 0, 0, 0] },
      share: {
        ...share, target: { ...share.target, deadline: replacementDate },
        proposal: { ...share.proposal, activities: [
          { ...share.proposal.activities[1]!, minutes: 25, prerequisiteIds: [] },
        ] },
      },
    });
    const readMissed = () => api.studyPlan(missedGoal);
    assert.equal((await readMissed()).items[0]?.date, today);
    host.advanceClock();
    const overdue = await until(async () => {
      const plan = await readMissed();
      return plan.today === tomorrow && plan;
    }, 'plan after midnight');
    assert.equal(overdue.items[0]?.suggestedDate, null);
    await press('open-study-plan');
    await until(() => text(/No slot fits this session/), 'initial recovery constraint');
    assert.equal(control('Accept new date'), undefined);

    await press(editLabel);
    await enter('20');
    await press('Save and refit');
    await until(() => text(new RegExp(`Proposed date ${replacementDate}`)), 'replacement date after shortening');
    assert.ok(text(new RegExp(`${today} · 20 min`)));
    expectedWrite(3, 200, overdue.revision, 20, missedGoal);
    const shortened = await readMissed();
    assert.deepEqual(shortened.items.map(({ date, minutes, suggestedDate }) => ({ date, minutes, suggestedDate })),
      [{ date: today, minutes: 20, suggestedDate: replacementDate }]);

    await press('Accept new date');
    await until(() => text(new RegExp(`${replacementDate} · 20 min`)), 'accepted recovery on the calendar');
    assert.equal((await readMissed()).items[0]?.date, replacementDate);
    assert.equal(writes.length, 5);
    const { command, status } = writes[4]!;
    const { commandId, ...payload } = command;
    assert.ok(commandId);
    assert.equal(status, 200);
    assert.deepEqual(payload, { kind: 'study.reschedule', goalId: missedGoal, expectedRevision: shortened.revision,
      activityId: 'integration', date: replacementDate });
    console.log('Mac duration and recovery fixture: shortening overdue work exposed a date, and only acceptance moved the booking.');
  } finally {
    globalThis.fetch = realFetch;
    if (tree) await act(async () => tree?.unmount());
    try { await host?.stop(); }
    finally {
      Reflect.deleteProperty(globalThis, 'learntTestLaunch');
      await rm(fixture, { recursive: true, force: true });
    }
  }
});

test('Mac Study Plan switches active goals without writing or letting a late plan replace the selection',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'study-goal-switch-'));
    let tree: ReactTestRenderer | undefined;
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    t.after(async () => {
      try { await act(async () => tree?.unmount()); }
      finally {
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    const { hostUrl, token } = host = await startHost(resolve(fixture, 'library'), {
      before: new Date('2026-01-05T12:00:00Z'), after: new Date('2026-01-06T12:00:00Z'),
    });
    const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const realFetch = globalThis.fetch;
    const { default: App } = await import(new URL('./mac-home-app.mjs?goal-switch', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }), fetch: realFetch });

    const seedGoal = async (title: string, activity: string, minutes: number, activityId: string) => {
      const timing = { deadline: '2026-01-16', timezone: 'UTC', availability: Array<number>(7).fill(60) };
      const { result: { goalId } } = await api.studyCommand({
        kind: 'study.import', commandId: newCommandId(), timing,
        share: {
          format: 'learnt.study-plan', version: 1, timeline: { kind: 'flexible' },
          target: { title, description: `Practice ${title}.`, deadline: timing.deadline, timezone: timing.timezone },
          proposal: {
            summary: `A study plan for ${title}.`,
            sources: [{ kind: 'official', title: `${title} reference`, url: 'https://example.com/reference' }],
            activities: [
              { id: activityId, title: activity, description: `Try ${activity}.`, skillId: `${activityId}.practice`, minutes, sourceIndexes: [0] },
              { id: 'review', title: `${title} follow-up`, description: `Review ${title}.`, minutes: 15,
                skillId: `${activityId}.review`, sourceIndexes: [0], prerequisiteIds: [activityId] },
            ],
          },
        },
      });
      return goalId;
    };
    const reliability = await seedGoal('API reliability', 'Safe retries', 25, 'retries');
    const performance = await seedGoal('API performance', 'Rate-limit budgeting', 35, 'limits');
    const archived = await seedGoal('Chemistry', 'Balance reactions', 20, 'reactions');
    const archivePlan = await api.studyPlan(archived);
    await api.studyCommand({ kind: 'study.archive', commandId: newCommandId(), goalId: archived, expectedRevision: archivePlan.revision });
    const { result: { sessionLessonId } } = await api.studyCommand({
      kind: 'study.start', commandId: newCommandId(), goalId: reliability, activityId: 'retries',
    });
    assert.ok(sessionLessonId);
    const question = await until(async () => (await api.questions(sessionLessonId)).questions[0]?.question, 'API reliability practice question');
    await api.command(sessionLessonId, { kind: 'question.submit', commandId: newCommandId(),
      questionId: question.id, questionVersion: question.version, answer: '2' });
    const originalReliability = await api.studyPlan(reliability);
    const originalPerformance = await api.studyPlan(performance);
    assert.ok(originalReliability.items[0]?.evidence.attemptId, 'API reliability has a cited practice submission');

    const writes: string[] = [];
    const slow = Promise.withResolvers<void>();
    let heldResponse: Response | undefined;
    let holdReliability = true;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? 'GET';
      if (url.origin === hostUrl) {
        if (method !== 'GET') writes.push(`${method} ${url.pathname}`);
        if (url.pathname === `${API_PREFIX}/study/${reliability}` && holdReliability) {
          holdReliability = false;
          const response = heldResponse = await realFetch(input, init);
          await slow.promise;
          return response;
        }
      }
      return realFetch(input, init);
    });

    const find = (id: string) => tree?.root.findAllByProps({ testID: id })[0];
    const isShown = (value: string) => tree?.root.findAllByType('NativeText').some((node) => node.children.join('').includes(value));
    const press = async (id: string) => {
      const button = await until(() => find(id), id);
      await act(async () => button.props.onPress());
    };
    const reliabilityChoice = `study-goal-${reliability}`;
    const performanceChoice = `study-goal-${performance}`;
    const performanceDate = originalPerformance.items[0]?.date;
    const followUpDate = originalReliability.items[1]?.date;
    assert.ok(performanceDate && followUpDate);
    const performanceSchedule = `${performanceDate} · 35 min · Not tested yet`;

    await press('open-study-plan');
    await until(() => isShown(performanceSchedule), 'API performance schedule and evidence');
    assert.ok(isShown('Rate-limit budgeting'));
    assert.ok(isShown('API performance reference'));
    assert.equal(find(performanceChoice)?.props.accessibilityState.selected, true);
    assert.equal(find(`study-goal-${archived}`), undefined);

    try {
      await press(reliabilityChoice);
      assert.ok((await until(() => heldResponse, 'held API reliability response')).ok);
      assert.equal(find(reliabilityChoice)?.props.accessibilityState.selected, true);
      assert.ok(isShown('Opening your study plan…'));
      assert.equal(isShown('Rate-limit budgeting'), false);
      await press(performanceChoice);
      await until(() => isShown(performanceSchedule), 'API performance while API reliability is still pending');
    } finally {
      await act(async () => slow.resolve());
    }
    assert.ok(isShown('Rate-limit budgeting'));
    assert.equal(isShown('API reliability reference'), false);
    assert.equal(find(performanceChoice)?.props.accessibilityState.selected, true);

    await press(reliabilityChoice);
    await until(() => isShown('View classroom submission'), 'API reliability practice evidence');
    assert.ok(isShown('Completed · 25 min · Solved on your own'));
    assert.ok(isShown(`${followUpDate} · 15 min`));
    assert.ok(isShown('API reliability reference'));
    assert.equal(isShown('Rate-limit budgeting'), false);
    await press(performanceChoice);
    await until(() => isShown(performanceSchedule), 'return to API performance');
    assert.equal(isShown('View classroom submission'), false);
    assert.deepEqual(writes, [], 'Browsing plans issues no host writes');
    assert.deepEqual(await api.studyPlan(reliability), originalReliability);
    assert.deepEqual(await api.studyPlan(performance), originalPerformance);
    assert.equal((await api.studyLibrary()).active?.id, performance);
  });

test('Mac links an authored questionnaire to the selected goal and opens its exact submission from Study Plan',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'assessment-goal-'));
    let tree: ReactTestRenderer | undefined;
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    t.after(async () => {
      try { await act(async () => tree?.unmount()); }
      finally {
        try { await host?.stop(); }
        finally {
          Reflect.deleteProperty(globalThis, 'learntTestLaunch');
          await rm(fixture, { recursive: true, force: true });
        }
      }
    });
    const { hostUrl, token } = host = await startHost(resolve(fixture, 'library'), {
      before: new Date('2026-01-05T12:00:00Z'), after: new Date('2026-01-06T12:00:00Z'),
    });
    const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?assessment-goal', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });

    const timing = { deadline: '2026-01-16', timezone: 'UTC', availability: Array<number>(7).fill(60) };
    const seedGoal = async (title: string, followUp: string) => (await api.studyCommand({
      kind: 'study.import', commandId: newCommandId(), timing,
      share: {
        format: 'learnt.study-plan', version: 1, timeline: { kind: 'flexible' },
        target: { title, description: `Practice ${title}.`, deadline: timing.deadline, timezone: timing.timezone },
        proposal: {
          summary: `A study plan for ${title}.`,
          sources: [{ kind: 'official', title: 'API design reference', url: 'https://example.com/reference' }],
          activities: [
            { id: 'retries', title: 'Safe retries', description: 'Retry without duplicating an operation.',
              skillId: 'Retries', minutes: 20, sourceIndexes: [0] },
            { id: 'follow-up', title: followUp, description: `Practice ${followUp}.`,
              skillId: followUp.toLowerCase().replaceAll(' ', '-'), minutes: 20, sourceIndexes: [0] },
          ],
        },
      },
    })).result.goalId;
    const chosenTitle = 'API reliability';
    const otherTitle = 'API performance';
    const missing = 'Cursor pagination';
    let chosenId!: string;
    let otherId!: string;
    await act(async () => {
      chosenId = await seedGoal(chosenTitle, missing);
      otherId = await seedGoal(otherTitle, 'Rate-limit budgeting');
    });
    const evidenceFor = async (id: string) => (await api.studyPlan(id)).items.map(({ evidence }) => evidence);
    const baseline = await evidenceFor(otherId);
    assert.ok(baseline.every(({ status, attemptId }) => status === 'unknown' && attemptId === null));
    assert.equal((await api.studyLibrary()).active?.id, otherId);

    const text = (node = tree!.root) => node.findAllByType('NativeText').map((entry) => entry.children.join('')).join('\n');
    const button = (label: string) => tree?.root.findAllByType('NativePressable').find((node) =>
      node.props.testID === label || (node.props.accessibilityLabel ?? text(node)) === label);
    const press = async (label: string) => {
      const control = await until(() => button(label), label);
      assert.ok(!control.props.disabled, `Disabled control: ${label}`);
      await act(async () => control.props.onPress());
    };
    const fill = async (label: string, value: string) => {
      const field = await until(() => tree?.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label), label);
      await act(async () => field.props.onChangeText(value));
    };
    const title = 'Safe retry assessment';
    const answer = 'Reuse the original request key';

    await press('open-assessments');
    await press('New questionnaire');
    assert.equal((await until(() => button('No study goal'), 'unlinked default')).props.accessibilityState.checked, true);
    assert.equal((await until(() => button(otherTitle), 'second active goal')).props.accessibilityState.checked, false);
    await press(chosenTitle);
    assert.equal(button(chosenTitle)?.props.accessibilityState.checked, true);
    await fill('Title', title);
    await fill('Objective', 'Explain how to retry without duplicating a request.');
    await press('Write a single-choice question');
    await fill('Prompt', 'How do you retry after a timeout?');
    await fill('Skill', 'Retries');
    await fill('Choice 1', answer);
    await fill('Choice 2', 'Generate a new request key');
    await press('Choice 1 is correct');
    await press('Add question');
    await press('Save questionnaire');
    const saved = await until(async () => (await api.assessments()).questionnaires.find((entry) => entry.title === title), title);
    assert.equal(saved.goalId, chosenId);
    t.diagnostic(`Composer saved ${saved.title} to ${chosenTitle}. ${otherTitle} was also available.`);

    await press('Preview');
    await press('Start round');
    await press(answer);
    await press('Submit answer');
    await press('Finish and debrief');
    await until(() => text().includes('Debrief'), 'finished Mac debrief');
    assert.match(text(), /On track/);
    assert.match(text(), /Still untested: Cursor pagination/);
    const { runs } = await api.assessments();
    assert.equal(runs.length, 1);
    const round = await api.assessmentRun(runs[0]!.id);
    const attemptId = round.responses[0]?.attempts[0]?.id;
    assert.ok(attemptId);
    assert.equal(round.state, 'finished');
    assert.deepEqual(round.readiness?.missing, [missing]);
    t.diagnostic(`Debrief showed ${round.readiness?.judgment}. Still untested: ${missing}.`);

    await press('open-study-plan');
    await press(`study-goal-${chosenId}`);
    const evidence = (await api.studyPlan(chosenId)).items.find((item) => item.skillId === 'Retries')?.evidence;
    assert.equal(evidence?.attemptId, attemptId);
    assert.deepEqual(evidence?.assessment, { runId: round.id, index: 0 });
    await press('View assessment submission');
    const cited = await until(() => tree?.root.findAllByType('NativeView').find((node) =>
      node.props.collapsable === false && typeof node.props.onLayout === 'function' && text(node).includes('Submission 1')), 'cited submission');
    assert.match(text(cited), new RegExp(answer));
    t.diagnostic(`Study Plan opened Submission 1: ${answer}. Attempt ${attemptId}.`);

    await press('open-study-plan');
    await until(() => text().includes('Rate-limit budgeting'), 'other goal plan');
    assert.equal(button('View assessment submission'), undefined);
    assert.deepEqual(await evidenceFor(otherId), baseline);
    t.diagnostic(`${otherTitle} had no submission link and its skill evidence was unchanged.`);
  });

test('Mac Study Plan resumes an unanswered diagnostic question and keeps its evidence after finishing early',
  { timeout: 45_000 }, async () => {
    const fixture = await mkdtemp(resolve('build', 'diagnostic-journey-'));
    const cleanup: Array<() => Promise<void>> = [];
    try {
      const bundle = resolve(fixture, 'learnt.mjs');
      await copyFile(hostBundle, bundle);
      await symlink(resolve('../web/dist'), resolve(fixture, 'web'), 'dir');
      const { hostUrl, token, stop } = await startHost(resolve(fixture, 'library'), undefined, { bundle });
      cleanup.unshift(stop);
      const launch = { token, session: '' };
      Object.assign(globalThis, { learntTestLaunch: launch });
      const { default: App } = await import(new URL('./mac-home-app.mjs?run=diagnostic', import.meta.url).href);
      let tree!: ReactTestRenderer;
      await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
      cleanup.unshift(async () => { await act(async () => tree.unmount()); });
      await until(() => launch.session, 'native bearer sign-in');
      const headers = { authorization: `Bearer ${launch.session}` };
      const api = createHostApi({ baseUrl: hostUrl, headers: () => headers });
      let goalId = '';
      await act(async () => {
        const { result } = await api.studyCommand({ kind: 'study.create', commandId: newCommandId(), target: {
          title: 'Backend API interview', description: 'Practice safe retries and cursor pagination.',
          deadline: studyDate('UTC', new Date(Date.now() + 14 * 86_400_000)), timezone: 'UTC', availability: Array(7).fill(60),
        } });
        goalId = result.goalId;
      });
      await until(async () => (await api.studyPlan(goalId)).research === 'ready', 'goal ready');
      const hasText = (pattern: RegExp) => tree.root.findAll((node) =>
        node.type === 'NativeText' && pattern.test(node.children.join(''))).length > 0;
      const press = async (id: string) => {
        const button = await until(() => tree.root.findAllByProps({ testID: id }).find((node) => !node.props.disabled), id);
        await act(async () => { button.props.onPress(); });
      };

      const browser = await chromium.launch();
      cleanup.unshift(() => browser.close());
      const context = await browser.newContext();
      async function openEmbedded() {
        const classroom = await until(() => tree.root.findAll((node) => node.type === 'LearntClassroom')[0], 'embedded classroom');
        assert.equal(classroom.parent?.props.accessibilityElementsHidden, false);
        const request = classroom.props.request;
        assert.equal(request.hostUrl, hostUrl);
        assert.equal(request.mode, 'chat');
        // Reproduce the AppKit navigation and request for the same host and lesson.
        const exchange = await context.request.get(`${hostUrl}/auth/embedded?${new URLSearchParams({ lesson: request.lessonId })}`,
          { headers, maxRedirects: 0 });
        assert.equal(exchange.status(), 303);
        const page = await context.newPage();
        await page.addInitScript(({ request, viewId }) => {
          Object.assign(window, { learntMacRequest: request, learntMacViewId: viewId });
        }, { request, viewId: `macview_${request.windowId}` });
        await page.goto(new URL(exchange.headers().location!, hostUrl).href);
        return { page, lessonId: String(request.lessonId) };
      }

      await press('open-study-plan');
      await until(() => hasText(/^Start diagnostic$/), 'Start diagnostic');
      await press('study-diagnostic');
      const started = await openEmbedded();
      const firstCard = started.page.getByRole('region', { name: 'Question', exact: true });
      await expect(firstCard).toContainText('Question 1 of 2');
      await firstCard.getByRole('textbox', { name: 'Your answer' }).fill('1');
      await firstCard.getByRole('button', { name: 'Check my answer' }).click();
      await expect(firstCard).toContainText('Question 2 of 2');
      await firstCard.getByTestId('question-step').first().click();
      await expect(firstCard.getByTestId('answer-result')).toContainText('Correct');
      const firstAttempt = (await api.questions(started.lessonId)).questions[0]!.attempts[0]!;
      assert.equal(firstAttempt.answer, '1');
      await press('diagnostic-study-plan');
      await started.page.close();
      await until(() => hasText(/^Resume diagnostic$/), 'Resume diagnostic');
      await press('study-diagnostic');
      const resumed = await openEmbedded();
      assert.equal(resumed.lessonId, started.lessonId);
      const resumedCard = resumed.page.getByRole('region', { name: 'Question', exact: true });
      await expect(resumedCard).toContainText('Question 2 of 2');
      await expect(resumedCard).toContainText('An API has 53 records');
      await expect(resumedCard.getByRole('textbox', { name: 'Your answer' })).toHaveValue('');
      console.log('Mac Study Plan reopened the same diagnostic at unanswered question 2 of 2.');

      await resumed.page.getByRole('button', { name: 'Finish early' }).click();
      await resumed.page.getByRole('button', { name: 'Finish diagnostic' }).click();
      await expect(resumed.page.getByRole('region', { name: 'Goal diagnostic' })).toContainText('Diagnostic finished');
      await expect(resumedCard.getByRole('button', { name: 'Check my answer' })).toHaveCount(0);
      await press('diagnostic-study-plan');
      await resumed.page.close();
      await until(() => hasText(/^Diagnostic finished$/) && hasText(/^Review diagnostic$/)
        && hasText(/Solved on your own$/) && hasText(/^Still untested: .*Cursor pagination/), 'finished Mac Study Plan with skill evidence');
      const plan = await api.studyPlan(goalId);
      assert.ok(plan.diagnosticFinishedAt);
      assert.deepEqual(plan.items.find((item) => item.id === 'retries')?.evidence,
        { status: 'independent', lessonId: started.lessonId, attemptId: firstAttempt.id });
      assert.equal(plan.items.find((item) => item.id === 'paging')?.evidence.status, 'unknown');
      const { questions } = await api.questions(resumed.lessonId);
      assert.deepEqual(questions[0]!.attempts, [firstAttempt]);
      assert.deepEqual(questions[1]!.attempts, []);
      console.log('Remounted Mac Study Plan showed completion. The first answer remained independent evidence and the second skill stayed untested.');
    } finally {
      try {
        for (const dispose of cleanup) await dispose();
      } finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        await rm(fixture, { recursive: true, force: true });
      }
    }
  });

test('Mac Study Plan opens each classroom submission with its frozen diagram and returns to the cited goal',
  { timeout: 45_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'classroom-readiness-'));
    let tree: ReactTestRenderer | undefined;
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let stopHost: (() => Promise<void>) | undefined;
    t.after(async () => {
      try {
        await browser?.close();
        await act(async () => tree?.unmount());
      } finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        try { await stopHost?.(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    const bundle = resolve(fixture, 'learnt.mjs');
    await copyFile(hostBundle, bundle);
    await symlink(resolve('../web/dist'), resolve(fixture, 'web'), 'dir');
    const { hostUrl, token, stop } = await startHost(resolve(fixture, 'library'), undefined, { bundle });
    stopHost = stop;
    const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?classroom-readiness', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const headers = { authorization: `Bearer ${launch.session}` };
    const api = createHostApi({ baseUrl: hostUrl, headers: () => headers });
    const seedGoal = async (title: string) => {
      const { result } = await api.studyCommand({ kind: 'study.create', commandId: newCommandId(), target: {
        title, description: 'Practice safe retries and cursor pagination.',
        deadline: studyDate('UTC', new Date(Date.now() + 14 * 86_400_000)), timezone: 'UTC', availability: Array(7).fill(60),
      } });
      await until(async () => (await api.studyPlan(result.goalId)).research === 'ready', `plan for ${title}`);
      return result.goalId;
    };
    const goalId = await seedGoal('API reliability');
    const { result: { sessionLessonId: lessonId } } = await api.studyCommand({
      kind: 'study.start', commandId: newCommandId(), goalId, activityId: 'retries',
    });
    assert.ok(lessonId);
    const question = await until(async () => (await api.questions(lessonId)).questions[0]?.question, 'practice question');
    const questionRef = { questionId: question.id, questionVersion: question.version };
    const objectId = 'retry-window';
    await api.command(lessonId, { kind: 'object.create', commandId: newCommandId(), objectId,
      object: { kind: 'ring', text: 'Retry window', x: 60, y: 80, width: 180, height: 180 } });
    const first = (await api.command<SubmitAnswerResult>(lessonId, {
      kind: 'question.submit', commandId: newCommandId(), ...questionRef, answer: '2',
    })).result.attempt;
    await api.command(lessonId, { kind: 'object.update', commandId: newCommandId(), objectId,
      expectedRevision: 1, patch: { x: 300 } });
    await api.command(lessonId, { kind: 'question.record', commandId: newCommandId(), ...questionRef, evidence: { kind: 'hint' } });
    const later = (await api.command<SubmitAnswerResult>(lessonId, {
      kind: 'question.submit', commandId: newCommandId(), ...questionRef, answer: '3',
    })).result.attempt;
    const { items } = await api.studyPlan(goalId);
    const tested = items.find(({ id }) => id === 'retries');
    assert.deepEqual(tested?.evidence, { status: 'independent', lessonId, attemptId: first.id });
    assert.deepEqual(tested.subsequentHelp, [{ lessonId, attemptId: later.id, assistance: ['feedback', 'hint'] }]);
    assert.equal(first.objectRevisions[objectId], 1);
    assert.equal(later.objectRevisions[objectId], 2);
    const other = await seedGoal('API performance');
    assert.equal((await api.studyLibrary()).active?.id, other);

    const control = (label: string) => tree!.root.findAllByType('NativePressable').find((node) =>
      node.props.testID === label || node.props.accessibilityLabel === label);
    const press = async (label: string) => {
      const action = await until(() => control(label), label);
      await act(async () => action.props.onPress());
    };
    const selectedGoal = `study-goal-${goalId}`;
    const independent = 'View classroom submission';
    const helped = 'View classroom submission · Earlier feedback · Hint';
    await press('open-study-plan');
    await press(selectedGoal);
    await until(() => control(helped), 'help recorded on the later submission');

    const proof = process.env.LEARNT_E2E_PROOF === '1' ? resolve('../.ade/tmp/classroom-readiness-proof') : undefined;
    browser = await chromium.launch();
    const viewport = { width: 1440, height: 960 };
    const context = await browser.newContext({ viewport, recordVideo: proof ? { dir: proof, size: viewport } : undefined });
    const page = await context.newPage();
    const viewId = `macview_${windowId}`;
    await page.addInitScript((id) => Object.assign(window, { learntMacViewId: id }), viewId);
    const savedView = { viewport: { x: 10, y: 20, zoom: 1 }, selectedObjectId: null, split: 0.34 };
    await api.saveCanvasView(lessonId, viewId, savedView);

    async function verifySubmission(label: string, id: string, number: number, ringCenter: string) {
      await press(label);
      const classroom = tree!.root.findByType('LearntClassroom');
      const request: NativeClassroomProps['request'] = classroom.props.request;
      assert.deepEqual(request, { mode: 'canvas', id: 0, draft: '', windowId, hostUrl, lessonId, attemptId: id });
      // Drive the existing embedded exchange from the Mac renderer request.
      const params = new URLSearchParams({ lesson: request.lessonId, attempt: request.attemptId! });
      const exchange = await context.request.get(`${hostUrl}/auth/embedded?${params}`, { headers, maxRedirects: 0 });
      assert.equal(exchange.status(), 303);
      const url = new URL(exchange.headers().location!, hostUrl);
      const route = `/api/v1/lessons/${lessonId}/attempts/${id}`;
      const submission = page.waitForResponse((response) => response.ok() && new URL(response.url()).pathname === route);
      await page.goto(url.href);
      assert.equal((await (await submission).json()).attempt.id, id);
      await expect(page.getByTestId('history-preview')).toContainText(`Attempt ${number} ·`);
      const ring = page.locator(`[data-object-id="${objectId}"][role="img"]`);
      await expect(ring).toBeVisible();
      await expect(ring.locator('.cobj__ring')).toHaveAttribute('cx', ringCenter);
      if (proof && number === 1) await page.screenshot({ path: resolve(proof, 'frozen-submission.png'), animations: 'disabled' });
      if (proof) await delay(1800);
      await press('back-to-study-goal');
      assert.equal(tree!.root.findAllByType('LearntClassroom').length, 0);
      await until(() => control(selectedGoal)?.props.accessibilityState.selected && control(helped), 'the same study goal and help row');
    }

    await verifySubmission(independent, first.id, 1, '150');
    await verifySubmission(helped, later.id, 2, '390');
    await context.close();
    if (proof) await page.video()!.saveAs(resolve(proof, 'classroom-submissions.webm'));
    assert.deepEqual((await api.canvasView(lessonId, viewId)).view?.viewport, savedView.viewport);
    t.diagnostic('Mac opened attempt 1 at ring center 150 and the later helped attempt at 390. Both returned to API reliability.');
  });

test('Mac keeps the saved diagram image through preview, answer and debrief after a live replacement',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'assessment-diagram-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer;
    t.after(async () => {
      try { await act(async () => tree?.unmount()); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    host = await startHost(resolve(fixture, 'library'));
    const { token, hostUrl } = host;
    const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?assessment-diagram', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const headers = { authorization: `Bearer ${launch.session}` };
    const api = createHostApi({ baseUrl: hostUrl, headers: () => headers });
    const { result: { lesson } } = await api.createLesson('GPS distance rings');
    const sharp = createRequire(hostBundle)('sharp');
    const upload = async (background: string, grid: string) => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480">
        <defs><pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M40 0H0V40" fill="none" stroke="${grid}" stroke-width="2"/>
        </pattern></defs><rect width="640" height="480" fill="${background}"/>
        <rect width="640" height="480" fill="url(#grid)"/>
      </svg>`;
      return api.uploadImage(new Blob([await sharp(Buffer.from(svg)).png().toBuffer()], { type: 'image/png' }));
    };
    const place = (objectId: string, assetHash: string) => api.command(lesson.id, {
      kind: 'object.create', commandId: newCommandId(), objectId,
      object: { kind: 'image', assetHash, text: 'Coordinate grid', x: 0, y: 0, width: 640, height: 480 },
    });
    const original = await upload('#e6f3fb', '#8dbad5');
    await place('original-grid', original.hash);
    await api.command(lesson.id, { kind: 'message.send', commandId: newCommandId(), text: 'How does GPS find my position?' });
    const question = await until(async () => (await api.questions(lesson.id)).questions.find(({ question }) =>
      question.skill?.id === 'gps.third-ring')?.question, 'GPS receiver diagram question');
    const { result: { card } } = await api.command<SaveCardResult>(lesson.id, {
      kind: 'card.save', commandId: newCommandId(), questionId: question.id,
    });

    const text = (node = tree.root) => node.findAllByType('NativeText').map((entry) => entry.children.join(''));
    const press = async (label: string) => {
      const control = await until(() => tree.root.findAllByType('NativePressable').find((node) => !node.props.disabled &&
        (node.props.accessibilityLabel ?? node.props.testID ?? text(node).join('')) === label), label);
      await act(async () => { control.props.onPress(); });
    };
    const fill = async (label: string, value: string) => {
      const input = tree.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label);
      assert.ok(input, label);
      await act(async () => { input.props.onChangeText(value); });
    };
    await press('open-assessments');
    await press('New questionnaire');
    await fill('Title', 'Find the GPS receiver');
    await fill('Objective', 'Use three satellite distances to locate the receiver.');
    await press(`Add card: ${question.prompt}`);
    await press('Save questionnaire');
    const saved = await until(async () => (await api.assessments()).questionnaires[0], 'saved questionnaire');
    assert.equal(saved.items[0]?.source?.cardId, card.id);

    const replacement = await upload('#fae9d5', '#d89c65');
    assert.notEqual(replacement.hash, original.hash);
    await api.command(lesson.id, { kind: 'object.delete', commandId: newCommandId(), objectId: 'original-grid', expectedRevision: 1 });
    await place('replacement-grid', replacement.hash);
    const live = (await api.snapshot(lesson.id)).objects.filter(({ kind, deleted }) => kind === 'image' && !deleted);
    assert.deepEqual(live.map(({ assetHash }) => assetHash), [replacement.hash]);

    const diagram = () => tree.root.findAllByType('NativeView').find((node) => node.props.testID === 'frozen-diagram');
    const checkDiagram = async (stage: string, point?: { x: number; y: number }) => {
      const layout = await until(() => {
        const preview = tree.root.findAllByType('NativeView').find((node) => node.props.testID === 'assessment-preview-question-1');
        return preview ?? diagram()?.parent?.parent;
      }, `${stage} layout`);
      await act(async () => { layout.props.onLayout({ nativeEvent: { layout: { width: 640 } } }); });
      const rendered = await until(diagram, `${stage} diagram`);
      const [image, ...others] = rendered.findAllByType('NativeImage');
      assert.ok(image, `${stage} should render the frozen image`);
      assert.equal(others.length, 0);
      const { source, style } = image.props;
      assert.deepEqual(source, { uri: `${hostUrl}${API_PREFIX}/assets/${original.hash}?preview=1`, headers });
      const response = await fetch(source.uri, { headers: source.headers });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') ?? '', /^image\//);
      const marks = rendered.findAllByType('NativeText').filter((node) => node.children.join('') === '✚');
      assert.equal(marks.length, point ? 1 : 0, stage);
      if (point) {
        const scale = style.width / 640;
        assert.ok(Math.abs(marks[0]!.props.style.left - (style.left + point.x * scale - 7)) < 0.01, stage);
        assert.ok(Math.abs(marks[0]!.props.style.top - (style.top + point.y * scale - 7)) < 0.01, stage);
      }
      t.diagnostic(`${stage}: ${original.hash}${point ? ` with mark (${point.x}, ${point.y})` : ''}`);
    };
    await press('Preview');
    await checkDiagram('Preview');
    await press('Start round');
    await until(() => text().includes(`Question 1 · ${question.skill!.label}`), 'active diagram question');
    await checkDiagram('Active answer');
    const point = { x: 300, y: 260 };
    await fill('X coordinate', String(point.x));
    await fill('Y coordinate', String(point.y));
    await press('Add mark');
    await press('Submit answer');
    await until(() => text().includes('Answer recorded. Feedback is held for the debrief.'), 'submitted answer');
    await checkDiagram('Submitted answer', point);
    await press('Finish and debrief');
    await until(() => text().includes('Debrief'), 'finished debrief');
    await checkDiagram('Debrief', point);
    const [round] = (await api.assessments()).runs;
    assert.ok(round);
    const finished = await api.assessmentRun(round.id);
    assert.deepEqual(finished.responses[0]?.attempts[0]?.answer, [point]);
    assert.equal(finished.responses[0]?.attempts[0]?.grade?.correct, true);
  });

test('Mac authors a multiple-choice question and the saved version grades the exact selection',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'questionnaire-choices-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer;
    t.after(async () => {
      try { await act(async () => tree?.unmount()); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    host = await startHost(resolve(fixture, 'library'));
    const { token, hostUrl } = host;
    const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?questionnaire-choices', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const prompt = 'Which of these numbers are prime?';
    const skill = 'Prime numbers';
    const options = ['2', '4', '7'];
    const text = (node = tree.root) => node.findAllByType('NativeText').map((entry) => entry.children.join(''));
    const see = (value: string) => until(() => text().includes(value), value);
    const control = (label: string) => tree.root.findAllByType('NativePressable').find((node) =>
      (node.props.accessibilityLabel ?? node.props.testID ?? text(node).join('')) === label);
    const press = async (label: string) => {
      const button = await until(() => control(label), label);
      assert.ok(!button.props.disabled, label);
      await act(async () => { await button.props.onPress(); });
    };
    const fill = async (label: string, value: string) => {
      const input = await until(() => tree.root.findAllByType('NativeTextInput').find((node) =>
        node.props.accessibilityLabel === label), label);
      await act(async () => { input.props.onChangeText(value); });
    };

    await press('open-assessments');
    await press('New questionnaire');
    await fill('Title', 'Prime number practice');
    await fill('Objective', 'Recognize prime numbers.');
    await press('Write a multiple-choice question');
    await fill('Prompt', prompt);
    await fill('Skill', skill);
    await fill('Choice 1', options[0]!);
    await fill('Choice 2', options[1]!);
    assert.ok(control('Add question')?.props.disabled, 'a key is required');
    await press('Choice 1 is correct');
    await press('Add choice');
    await press('Add choice');
    await fill('Choice 3', ` ${options[1]} `);
    await fill('Choice 4', options[2]!);
    await press('Choice 4 is correct');
    assert.ok(control('Add question')?.props.disabled, 'trimmed duplicate choices are invalid');
    await press('Remove choice 3');
    assert.equal(control('Choice 3 is correct')?.props.accessibilityState.checked, true, 'the key follows the remaining choice');
    await press('Add question');
    await see('2 (correct)');
    await see('7 (correct)');
    t.diagnostic(`Mac authoring  |  ${prompt}  |  2 (correct), 4, 7 (correct)`);

    await press('Save questionnaire');
    await see('Version 1 · 1 questions');
    await press('New version of Prime number practice');
    await see(prompt);
    await press('Save new version');
    await see('Version 2 · 1 questions');
    const saved = (await api.assessments()).questionnaires[0]!;
    assert.equal(saved.version, 2);
    assert.deepEqual(saved.items, [{
      kind: 'multiple', prompt, skill: { id: skill, label: skill }, options, hintCount: 0, canReveal: true,
    }]);
    await press('Preview');
    const preview = text(tree.root.findByProps({ testID: 'assessment-preview-question-1' }));
    for (const option of options) assert.ok(preview.includes(option));
    assert.doesNotMatch(preview.join(' '), /correct|answer key/i);
    t.diagnostic(`Public preview | Version ${saved.version} | Choices: ${options.join(', ')} | Key absent`);

    for (const [answer, correct] of [[['7', '2'], true], [['2'], false]] as const) {
      await press('Start round');
      await see(`Question 1 · ${skill}`);
      const active = (await api.assessments()).runs.find(({ state }) => state === 'active')!;
      const snapshot = await api.assessmentRun(active.id);
      assert.equal(snapshot.version, saved.version);
      assert.deepEqual(snapshot.questionnaire, saved);
      assert.doesNotMatch(JSON.stringify(snapshot), /"key"|"grade"|"criteria"/);
      for (const choice of tree.root.findAllByType('NativePressable').filter((node) => node.props.accessibilityRole === 'checkbox')) {
        assert.equal(choice.props.accessibilityState.checked, false, 'the learner starts with no marked choices');
      }
      if (correct) t.diagnostic(`Active snapshot | Version ${snapshot.version} | All choices unmarked | Key absent`);
      for (const choice of answer) await press(choice);
      await press('Submit answer');
      await see('Answer recorded. Feedback is held for the debrief.');
      const submitted = await api.assessmentRun(active.id);
      assert.equal(submitted.responses[0]?.attempts[0]?.grade, undefined);
      await press('Finish and debrief');
      const feedback = correct ? 'Correct.' : 'The selection differs from the answer key.';
      await see(feedback);
      const result = await api.assessmentRun(active.id);
      assert.deepEqual(result.responses[0]?.attempts[0]?.grade, { correct, feedback });
      t.diagnostic(`Host debrief    | Submitted: ${answer.join(', ')} | ${feedback}`);
      if (correct) await press('Back to assessments');
    }
  });

test('Mac authors a single-choice question, replaces its private key, and uses host grading',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'questionnaire-single-choice-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer;
    t.after(async () => {
      try { await act(async () => tree?.unmount()); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    host = await startHost(resolve(fixture, 'library'));
    const { token, hostUrl } = host;
    const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?questionnaire-single-choice', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const prompt = 'Which number is prime?';
    const skill = 'Prime numbers';
    const options = ['4', '9', '7'];
    const text = (node = tree.root) => node.findAllByType('NativeText').map((entry) => entry.children.join(''));
    const see = (value: string) => until(() => text().includes(value), value);
    const controls = () => tree.root.findAllByType('NativePressable');
    const control = (label: string) => controls().find((node) =>
      (node.props.accessibilityLabel ?? node.props.testID ?? text(node).join('')) === label);
    const press = async (label: string) => {
      const button = await until(() => control(label), label);
      assert.ok(!button.props.disabled, label);
      await act(async () => { await button.props.onPress(); });
    };
    const fill = async (label: string, value: string) => {
      const input = await until(() => tree.root.findAllByType('NativeTextInput').find((node) =>
        node.props.accessibilityLabel === label), label);
      await act(async () => { input.props.onChangeText(value); });
    };
    const checkedRadios = () => controls().filter(({ props }) =>
      props.accessibilityRole === 'radio' && props.accessibilityState.checked).map(({ props }) => props.accessibilityLabel);
    const checkedKeys = () => checkedRadios().filter((label) => /^Choice \d+ is correct$/.test(label));

    await press('open-assessments');
    await press('New questionnaire');
    await fill('Title', 'Prime number practice');
    await fill('Objective', 'Recognize prime numbers.');
    await press('Write a single-choice question');
    await see('Single-choice question');
    await fill('Prompt', prompt);
    await fill('Skill', skill);
    await press('Add choice');
    for (const [index, option] of options.entries()) await fill(`Choice ${index + 1}`, option);
    assert.ok(control('Add question')?.props.disabled, 'a key is required');
    await press('Choice 1 is correct');
    assert.deepEqual(checkedKeys(), ['Choice 1 is correct']);
    t.diagnostic(`Author | ${prompt} | ${options.join(', ')} | Key: ${options[0]}`);
    await press('Choice 3 is correct');
    await press('Choice 3 is correct');
    assert.deepEqual(checkedKeys(), ['Choice 3 is correct'], 'choosing a new key clears the first and reselecting keeps the key');
    await press('Add question');
    await see('7 (correct)');
    assert.ok(!text().includes('4 (correct)'));
    t.diagnostic(`Author | Key changed to ${options[2]} | ${options[0]} cleared`);

    await press('Save questionnaire');
    await see('Version 1 · 1 questions');
    const saved = (await api.assessments()).questionnaires[0]!;
    assert.deepEqual(saved.items, [{
      kind: 'single', prompt, skill: { id: skill, label: skill }, options, hintCount: 0, canReveal: true,
    }]);
    await press('Preview');
    const preview = text(tree.root.findByProps({ testID: 'assessment-preview-question-1' }));
    for (const option of options) assert.ok(preview.includes(option));
    assert.doesNotMatch(preview.join(' '), /correct|answer key/i);
    t.diagnostic(`Preview | Version ${saved.version} | Choices: ${options.join(', ')} | Key absent`);

    for (const [index, correct] of [[2, true], [0, false]] as const) {
      await press('Start round');
      await see(`Question 1 · ${skill}`);
      const active = (await api.assessments()).runs.find(({ state }) => state === 'active')!;
      const snapshot = await api.assessmentRun(active.id);
      assert.deepEqual(snapshot.questionnaire, saved);
      assert.doesNotMatch(JSON.stringify(snapshot), /"key"|"grade"|"criteria"/);
      const learnerRadios = controls().filter(({ props }) => props.accessibilityRole === 'radio');
      assert.deepEqual(learnerRadios.map(({ props }) => props.accessibilityLabel), options);
      assert.deepEqual(checkedRadios(), []);
      await press(options[1]!);
      await press(options[index]!);
      assert.deepEqual(checkedRadios(), [options[index]]);
      if (correct) t.diagnostic(`Round | Changed selection from ${options[1]} to ${options[index]} | Only ${options[index]} selected`);
      await press('Submit answer');
      await see('Answer recorded. Feedback is held for the debrief.');
      const submitted = await api.assessmentRun(active.id);
      assert.deepEqual(submitted.responses[0]?.attempts[0]?.answer, [index]);
      assert.doesNotMatch(JSON.stringify(submitted), /"key"|"grade"|"criteria"/);
      await press('Finish and debrief');
      const feedback = correct ? 'Correct.' : 'The selection differs from the answer key.';
      await see(feedback);
      const result = await api.assessmentRun(active.id);
      assert.deepEqual(result.responses[0]?.attempts[0]?.grade, { correct, feedback });
      assert.doesNotMatch(JSON.stringify(result), /"key"|"criteria"/);
      t.diagnostic(`Debrief | Submitted ${options[index]} | Host graded ${correct ? 'correct' : 'incorrect'} | Key absent`);
      if (correct) await press('Back to assessments');
    }
  });

test('Mac authors a multiline code question and keeps its rubric private until debrief',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'questionnaire-code-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer;
    t.after(async () => {
      try { await act(async () => tree?.unmount()); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    host = await startHost(resolve(fixture, 'library'));
    const { token, hostUrl } = host;
    const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?questionnaire-code', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const title = 'First match practice';
    const prompt = 'Write a function that returns the first even number.';
    const skill = 'Iteration';
    const publicCriteria = 'Return undefined if there is no match.';
    const rubric = 'Check that the loop stops immediately after the first match.';
    const code = 'function firstEven(numbers) {\n  for (const n of numbers) {\n    if (n % 2 === 0) return n;\n  }\n}\n';
    const text = (node = tree.root) => node.findAllByType('NativeText').map((entry) => entry.children.join(''));
    const see = (value: string) => until(() => text().includes(value), value);
    const control = (label: string) => tree.root.findAllByType('NativePressable').find((node) =>
      (node.props.accessibilityLabel ?? node.props.testID ?? text(node).join('')) === label);
    const press = async (label: string) => {
      const button = await until(() => control(label), label);
      assert.ok(!button.props.disabled, label);
      await act(async () => { await button.props.onPress(); });
    };
    const input = (label: string) => until(() => tree.root.findAllByType('NativeTextInput').find((node) =>
      node.props.accessibilityLabel === label), label);
    const fill = async (label: string, value: string) => {
      const field = await input(label);
      await act(async () => { field.props.onChangeText(value); });
    };
    const privateUntilDebrief = (snapshot: object) => {
      const serialized = JSON.stringify(snapshot);
      assert.doesNotMatch(serialized, /"rubric"/);
      assert.ok(!serialized.includes(rubric));
      assert.ok(!text().includes(rubric));
    };

    await press('open-assessments');
    await press('New questionnaire');
    await fill('Title', title);
    await fill('Objective', 'Practice searching arrays.');
    await press('Write a code question');
    await see('Multiline code question');
    await fill('Prompt', prompt);
    await fill('Skill', skill);
    await fill('Public evaluation criteria (optional)', publicCriteria);
    await fill('Private rubric', '  ');
    assert.ok(control('Add question')?.props.disabled, 'a private rubric is required');
    await fill('Private rubric', rubric);
    await press('Add question');
    await see(publicCriteria);
    t.diagnostic(`Author | Multiline code question | ${prompt}`);
    await press('Save questionnaire');

    await see('Version 1 · 1 questions');
    const library = await api.assessments();
    const saved = library.questionnaires[0]!;
    assert.equal(saved.title, title);
    assert.deepEqual(saved.items, [{
      kind: 'code', prompt, skill: { id: skill, label: skill }, publicCriteria, hintCount: 0, canReveal: false,
    }]);
    await press('Preview');
    const preview = text(tree.root.findByProps({ testID: 'assessment-preview-question-1' }));
    assert.ok(preview.includes(prompt) && preview.includes(publicCriteria));
    privateUntilDebrief(library);
    t.diagnostic(`Reopen | Version ${saved.version} | ${publicCriteria} | Private rubric withheld`);

    await press('Start round');
    await see(`Question 1 · ${skill}`);
    const { id } = (await api.assessments()).runs.find(({ state }) => state === 'active')!;
    const active = await api.assessmentRun(id);
    assert.deepEqual(active.questionnaire, saved);
    assert.ok(text().includes(publicCriteria));
    privateUntilDebrief(active);
    const answer = await input('Your answer');
    assert.equal(answer.props.multiline, true);
    assert.ok(answer.props.style.some((style: { fontFamily?: string }) => style?.fontFamily === 'Menlo'));
    await fill('Your answer', code);
    assert.equal((await input('Your answer')).props.value, code);
    await press('Submit answer');
    await see(code);
    const submitted = await api.assessmentRun(id);
    assert.equal(submitted.responses[0]?.attempts[0]?.answer, code);
    privateUntilDebrief(submitted);
    t.diagnostic(`Submit | Multiline code field | ${code.trimEnd().split('\n').length} lines preserved exactly | Private rubric withheld`);

    await press('Finish and debrief');
    await see(rubric);
    await press('Back to assessments');
    await press('Open debrief');
    await see(rubric);
    await see(code);
    const finished = await api.assessmentRun(id);
    assert.equal(finished.state, 'finished');
    assert.equal(finished.responses[0]?.attempts[0]?.answer, code);
    assert.equal(finished.responses[0]?.rubric, rubric);
    t.diagnostic(`Debrief | Reopened with the original code | ${rubric}`);
  });

test('Mac saves a questionnaire revision, preserves started rounds, and rejects a stale editor',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'questionnaire-version-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer;
    t.after(async () => {
      try { await act(async () => tree?.unmount()); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        try { await host?.stop(); }
        finally { await rm(fixture, { recursive: true, force: true }); }
      }
    });
    host = await startHost(resolve(fixture, 'library'));
    const { token, hostUrl } = host;
    const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?questionnaire-version', import.meta.url).href);
    await act(async () => { tree = create(<App hostUrl={hostUrl} windowId={windowId} />); });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const skill = { id: 'retries', label: 'Safe retries' };
    const first = 'When should a request time out?';
    const second = 'When is a request safe to retry?';
    const publicCriteria = 'Explain how duplicate work is prevented.';
    const rubric = 'Look for reuse of the original idempotency key.';
    const { result: { goalId } } = await api.studyCommand({
      kind: 'study.create', commandId: newCommandId(),
      target: { title: 'API interview', description: 'Practice API reliability.',
        deadline: studyDate('UTC', new Date(Date.now() + 7 * 86_400_000)),
        timezone: 'UTC', availability: [30, 30, 30, 30, 30, 30, 30] },
    });
    assert.ok(goalId);
    const original: AssessmentDraft = {
      title: 'Reliable requests', objective: 'Practice retries.', format: 'pair', goalId,
      items: [
        { kind: 'text', prompt: first, skill, rubric: 'Look for a bounded wait.' },
        { kind: 'text', prompt: second, skill, publicCriteria, rubric },
      ],
    };
    const seeded = await api.assessmentCommand({ kind: 'save', commandId: newCommandId(), questionnaire: original });
    assert.equal(seeded.kind, 'save');
    assert.equal(seeded.version, 1);

    const content = () => tree.root.findAllByType('NativeText').map((node) => node.children.join(''));
    const see = (text: string) => until(() => content().includes(text), text);
    const press = async (label: string) => {
      const button = await until(() => tree.root.findAllByType('NativePressable').find((node) =>
        (node.props.accessibilityLabel ?? node.props.testID ??
          node.findAllByType('NativeText').map((text) => text.children.join('')).join('')) === label), label);
      assert.ok(!button.props.disabled, label);
      await act(async () => { await button.props.onPress(); });
    };
    const input = (label: string) => tree.root.findAllByType('NativeTextInput').find((node) => node.props.accessibilityLabel === label)!;
    const seePairEditor = async (version: number) => {
      await see(`Based on version ${version}`);
      const format = tree.root.findByProps({ accessibilityRole: 'radiogroup', accessibilityLabel: 'Questionnaire format' });
      const checked = format.findAllByType('NativePressable').filter(({ props }) =>
        props.accessibilityRole === 'radio' && props.accessibilityState.checked);
      assert.deepEqual(checked.map(({ props }) => props.accessibilityLabel), ['Pair programming']);
    };

    await press('open-assessments');
    await press('Preview');
    await press('Start round');
    await see('Pair programming · Version 1');
    await see(first);
    const firstRun = (await api.assessments()).runs.find(({ version }) => version === 1)!;
    await press('Back to assessments');
    await press('New version of Reliable requests');
    await seePairEditor(1);
    assert.equal(input('Title').props.value, original.title);
    assert.equal(input('Objective').props.value, original.objective);
    await see(publicCriteria);
    assert.ok(!content().includes(rubric));
    await press('Move question 2 up');
    assert.ok(content().indexOf(second) < content().indexOf(first));
    await press('Save new version');
    await see('Version 2 · 2 questions');
    const saved = (await api.assessments()).questionnaires[0]!;
    assert.equal(saved.id, seeded.id);
    assert.equal(saved.version, 2);
    assert.equal(saved.format, original.format);
    assert.equal(saved.goalId, goalId);
    assert.deepEqual(saved.items.map(({ prompt }) => prompt), [second, first]);
    assert.equal(saved.items[0]?.publicCriteria, publicCriteria);
    assert.ok(!JSON.stringify(saved).includes(rubric));

    await press('Preview');
    await press('Start round');
    await see('Pair programming · Version 2');
    await see(second);
    assert.ok(!content().includes(rubric));
    const secondRun = (await api.assessments()).runs.find(({ version }) => version === 2)!;
    assert.equal(secondRun.assessmentId, firstRun.assessmentId);
    await press('Finish early');
    await press('Finish round and open debrief');
    await until(async () => (await api.assessmentRun(secondRun.id)).state === 'finished', 'version 2 debrief');
    assert.equal((await api.assessmentRun(secondRun.id)).responses[0]?.rubric, rubric);
    await press('Back to assessments');
    await press('Open round');
    await see('Pair programming · Version 1');
    await see(first);
    const frozen = await api.assessmentRun(firstRun.id);
    assert.equal(frozen.version, 1);
    assert.deepEqual(frozen.questionnaire.items.map(({ prompt }) => prompt), [first, second]);
    t.diagnostic('Mac started version 1, then saved the reordered version 2 under the same questionnaire ID.');
    t.diagnostic('The new round opened on the reordered authored question and kept its rubric for debrief. The first round reopened on version 1 in its original order.');

    await press('Back to assessments');
    await press('New version of Reliable requests');
    await seePairEditor(2);
    await act(async () => input('Title').props.onChangeText('My unsaved title'));
    const otherSave = await api.assessmentCommand({
      kind: 'save', id: saved.id, expectedVersion: saved.version, commandId: newCommandId(),
      questionnaire: { ...original, title: 'Updated on another client', items: [{ kind: 'keep', index: 0 }] },
    });
    assert.equal(otherSave.kind, 'save');
    assert.equal(otherSave.version, 3);
    await press('Save new version');
    await see('The questionnaire changed. Reload before saving a new version.');
    assert.equal(input('Title').props.value, 'My unsaved title');
    const latest = (await api.assessments()).questionnaires[0]!;
    assert.equal(latest.version, 3);
    assert.equal(latest.title, 'Updated on another client');
    await press('Cancel');
    await press('New version of Updated on another client');
    await seePairEditor(3);
    assert.equal(input('Title').props.value, latest.title);
    t.diagnostic('A competing save advanced the questionnaire to version 3. The stale Mac save showed the host conflict, kept the draft, and reopened the latest version after cancel.');
  });

test('Home questions survive two windows, slow writes and a damaged file', async () => {
  let file: string | null = null;
  // Runs once between a window's read and its write, where another window's save can land.
  let between: (() => Promise<unknown>) | undefined;
  Object.assign(globalThis, { learntTestLaunch: {
    token: null,
    readHomeQuestions: async () => file,
    writeHomeQuestions: async (json: string, expected: string | null) => {
      const other = between;
      between = undefined;
      await other?.();
      if (file !== expected) return false;
      file = json;
      return true;
    },
  } });
  // Each bundle instance has its own write queue, as two app processes do.
  const open = async (instance: string) =>
    await import(new URL(`./home-question-storage.mjs?window=${instance}`, import.meta.url).href) as typeof import('../src/homeQuestionStorage');
  const modules = [await open('first'), await open('second')];
  const [first, second] = modules.map((module) => module.homeQuestionStorage);
  // Both windows are open wherever a question is read.
  const closeSibling = modules.map((module) => (module.openHomeWindow(windowId), module.openHomeWindow(siblingId)));
  const saved = () => JSON.parse(file ?? '{}') as Record<string, { text: string; attempt?: HomeAttempt }>;
  try {
    const one = first('one', windowId, {});
    const two = second('two', windowId, {});
    const sibling = second('one', siblingId, {});
    between = () => two.edit('second');
    await one.edit('first');
    assert.equal(between, undefined);
    assert.equal(saved()[windowKey('one')]?.text, 'first');
    assert.equal(saved()[windowKey('two')]?.text, 'second');

    const other = second('one', windowId, {});
    let theirs: HomeAttempt | undefined;
    between = async () => { theirs = await other.prepare('Why is the sky blue?'); };
    const mine = await one.prepare('Why is the sky blue? ');
    assert.ok(theirs);
    assert.deepEqual(mine, theirs);
    await other.edit('A newer question');
    await one.clear(mine);
    assert.equal(saved()[windowKey('one')]?.text, 'A newer question');
    assert.deepEqual(await one.prepare('Why is the sky blue?'), mine);
    await other.clear(mine);
    assert.equal(saved()[windowKey('one')], undefined);
    assert.equal(saved()[windowKey('two')]?.text, 'second');

    file = '{"library:one"';
    assert.equal(await one.read(), undefined);
    const retry = await one.prepare('Start again');
    assert.deepEqual(saved(), { [windowKey('one')]: { text: 'Start again', attempt: retry } });
    file = JSON.stringify({ 'library:one': { text: 'Kept', attempt: { text: 'Kept' } }, 'library:two': 7 });
    assert.deepEqual(await one.read(), { text: 'Kept' });
    assert.equal(await sibling.read(), undefined);
    assert.equal(await two.read(), undefined);

    // A valid legacy attempt migrates once, even if a sibling claims it during a competing read.
    file = JSON.stringify({ 'library:one': { text: retry.text, attempt: retry } });
    between = () => sibling.read();
    assert.equal(await one.read(), undefined);
    assert.deepEqual(await sibling.read(), { text: retry.text, attempt: retry });
    assert.equal(saved()['library:one'], undefined);

    // Only a window that is no longer open gives up its question, and to one new window.
    const left = { text: retry.text, attempt: retry };
    file = JSON.stringify({ [windowKey('one', siblingId)]: left });
    const fresh = first('one', newWindowId, {});
    assert.equal(await fresh.read(), undefined);
    await fresh.edit('Typed in the new window');
    assert.deepEqual(saved()[windowKey('one', siblingId)], left);
    await fresh.edit('');
    closeSibling.forEach((close) => close());
    assert.deepEqual(await fresh.read(), left);
    assert.deepEqual(saved(), { [windowKey('one', newWindowId)]: left });
    modules[0]!.openHomeWindow(newWindowId);
    assert.equal(await first('one', unrestoredId, {}).read(), undefined);

    const [here, there] = [{}, {}];
    file = null;
    await first(undefined, windowId, here).edit('No verified library');
    assert.equal((await first(undefined, windowId, here).read())?.text, 'No verified library');
    assert.equal(await first(undefined, siblingId, here).read(), undefined);
    assert.equal(await first(undefined, windowId, there).read(), undefined);
    assert.equal(file, null);
  } finally {
    Reflect.deleteProperty(globalThis, 'learntTestLaunch');
  }
});

test('Mac Revisit opens the older source message in its lesson without creating an attempt',
  { timeout: 20_000 }, async (t) => {
    const fixture = await mkdtemp(resolve('build', 'revisit-exchange-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    t.after(async () => {
      try { await act(async () => tree?.unmount()); }
      finally {
        try { await host?.stop(); }
        finally {
          Reflect.deleteProperty(globalThis, 'learntTestLaunch');
          await rm(fixture, { recursive: true, force: true });
        }
      }
    });
    host = await startHost(resolve(fixture, 'library'));
    const { hostUrl, token } = host;
    const launch = { token, session: '', ...questionFile(resolve(fixture, 'home-questions.json')) };
    Object.assign(globalThis, { learntTestLaunch: launch });
    const { default: App } = await import(new URL('./mac-home-app.mjs?revisit-exchange', import.meta.url).href);
    const scrolls: { y: number; animated: boolean }[] = [];
    await act(async () => {
      tree = create(<App hostUrl={hostUrl} windowId={windowId} />, {
        createNodeMock: (element) => element.props.testID === 'lesson-transcript'
          ? { scrollTo: (offset: typeof scrolls[number]) => scrolls.push(offset) }
          : null,
      });
    });
    await until(() => launch.session, 'native bearer sign-in');
    const api = createHostApi({ baseUrl: hostUrl, headers: () => ({ authorization: `Bearer ${launch.session}` }) });
    const { result: { lesson } } = await api.createLesson('Adding fractions');
    const send = (text: string) => api.command(lesson.id, { kind: 'message.send', commandId: newCommandId(), text });
    await send('How do I add fractions?');
    const source = await until(async () => (await api.snapshot(lesson.id)).messages.find((message) => message.author === 'tutor'),
      'original Demo tutor reply');
    const question = (await api.questions(lesson.id)).questions.find(({ question }) => question.skill?.id === 'fractions.convert-and-add')?.question;
    assert.ok(question);
    const { result: { attempt } } = await api.command<SubmitAnswerResult>(lesson.id, {
      kind: 'question.submit', commandId: newCommandId(), questionId: question.id, questionVersion: question.version, answer: '3/7',
    });
    await api.command(lesson.id, {
      kind: 'card.save', commandId: newCommandId(), questionId: question.id,
    });
    await send('What should I remember about this?');
    const before = await until(async () => {
      const snapshot = await api.snapshot(lesson.id);
      return snapshot.messages.filter((message) => message.author === 'tutor').length === 2 ? snapshot : undefined;
    }, 'a newer Demo tutor reply');
    assert.notEqual(before.messages.at(-1)?.text, source.text);
    const card = (await api.bank()).cards.find(({ card }) => card.questionId === question.id)?.card;
    assert.ok(card);
    const saved = await api.revisitCard(lesson.id, card.id);
    assert.equal(saved.exchange.messageId, source.id);
    assert.equal(saved.firstAttempt?.id, attempt.id);
    assert.equal(saved.attempts, 1);
    assert.deepEqual(saved.practice, []);

    const node = (id: string) => until(() => tree?.root.findAllByProps({ testID: id })[0], id);
    for (const id of ['open-bank', 'revisit']) {
      const button = await node(id);
      await act(async () => button.props.onPress());
    }
    await node('frozen-diagram');
    const answer = await node('first-answer');
    assert.ok(answer.findAll((child) => child.type === 'NativeText' && child.children.includes('“3/7”')).length);
    const link = tree!.root.findAllByType('NativePressable').find((button) => button.props.accessibilityRole === 'link' &&
      button.findAll((child) => child.type === 'NativeText' && child.children.includes('Open original exchange')).length);
    assert.ok(link);
    await act(async () => link.props.onPress());

    const focused = await node('search-target-message');
    assert.equal((await node('lesson-title')).props.children, lesson.title);
    assert.equal(tree!.root.findAllByProps({ testID: 'card-detail' }).length, 0);
    assert.equal(tree!.root.findAllByProps({ testID: 'search-target-message' }).length, 1);
    assert.ok(focused.findAll((child) => child.props.testID === 'tutor-message').length);
    assert.ok(focused.findAll((child) => child.props.text === source.text).length);
    assert.ok(focused.props.style?.borderLeftWidth > 0);
    await act(async () => focused.props.onLayout({ nativeEvent: { layout: { y: 260 } } }));
    assert.deepEqual(scrolls, [{ y: 220, animated: false }]);
    assert.deepEqual(await api.revisitCard(lesson.id, card.id), saved);
    assert.equal((await api.snapshot(lesson.id)).latestSequence, before.latestSequence);
    console.log('Revisit showed the frozen diagram and first answer. Open original exchange highlighted the older tutor reply in Adding fractions and scrolled to it. The card still had one attempt, zero practice questions, and the lesson sequence was unchanged.');
  });

for (const kind of ['text', 'single'] as const) {
  test(`autosaves a Mac ${kind} draft through Back to assessments and rejects a delayed write`, { timeout: 20_000 }, async (t) => {
    const directory = await mkdtemp(resolve('build', 'mac-assessment-draft-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    t.after(async () => {
      try { await host?.stop(); }
      finally { await rm(directory, { recursive: true, force: true }); }
    });
    host = await startHost(directory);
    const { hostUrl, token } = host;
    const exchange = await fetch(`${hostUrl}${API_PREFIX}/auth/native`, {
      method: 'POST', headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(exchange.status, 200);
    const session = await exchange.json() as { token: string };
    const headers = () => ({ authorization: `Bearer ${session.token}` });
    const apiUrl = `${hostUrl}${API_PREFIX}/assessments`;
    const options = ['Reuse the original key', 'Create a fresh key'];
    const answer = kind === 'text' ? 'Reuse the original key and return the stored result.' : [0];
    const lateAnswer = kind === 'text' ? 'Create a fresh key.' : [1];
    const questionnaire: AssessmentDraft = {
      title: 'Reliable API retries', objective: 'Decide how a client should retry a request.',
      format: 'independent', goalId: null, items: [{
        prompt: 'How should a client retry after a timeout?', skill: { id: 'retries', label: 'Idempotency' },
        ...(kind === 'single' ? { kind, options, key: [0] } : { kind, rubric: 'Reuse the original key.' }),
      }],
    };
    const seed = createHostApi({ baseUrl: hostUrl, headers });
    const saved = await seed.assessmentCommand({ kind: 'save', commandId: newCommandId(), questionnaire });
    assert.equal(saved.kind, 'save');
    const run = await seed.assessmentCommand({ kind: 'start', commandId: newCommandId(), id: saved.id, version: saved.version });
    assert.equal(run.kind, 'run');
    const commands: Extract<AssessmentCommand, { kind: 'act' }>[] = [];
    const statuses: number[] = [];
    let holdDraft: Promise<void> | undefined;
    function connection(): HostConnection {
      const api = createHostApi({ baseUrl: hostUrl, headers, fetch: async (url, init) => {
        if (url !== `${apiUrl}/commands`) return fetch(url, init);
        const command = JSON.parse(String(init?.body)) as AssessmentCommand;
        assert.equal(command.kind, 'act');
        assert.equal(command.id, run.id);
        commands.push(command);
        if (command.action.kind === 'draft' && holdDraft) {
          const gate = holdDraft;
          holdDraft = undefined;
          await gate;
        }
        const result = await fetch(url, init);
        statuses.push(result.status);
        return result;
      } });
      return { api, hostUrl, imageSource() { throw new Error('Unexpected image'); }, openSocket() { throw new Error('Unexpected socket'); } };
    }
    async function client() {
      const conn = connection();
      let tree!: ReactTestRenderer;
      await act(async () => { tree = create(<AssessmentView conn={conn} target={null} onOpenLesson={() => {}} />); });
      t.after(() => act(async () => tree.unmount()));
      const text = () => tree.root.findAllByType('NativeText').map((node) => node.children.join(''));
      const press = async (label: string) => {
        const control = await until(() => tree.root.findAllByType('NativePressable').find((node) =>
          (node.props.accessibilityLabel ?? node.findAllByType('NativeText').map((text) => text.children.join('')).join('')) === label && !node.props.disabled),
        label);
        await act(async () => { void control.props.onPress(); });
      };
      const field = () => tree.root.findByProps({ accessibilityLabel: 'Your answer' });
      const edit = (value: string | number[]) => typeof value === 'string'
        ? act(async () => field().props.onChangeText(value)) : press(options[value[0]!]!);
      const read = () => kind === 'text' ? field().props.value : options.flatMap((option, i) =>
        tree.root.findByProps({ accessibilityLabel: option }).props.accessibilityState.checked ? [i] : []);
      return { conn, edit, press, read, text };
    }

    const writer = await client();
    await writer.press('Open round');
    await until(() => writer.text().includes('Question 1 · Idempotency'), 'the Mac answer control');
    if (kind === 'text') {
      const first = Promise.withResolvers<void>();
      holdDraft = first.promise;
      try {
        await writer.edit('Reuse the original key.');
        await writer.edit(answer);
        assert.equal(commands.length, 1);
        assert.ok(writer.text().includes('Saving draft…'));
      } finally {
        await act(async () => first.resolve());
      }
    } else {
      await writer.edit(answer);
    }
    await until(() => writer.text().includes('Draft saved'), 'the host draft acknowledgement');
    assert.deepEqual(commands.map(({ expectedRevision }) => expectedRevision), kind === 'text' ? [1, 2] : [1]);
    assert.deepEqual((await writer.conn.api.assessmentRun(run.id)).responses[0],
      { draft: answer, state: 'pending', attempts: [], support: [], notes: [] });
    await writer.press('Back to assessments');

    const reader = await client();
    await reader.press('Open round');
    await until(() => reader.text().includes('Draft saved'), 'the reopened draft');
    assert.deepEqual(reader.read(), answer);
    const reopened = await reader.conn.api.assessmentRun(run.id);
    assert.deepEqual(reopened.responses[0], { draft: answer, state: 'pending', attempts: [], support: [], notes: [] });

    await writer.press('Open round');
    await until(() => writer.text().includes('Question 1 · Idempotency'), 'the Mac answer control');
    const releaseLateDraft = Promise.withResolvers<void>();
    holdDraft = releaseLateDraft.promise;
    let submitted;
    try {
      await writer.edit(lateAnswer);
      const delayed = commands.at(-1);
      assert.deepEqual(delayed?.action, { kind: 'draft', answer: lateAnswer });
      assert.equal(delayed?.expectedRevision, reopened.revision);
      await reader.press('Submit answer');
      await until(() => reader.text().includes('Answer recorded. Feedback is held for the debrief.'), 'submission acknowledgement');
      submitted = await reader.conn.api.assessmentRun(run.id);
      assert.equal(submitted.responses[0]?.state, 'submitted');
      assert.equal(submitted.responses[0]?.draft, null);
      assert.deepEqual(submitted.responses[0]?.attempts.map((attempt) => attempt.answer), [answer]);
    } finally {
      await act(async () => releaseLateDraft.resolve());
    }
    await until(() => statuses.at(-1) === 409, 'the host rejected the delayed draft');
    assert.deepEqual(await reader.conn.api.assessmentRun(run.id), submitted);
    await until(() => writer.text().includes('Answer recorded. Feedback is held for the debrief.'), 'the writer shows the submission');
  });
}
