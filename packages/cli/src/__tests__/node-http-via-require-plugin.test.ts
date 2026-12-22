import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeHttpViaRequirePlugin } from '../../scripts/bundle-guards/node-http-via-require-plugin.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const TRACE_PRELOAD = path.join(ROOT, 'scripts/lib/gethashes-trace.mjs');

const temps: string[] = [];
afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/**
 * Bundle an ES module that imports `node:http` both ways the CLI does, run it
 * with crypto.getHashes() traced, and say whether it was called.
 */
async function runBundled(
  plugins: Plugin[]
): Promise<{ output: string; calledGetHashes: boolean }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'node-http-plugin-'));
  temps.push(dir);
  const entry = path.join(dir, 'entry.mjs');
  await writeFile(
    entry,
    "import http, { STATUS_CODES } from 'node:http';\n" +
      'console.log(typeof http.request, STATUS_CODES[404]);\n'
  );
  const outfile = path.join(dir, 'out.mjs');
  await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    target: 'node22.22',
    format: 'esm',
    outfile,
    plugins,
    logLevel: 'silent',
  });
  const traceFile = path.join(dir, 'trace.txt');
  const run = spawnSync(process.execPath, ['--import', TRACE_PRELOAD, outfile], {
    encoding: 'utf8',
    env: { ...process.env, GETHASHES_TRACE_FILE: traceFile },
  });
  expect(run.status, run.stderr).toBe(0);
  return { output: run.stdout.trim(), calledGetHashes: existsSync(traceFile) };
}

describe('nodeHttpViaRequirePlugin (startup freeze, item 66)', () => {
  it('keeps an ES import of node:http from calling crypto.getHashes(), which a plain bundle does', async () => {
    const plain = await runBundled([]);
    expect(plain.calledGetHashes).toBe(true);

    const patched = await runBundled([nodeHttpViaRequirePlugin()]);
    expect(patched.calledGetHashes).toBe(false);
    expect(patched.output).toBe('function Not Found');
  });
});
