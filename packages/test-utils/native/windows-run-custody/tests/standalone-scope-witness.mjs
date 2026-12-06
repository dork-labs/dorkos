/** Observe smoke scope loss independently of the main owner and an unrelated child. */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { runWindowsOwnedProbe } from '../../../../../scripts/harness-smoke/windows-owned-probe.mjs';

function failureAt(stage, error) {
  const code = ['ENOENT', 'EACCES', 'EPIPE', 'ERR_ASSERTION', 'ABORT_ERR'].includes(error?.code)
    ? error.code
    : error?.name === 'TimeoutError'
      ? 'timeout'
      : 'failed';
  return `${stage} (${code})`;
}

/** Use the native runner's verified observer and fresh per-run scratch directory. */
export async function observeSmokeScopeLoss(observerPath, manifestSha256) {
  assert.ok(isAbsolute(observerPath));
  const root = dirname(observerPath);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => /^(systemroot|windir)$/i.test(name))
  );
  const signal = globalThis.AbortSignal.timeout(30_000);
  const main = new globalThis.AbortController();
  const scope = new globalThis.AbortController();
  const marker = join(root, 'scope-target.pid');
  const children = [];
  function child(command, args) {
    const process = spawn(command, args, { cwd: root, env, stdio: ['pipe', 'pipe', 'inherit'] });
    const closed = once(process, 'close');
    void closed.catch(() => undefined);
    const lines = createInterface({ input: process.stdout })[Symbol.asyncIterator]();
    const owned = { process, closed, lines };
    children.push(owned);
    return owned;
  }
  async function bounded(promise, deadline = signal) {
    deadline.throwIfAborted();
    const stop = new globalThis.AbortController();
    try {
      return await Promise.race([
        promise,
        once(deadline, 'abort', { signal: stop.signal }).then(() => {
          throw deadline.reason;
        }),
      ]);
    } finally {
      stop.abort();
    }
  }
  const control = child(process.execPath, [
    '-e',
    "process.stdin.setEncoding('utf8'); process.stdin.on('data', x => process.stdout.write(x));",
  ]);
  async function echo(value) {
    control.process.stdin.write(value + '\n');
    assert.equal((await bounded(control.lines.next())).value, value);
  }
  let pending;
  let cleanup = 'not-started';
  let phase = 'control-start';
  let receipt;
  const failures = [];
  try {
    await bounded(once(control.process, 'spawn'));
    await echo('control-before-scope-loss');
    phase = 'target-start';
    cleanup = 'uncertain';
    pending = runWindowsOwnedProbe(
      {
        command: process.execPath,
        args: [
          '-e',
          "require('node:fs').writeFileSync(process.argv[1], String(process.pid), {flag:'wx'}); setInterval(() => {}, 1000);",
          '--',
          marker,
        ],
        env: {},
      },
      root,
      env,
      25_000,
      { manifestSha256, mainSignal: main.signal, scopeSignal: scope.signal }
    );
    void pending.catch(() => undefined);
    let pid;
    while (!pid) {
      signal.throwIfAborted();
      try {
        pid = Number(await readFile(marker, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (!pid) await setTimeout(20, undefined, { signal });
    }
    assert.ok(Number.isSafeInteger(pid) && pid > 0);
    assert.notEqual(pid, control.process.pid);
    assert.notEqual(pid, process.pid);
    phase = 'observer-start';
    const observer = child(observerPath, ['--observe-subject']);
    await bounded(once(observer.process, 'spawn'));
    phase = 'observer-hold';
    const identity = Buffer.alloc(4);
    identity.writeUInt32LE(pid);
    const sent = once(observer.process.stdin, 'finish');
    observer.process.stdin.end(identity);
    await bounded(sent);
    assert.equal((await bounded(observer.lines.next())).value, `held ${pid}`);
    // The observer retains the original process HANDLE across scope shutdown.
    phase = 'control-held';
    await echo('control-while-target-held');
    assert.equal(main.signal.aborted, false);
    phase = 'target-result';
    scope.abort();
    const result = await bounded(pending);
    assert.equal(result.pid, pid);
    assert.equal(result.start, 'confirmed');
    assert.equal(result.cleanup, 'cleaned-owned');
    assert.equal(result.status, null);
    assert.equal(result.error?.code, 'EIO');
    phase = 'observer-exit';
    assert.equal((await bounded(observer.lines.next())).value, `terminal ${pid} 1223`);
    assert.deepEqual(await bounded(observer.closed), [0, null]);
    assert.equal(main.signal.aborted, false);
    phase = 'control-after';
    await echo('control-after-scope-loss');
    control.process.stdin.end();
    assert.deepEqual(await bounded(control.closed), [0, null]);
    receipt = {
      kind: 'DORKOS_WINDOWS_SMOKE_SCOPE',
      ownerPid: process.pid,
      targetPid: pid,
      controlPid: control.process.pid,
      observerPid: observer.process.pid,
      mainAlive: true,
      mainAborted: false,
      heldOriginal: true,
      targetExitCode: 1223,
      cleanup: result.cleanup,
      controlEchoAfter: true,
    };
  } catch (error) {
    failures.push(failureAt(phase, error));
  }
  scope.abort();
  const cleanupResults = await Promise.allSettled([
    ...(pending
      ? [
          bounded(pending, globalThis.AbortSignal.timeout(30_000)).then((result) => {
            if (result.cleanup === 'cleaned-owned' || result.cleanup === 'never-acquired')
              cleanup = result.cleanup;
          }),
        ]
      : []),
    ...children.map(async (owned) => {
      if (owned.process.exitCode === null && owned.process.signalCode === null)
        owned.process.kill();
      await bounded(owned.closed, globalThis.AbortSignal.timeout(5_000));
    }),
  ]);
  const stages = [...(pending ? ['target-join'] : []), 'control-close', 'observer-close'];
  for (const [index, result] of cleanupResults.entries()) {
    if (result.status === 'rejected') failures.push(failureAt(stages[index], result.reason));
  }
  if (cleanup === 'uncertain') failures.push('target cleanup unconfirmed');
  if (failures.length)
    throw new Error(
      `Smoke scope witness failed at ${failures.join(', ')}. Target cleanup ${cleanup}.`
    );
  await unlink(marker);
  return receipt;
}
