/** Observe smoke scope loss independently of the main owner and an unrelated child. */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { setTimeout } from 'node:timers/promises';
import { runWindowsOwnedProbe } from '../../../../../scripts/harness-smoke/windows-owned-probe.mjs';

export async function observeSmokeScopeLoss(root, env, manifestSha256, context) {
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
  let cleaned = false;
  const failures = [];
  try {
    await echo('control-before-scope-loss');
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
    const observer = child(resolve('owner-attempt-witness.exe'), ['--observe-subject']);
    const identity = Buffer.alloc(4);
    identity.writeUInt32LE(pid);
    observer.process.stdin.end(identity);
    assert.equal((await bounded(observer.lines.next())).value, `held ${pid}`);
    // The observer retains the original process HANDLE across scope shutdown.
    await echo('control-while-target-held');
    assert.equal(main.signal.aborted, false);
    scope.abort();
    const result = await bounded(pending);
    cleaned = result.cleanup === 'cleaned-owned';
    assert.equal(result.pid, pid);
    assert.equal(result.start, 'confirmed');
    assert.equal(result.cleanup, 'cleaned-owned');
    assert.equal(result.status, null);
    assert.equal(result.error?.code, 'EIO');
    assert.equal((await bounded(observer.lines.next())).value, `terminal ${pid} 1223`);
    assert.deepEqual(await bounded(observer.closed), [0, null]);
    assert.equal(main.signal.aborted, false);
    await echo('control-after-scope-loss');
    control.process.stdin.end();
    assert.deepEqual(await bounded(control.closed), [0, null]);
    context.diagnostic(
      'DORKOS_WINDOWS_SMOKE_SCOPE ' +
        JSON.stringify({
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
        })
    );
  } catch (error) {
    failures.push(error);
  }
  scope.abort();
  const cleanupResults = await Promise.allSettled([
    ...(pending
      ? [
          bounded(pending, globalThis.AbortSignal.timeout(30_000)).then((result) => {
            cleaned = result.cleanup === 'cleaned-owned' || result.cleanup === 'never-acquired';
          }),
        ]
      : []),
    ...children.map(async (owned) => {
      if (owned.process.exitCode === null && owned.process.signalCode === null)
        owned.process.kill();
      await bounded(owned.closed, globalThis.AbortSignal.timeout(5_000));
    }),
  ]);
  for (const result of cleanupResults) {
    if (result.status === 'rejected') failures.push(result.reason);
  }
  if (pending && !cleaned) {
    failures.push(new Error('Retain the fixture root if smoke ownership cleanup is uncertain'));
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, 'Smoke scope witness or cleanup failed');
}
