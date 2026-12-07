// Render the production Mac root with native controls replaced by test elements.
// All reads, commands, events and drafts use a real, isolated Demo host.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createHostApi, newCommandId, studyDate } from '@learnt/protocol';

const hostBundle = resolve('../host/dist/learnt.mjs');
const WebSocket = createRequire(hostBundle)('ws');
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, WebSocket });

async function startHost(library: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('LEARNT_')));
  const child = spawn(process.execPath, [hostBundle, '--packaged-host', '1'.repeat(64)], {
    env: { ...env, LEARNT_DATA_DIR: library, LEARNT_DEMO_DELAY_MS: '0' },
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
    return { hostUrl: String(hostUrl), token: String(token), stop };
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

test('normal Mac launch starts an empty-library question, continues its saved draft after restart, and opens due practice',
  { timeout: 45_000 }, async () => {
    const library = await mkdtemp(resolve('build', 'home-library-'));
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    let tree: ReactTestRenderer | undefined;
    const unmount = async () => {
      if (tree) await act(async () => tree?.unmount());
      tree = undefined;
    };
    const mount = async (run: number, lessonId?: string) => {
      assert.ok(host);
      const { hostUrl, token } = host;
      const launch = { token, session: '' };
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
    const draft = 'Can you explain the second step using a drawing?';

    try {
      host = await startHost(library);
      let api = await mount(1);
      await node('mac-home');
      assert.deepEqual((await api.lessons()).lessons, []);
      const field = await node('home-question');
      assert.equal(field.props.autoFocus, true);
      assert.equal(find('home-continue'), undefined);
      assert.equal((await node('home-start')).props.disabled, true);
      await input('home-question', question);
      // The lesson is created, then the question's first send is lost on the way to the host.
      const realFetch = globalThis.fetch;
      let lost = 0;
      globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
        if (!lost && String(args[1]?.body ?? '').includes('"message.send"')) {
          lost++;
          throw new TypeError('Network request failed');
        }
        return realFetch(...args);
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
      assert.deepEqual((await api.snapshot(partial[0]!.id)).messages, []);
      await press('open-search');
      await until(() => !find('mac-home'), 'Search instead of Home');
      await press('open-home');
      await until(() => value('home-question') === question, 'the unsent question after leaving Home');
      const start = await node('home-start');
      await act(async () => {
        start.props.onPress();
        start.props.onPress();
      });
      await node('tutor-message');
      const { lessons } = await api.lessons();
      assert.equal(lessons.length, 1);
      const id = lessons[0]!.id;
      const snapshot = await api.snapshot(id);
      assert.equal(snapshot.lesson.title, question);
      assert.equal(snapshot.messages.filter((message) => message.author === 'learner').length, 1);
      assert.equal(snapshot.messages[0]?.text, question);
      assert.equal(snapshot.turns[0]?.status, 'completed');
      console.log('Empty library → lost first send → leave Home → retry → one saved Demo lesson and reply');

      await input('composer', draft);
      await press('open-home');
      await node('home-continue-draft');
      assert.equal(value('home-question'), '');
      await until(async () => (await api.reading(id, 'macos')).draft === draft, 'saved Mac draft');
      await unmount();
      await host.stop();

      host = await startHost(library);
      api = await mount(2);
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
      const due = await node('home-due-retries');
      assert.equal(due.props.accessibilityLabel, 'Resume Safe retries');
      await press('home-due-retries');
      await until(() => find('lesson-title')?.props.children === 'Safe retries', 'resumed due classroom');
      assert.equal((await api.studyPlan(goalId)).items.find((item) => item.id === 'retries')?.lessonId, sessionId);
      console.log('Due item → new practice classroom → Resume returns to the same study lesson');

      await unmount();
      await host.stop();
      host = await startHost(library);
      await mount(3, id);
      await until(() => find('lesson-title')?.props.children === question, 'explicit lesson handoff');
      assert.equal(find('mac-home'), undefined);
      await until(() => value('composer') === draft, 'draft after explicit lesson handoff');
      console.log('Explicit launcher lesson handoff opens the requested classroom directly');
    } finally {
      await unmount();
      try { await host?.stop(); }
      finally {
        Reflect.deleteProperty(globalThis, 'learntTestLaunch');
        await rm(library, { recursive: true, force: true });
      }
    }
  });
