import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

await mkdir('build', { recursive: true });
const directory = await mkdtemp('build/interaction-tests-');
const suites = ['notebook', 'profile-settings', 'assessment', 'lesson-draft', 'appearance', 'learning-settings', 'offline-lessons', 'math-copy', 'transcript-position'];
try {
  suites.push('pdf-citations');
  suites.push('offline-practice');
  await build({
    entryPoints: suites.map((suite) => `test/${suite}.test.tsx`),
    outdir: directory,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    external: ['react', 'react-test-renderer'],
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
