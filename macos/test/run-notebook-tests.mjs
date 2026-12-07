import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

await mkdir('build', { recursive: true });
const directory = await mkdtemp('build/notebook-tests-');
const output = join(directory, 'notebook.test.mjs');
try {
  await build({
    entryPoints: ['test/notebook.test.tsx'],
    outfile: output,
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
  const result = spawnSync(process.execPath, ['--test', output], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  await rm(directory, { force: true, recursive: true });
}
