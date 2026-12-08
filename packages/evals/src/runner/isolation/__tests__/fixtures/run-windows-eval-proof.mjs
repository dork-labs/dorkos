/** Run explicitly after the stock evals build on the Windows x64 checkout host. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
assert.equal(process.argv.length, 2);
const fixture = fileURLToPath(new URL('./eval-server.mjs', import.meta.url));
const { fixtureEnvironment } = await import(
  new URL(
    'services/runtimes/opencode/__tests__/custody/fixtures/run-windows-vitest-proof.mjs',
    import.meta.resolve('@dorkos/server')
  )
);

for (const layout of ['source', 'emitted']) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'windows-eval-'));
  const identity = await lstat(home, { bigint: true });
  const env = { ...fixtureEnvironment(home), LOCALAPPDATA: home, CODEX_HOME: join(home, '.codex') };
  // Toolchain discovery needs the installed VS and SDK roots. The profile remains disposable.
  for (const key of [
    'PROGRAMFILES(X86)',
    'PROGRAMFILES',
    'PROGRAMW6432',
    'PROGRAMDATA',
    'PROCESSOR_ARCHITECTURE',
    'PROCESSOR_ARCHITEW6432',
    'OS',
  ]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  let report = { layout, phase: 'boot' };
  const child = fork(fixture, [layout, 'windows'], {
    env,
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    timeout: 45_000,
  });
  child.on('message', (value) => {
    report = value;
  });
  const [code, signal] = await once(child, 'close');
  if (code !== 0 || signal !== null || report.layout !== layout || report.phase !== 'passed') {
    // No cleanup claim for an interrupted compiler, unconfirmed child, or absent response.
    process.stderr.write(JSON.stringify({ ...report, code, signal, retained: true }) + '\n');
    throw new Error('Windows eval witness did not complete');
  }
  assert.equal(await realpath(home), home);
  const current = await lstat(home, { bigint: true });
  assert.ok(current.isDirectory());
  for (const key of ['dev', 'ino', 'birthtimeNs']) assert.equal(current[key], identity[key]);
  await rm(home, { recursive: true });
  process.stdout.write(
    JSON.stringify({ ...report, arch: process.arch, node: process.version, removed: true }) + '\n'
  );
}
