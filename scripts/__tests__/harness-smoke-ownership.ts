/** Model-free ordinary run.sh witness. Only the spawned runner is ever signalled. */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { HARNESS_SMOKE_OPT_IN_VAR, SMOKE_HARNESSES } from '../harness-smoke/harnesses.js';
import { processStarted, turnProcessNote } from '../harness-smoke/probe-report.js';
import { ownedProbe } from '../harness-smoke/owned-probe.js';

// Both fixture processes self-expire even if the runner fails to take ownership.
// Only evidence before that deadline can pass. Wait for the leaf to be reaped
// on normal group shutdown so an unreaped orphan cannot look like a live child.
const target = `#!/usr/bin/env node
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const ready = __dirname + '/ready';
const leaf = process.argv[2] === 'leaf';
const timer = setInterval(() => {
  if (!fs.existsSync(__dirname) || fs.existsSync(__dirname + '/done')) clearInterval(timer);
}, 50);
setTimeout(() => process.exit(1), 30_000).unref();
if (leaf) {
  fs.writeFileSync(ready + '.tmp', JSON.stringify([process.ppid, process.pid]));
  fs.renameSync(ready + '.tmp', ready);
} else {
  if (process.argv[2] !== 'run' || process.argv[3] !== '--model' ||
      process.env.XDG_CONFIG_HOME !== process.env.HOME) process.exit(2);
  process.on('SIGTERM', () => clearInterval(timer));
  process.stdin.once('end', () => {
    spawn(process.execPath, [__filename, 'leaf'], { stdio: 'ignore', env: {} });
  }).resume();
}
`;

function exists(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid fixture PID');
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

async function until(test: () => boolean, ms: number) {
  const deadline = performance.now() + ms;
  while (performance.now() < deadline) {
    if (test()) return true;
    await delay(25);
  }
  return false;
}

/** The runner may read only the executable path and its prepared observer. */
export function smokeProcessEnv() {
  // eslint-disable-next-line no-restricted-syntax -- synthetic smoke runner; nothing else from the process reaches this child.
  const env = process.env;
  return {
    PATH: env.PATH ?? '',
    DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR: env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR,
    DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256:
      env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256,
  };
}

/** Run ownership tests on Linux or when Darwin has an explicit observer setting. */
export function canProbe() {
  if (process.platform !== 'darwin') return process.platform === 'linux';
  const env = smokeProcessEnv();
  return (
    env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR !== undefined ||
    env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256 !== undefined
  );
}

/** Prove the shell PID owns both fixture processes while a separate child stays alive. */
export async function proveMainLoss() {
  const dir = mkdtempSync('/tmp/smoke-');
  const binary = join(dir, 'stand-in.cjs');
  writeFileSync(binary, target, { mode: 0o700 });
  const script = fileURLToPath(new URL('../harness-smoke/run.sh', import.meta.url));
  const control = spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
    env: {},
  });
  let reply = '';
  control.stdout.setEncoding('utf8').on('data', (text) => {
    reply += text;
  });
  const controlDone = once(control, 'close');
  const began = performance.now();
  const main = spawn('bash', [script, 'opencode', '--binary', binary, '--report', dir], {
    cwd: dir,
    stdio: 'ignore',
    env: {
      ...smokeProcessEnv(),
      HOME: dir,
      TMPDIR: dir,
      [HARNESS_SMOKE_OPT_IN_VAR]: '1',
      [SMOKE_HARNESSES.opencode.keyVar]: 'fixture-only',
    },
  });
  const mainDone = once(main, 'close');
  let alive = () => false;
  try {
    const ready = join(dir, 'ready');
    expect(await until(() => existsSync(ready), 10_000), 'target and leaf ready').toBe(true);
    const [parent, child] = JSON.parse(readFileSync(ready, 'utf8')) as [number, number];
    alive = () => exists(parent) || exists(child);
    expect(exists(parent) && exists(child)).toBe(true);
    expect(main.kill('SIGKILL')).toBe(true);
    expect(await mainDone).toEqual([null, 'SIGKILL']);
    expect(await until(() => !alive(), 5_000), 'both owned fixture processes ended').toBe(true);
    expect(performance.now() - began).toBeLessThan(30_000);
    control.stdin.end('still here');
    expect(await controlDone).toEqual([0, null]);
    expect(reply).toBe('still here');
  } finally {
    if (main.exitCode === null && main.signalCode === null) main.kill('SIGKILL');
    if (!control.stdin.writableEnded) control.stdin.end();
    writeFileSync(join(dir, 'done'), '');
    await Promise.all([controlDone, mainDone]);
    if (await until(() => !alive(), 5_000)) rmSync(dir, { recursive: true, force: true });
  }
}

/** Exercise the same owned probe with inert targets and independent real pipes. */
export async function proveResults() {
  const dir = mkdtempSync('/tmp/smoke-');
  const run = (body: string, ms = 10_000, command = process.execPath) =>
    ownedProbe(
      {
        command,
        args: ['-e', `process.stdin.once('end', () => { ${body} }).resume()`],
        env: {},
      },
      dir,
      { HOME: dir },
      ms
    );
  try {
    // No time remains for ownership setup. No target may start.
    const elapsed = await run('', 0);
    expect(elapsed).toMatchObject({ pid: 0, error: { code: 'ETIMEDOUT' } });
    const started = processStarted(elapsed, true);
    expect(started).toBe(false);
    expect(turnProcessNote(elapsed, 0, started)).toContain('did not start');
    const pass = await run(
      "process.stdout.write('a'.repeat(65535) + '☃'); process.stderr.write('done')"
    );
    expect(pass).toMatchObject({
      status: 0,
      signal: null,
      stdout: 'a'.repeat(65535) + '☃',
      stderr: 'done',
    });
    expect(pass.pid).toBeGreaterThan(0);
    expect(pass.error).toBeUndefined();
    const missing = await run('', 10_000, join(dir, 'missing'));
    expect(missing).toMatchObject({ pid: 0, status: null, error: { code: 'ENOENT' } });
    const overflow = await run('process.stderr.write(Buffer.alloc(1048577))');
    expect(overflow.error?.code).toBe('ENOBUFS');
    expect(overflow.stderr.length).toBe(1_048_576);
    const timed = await run("process.stdout.write('began'); setTimeout(()=>{},10000)", 3_000);
    expect(timed).toMatchObject({ stdout: 'began', error: { code: 'ETIMEDOUT' } });
    expect(processStarted(timed, true)).toBe(true);
    expect(exists(timed.pid)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
