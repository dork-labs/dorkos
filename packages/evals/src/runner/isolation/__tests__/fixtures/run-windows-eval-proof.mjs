/** Run explicitly after the stock evals build on the Windows x64 checkout host. */
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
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

async function observeLoss(runner, armed, env) {
  const ids = [runner.pid, armed.guardian, armed.server, armed.peer];
  assert.ok(ids.every((id) => Number.isSafeInteger(id) && id > 0));
  assert.equal(new Set(ids).size, ids.length);
  const observer = spawn(
    join(process.env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-File',
      join(import.meta.dirname, 'observe-eval-exit.ps1'),
      ...ids.map(String),
      process.execPath,
      armed.helper,
      armed.binary,
    ],
    { env, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true, timeout: 15_000 }
  );
  const closed = once(observer, 'close');
  let exits;
  void closed.catch(() => {});
  const lines = createInterface({ input: observer.stdout })[Symbol.asyncIterator]();
  try {
    assert.equal((await lines.next()).value, 'held');
    assert.ok(!runner.killed && runner.exitCode === null && runner.signalCode === null);
    assert.ok(runner.kill('SIGKILL'));
    // TerminateJobObject uses ERROR_CANCELLED for every live member.
    const line = (await lines.next()).value;
    assert.equal(line, 'retired 1223 1223');
    const [, server, sidecar] = line.split(' ');
    exits = { serverExit: Number(server), sidecarExit: Number(sidecar) };
    assert.deepEqual(await closed, [0, null]);
  } finally {
    if (observer.exitCode === null && observer.signalCode === null) observer.kill();
    await closed;
  }
  await import('tsx');
  const { windowsPeer } = await import('./eval-windows-peer.mjs');
  assert.equal(await windowsPeer(), armed.binary);
  return exits;
}

async function exercise(layout, abrupt) {
  const home = await mkdtemp(join(await realpath(tmpdir()), 'windows-eval-'));
  const identity = await lstat(home, { bigint: true });
  const env = {
    ...fixtureEnvironment(home),
    DO_NOT_TRACK: '1',
    LOCALAPPDATA: home,
    CODEX_HOME: join(home, '.codex'),
  };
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
  if (abrupt) env.FIXTURE_LOSS = 'runner';
  let report = { layout, phase: 'boot' };
  let observation;
  const child = fork(fixture, [layout, 'windows'], {
    env,
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    timeout: 45_000,
  });
  child.on('message', (value) => {
    if (value.phase !== 'armed') {
      report = value;
      return;
    }
    if (!abrupt || observation || value.layout !== layout) return;
    report = { layout, phase: 'observing' };
    observation = observeLoss(child, value, env);
    void observation.catch(() => {
      if (child.connected) child.disconnect();
    });
  });
  const [code, signal] = await once(child, 'close');
  if (observation) {
    const exits = await observation;
    assert.equal(report.phase, 'observing');
    // Windows can report TerminateProcess as a nonzero exit instead of a signal.
    assert.ok(signal === 'SIGKILL' || (signal === null && Number.isInteger(code) && code !== 0));
    report = {
      layout,
      phase: 'passed',
      runnerLost: true,
      code,
      signal,
      ...exits,
      sidecarExited: true,
      controlSurvived: true,
    };
  }
  if (
    (abrupt ? !observation : code !== 0 || signal !== null) ||
    report.layout !== layout ||
    report.phase !== 'passed'
  ) {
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

for (const layout of ['source', 'emitted']) {
  await exercise(layout, false);
  await exercise(layout, true);
}
