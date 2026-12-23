import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

await mkdir('build', { recursive: true });
const directory = await mkdtemp('build/interaction-tests-');
const home = process.argv.includes('--home');
const suites = home ? ['home'] : ['notebook', 'notebook-source', 'profile-settings', 'assessment', 'lesson-draft', 'lesson-exploration', 'appearance', 'learning-settings', 'device-settings', 'offline-lessons', 'math-copy', 'transcript-position', 'pdf-citations', 'offline-practice', 'library-question', 'catalog-prompts'];
if (!home) suites.push('study-plan-recovery', 'study-plan-timing', 'study-plan-readiness', 'study-timer-focus');
const selected = process.argv.slice(2).filter((arg) => arg !== '--home');
if (selected.length) {
  for (const suite of selected) {
    if (!suites.includes(suite)) throw new Error(`Unknown interaction suite: ${suite}`);
  }
  suites.splice(0, suites.length, ...selected);
}
try {
  if (!home) suites.push('study-goal-creation', 'study-change');
  const entryPoints = Object.fromEntries(suites.map((suite) => [`${suite}.test`, `test/${suite}.test.tsx`]));
  if (home) entryPoints['mac-home-app'] = 'src/App.tsx';
  if (home) entryPoints['home-question-storage'] = 'src/homeQuestionStorage.ts';
  await build({
    entryPoints,
    outdir: directory,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    external: ['react', 'react-test-renderer', '@playwright/test'],
    nodePaths: [resolve('node_modules')],
    alias: {
      'react-native': './test/notebook-native.ts',
      '@learnt/protocol/markdown': '../shared/src/markdown.ts',
      '@learnt/protocol': '../shared/src/index.ts',
    },
  });
  const result = spawnSync(process.execPath, ['--test', ...suites.map((suite) => join(directory, `${suite}.test.mjs`))], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(directory, { force: true, recursive: true });
}
