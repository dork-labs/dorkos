/** Manual Windows check after building evals and selecting a trusted local guardian. No model call. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';

assert.equal(process.platform, 'win32');
const pin = 'DORKOS_TEST_CUSTODY_WINDOWS_MANIFEST_SHA256';
assert.match(process.env[pin] ?? '', /^[a-f0-9]{64}$/);
const { fixtureEnvironment } = await import(
  new URL(
    'services/runtimes/opencode/__tests__/custody/fixtures/run-windows-vitest-proof.mjs',
    import.meta.resolve('@dorkos/server')
  )
);
for (const layout of ['source', 'emitted']) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'prepared-eval-'));
  const identity = await lstat(home, { bigint: true });
  const child = fork(new URL('./eval-server.mjs', import.meta.url), [layout, 'windows'], {
    env: {
      ...fixtureEnvironment(home),
      LOCALAPPDATA: home,
      CODEX_HOME: join(home, '.codex'),
      FIXTURE_PREPARED: 'true',
      [pin]: process.env[pin],
    },
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    timeout: 45000,
  });
  let report;
  child.on('message', (value) => {
    report = value;
  });
  const [code, signal] = await once(child, 'close');
  if (
    code !== 0 ||
    signal !== null ||
    report?.layout !== layout ||
    report?.launcher !== 'prepared' ||
    report?.phase !== 'passed'
  ) {
    throw new Error(`Unconfirmed ${layout} check at ${report?.phase ?? 'boot'}. Retained ${home}`);
  }
  assert.equal(await realpath(home), home);
  const current = await lstat(home, { bigint: true });
  assert.ok(current.isDirectory());
  for (const key of ['dev', 'ino', 'birthtimeNs', 'uid', 'mode'])
    assert.equal(current[key], identity[key]);
  await rm(home, { recursive: true });
  process.stdout.write(
    JSON.stringify({ ...report, arch: process.arch, node: process.version, removed: true }) + '\n'
  );
}
