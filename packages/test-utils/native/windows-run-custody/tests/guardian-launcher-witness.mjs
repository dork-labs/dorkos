/** Exercise the real private guardian with local Node subjects and independent owner peers. */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { fork, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { witnessObservation } from './witness-reporter.mjs';
import { fileURLToPath, URL } from 'node:url';
import { launchWindowsGuardianFromPort } from '../../../src/run-custody/windows/guardian.mjs';
import { stopWindowsGuardianFromPort } from '../../../src/run-custody/windows/guardian-timing.mjs';
import { openWindowsOwnerChannel } from '../../../src/run-custody/windows/owner-channel.mjs';

const ownerFixture = fileURLToPath(new URL('./owner-attempt-witness.mjs', import.meta.url));

function environment() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => /^(systemroot|windir|temp|tmp)$/i.test(name))
  );
}

function owner(binding, role, capability) {
  const child = fork(ownerFixture, ['--owner-peer'], {
    env: environment(),
    execArgv: [],
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const closed = once(child, 'close');
  void closed.catch(() => undefined);
  const copy = Buffer.from(capability);
  child.send({ ...binding, role, capability: copy }, (error) => {
    copy.fill(0);
    if (error) child.emit('error', error);
  });
  return { child, closed };
}

async function within(promise, signal) {
  signal.throwIfAborted();
  const stop = new globalThis.AbortController();
  try {
    return await Promise.race([
      promise,
      once(signal, 'abort', { signal: stop.signal }).then(() => {
        throw signal.reason;
      }),
    ]);
  } finally {
    stop.abort();
  }
}

const subject = [
  "console.log('fixture ready', process.argv[1]);",
  "console.error('fixture diagnostic');",
  "process.stdin.setEncoding('utf8');",
  "process.stdin.on('data', chunk => process.stdout.write(chunk));",
  "process.stdin.on('end', () => { process.exitCode = 37; });",
].join('\n');

async function observeExit(observed, signal, expectedCode, afterHold) {
  const pid = observed.target.pid;
  const child = spawn(resolve('owner-attempt-witness.exe'), ['--observe-subject'], {
    env: environment(),
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const observer = (observed.observer = { pid: child.pid });
  const closed = once(child, 'close');
  void closed.catch(() => undefined);
  const events = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const id = Buffer.alloc(4);
  id.writeUInt32LE(pid);
  try {
    const sent = once(child.stdin, 'finish');
    child.stdin.end(id);
    await within(sent, signal);
    assert.equal((await within(events.next(), signal)).value, `held ${pid}`);
    observer.heldPid = pid;
    await afterHold(observer);
    assert.equal((await within(events.next(), signal)).value, `terminal ${pid} ${expectedCode}`);
    observer.code = expectedCode;
    observer.exit = await within(closed, signal);
    assert.deepEqual(observer.exit, [0, null]);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await within(closed, globalThis.AbortSignal.timeout(5_000));
  }
}

async function observeGracefulExit(native, lines, signal, observed) {
  await observeExit(observed, signal, 37, async (observer) => {
    const stopped = await within(
      stopWindowsGuardianFromPort({
        deadline: Date.now() + 5000,
        async waitForOrdinaryStop() {
          // The echo after the hold proves the originally launched subject was still live.
          native.stdin.end('fixture ordinary exit\n');
          assert.equal((await within(lines.next(), signal)).value, 'fixture ordinary exit');
          observer.echoAfterHold = true;
          await within(native.terminal, signal);
        },
        requestNativeStop: (waitMs) => native.stop(waitMs),
      }),
      signal
    );
    observed.ordinary = stopped.ordinary.kind;
    if (stopped.native.kind === 'reported') observed.terminal = stopped.native.result;
    assert.equal(observed.ordinary, 'finished');
    assert.equal(stopped.native.kind, 'reported');
  });
}

async function observeForcedExit(control, signal) {
  const child = fork(fileURLToPath(import.meta.url), ['--fixture-parent'], {
    env: environment(),
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const closed = once(child, 'close');
  try {
    const [row] = await within(Promise.race([once(child, 'message'), closed]), signal);
    assert.equal(row?.ownerPid, child.pid);
    assert.notEqual(row.target.pid, control.target.pid);
    control.forcedParent = row;
    await observeExit(row, signal, 1223, async (observer) => {
      child.send('held');
      row.ownerExit = await within(closed, signal);
      // Only the successful echo branch exits abruptly with this code.
      assert.deepEqual(row.ownerExit, [42, null]);
      observer.echoAfterHold = true;
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await within(closed, globalThis.AbortSignal.timeout(5_000));
  }
}

async function verify(scenario, context, observed) {
  const { signal } = context;
  assert.equal(process.platform, 'win32');
  const binding = {
    scopeId: randomBytes(16).toString('hex'),
    attemptId: randomBytes(16).toString('hex'),
    mainCapability: randomBytes(32),
    scopeCapability: randomBytes(32),
  };
  const request = {
    executable: process.execPath,
    cwd: process.cwd(),
    deadline: Date.now() + 10_000,
    // Keep the forced-exit target alive even if its stdin closes. Its watchdog
    // has a different exit code from the native Job termination.
    argv: [
      '-e',
      scenario === 'forced-parent'
        ? subject + '\nsetTimeout(() => process.exit(38), 15000);'
        : subject,
      '--',
      'one "quoted" argument',
    ],
    env: environment(),
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
  };
  if (scenario === 'spawn-failed') {
    request.executable = resolve('windows-guardian-absent-target.exe');
    await assert.rejects(stat(request.executable), { code: 'ENOENT' });
  }
  const native = launchWindowsGuardianFromPort({
    helper: resolve('windows-guardian-witness.exe'),
    request,
    binding,
  });
  const peers = [];
  const channels = new Map();
  const stdout = createInterface({ input: native.stdout });
  const lines = stdout[Symbol.asyncIterator]();
  let stderr = '';
  let sawDiagnostic;
  const diagnostic = new Promise((resolve) => {
    sawDiagnostic = resolve;
  });
  native.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk;
    if (stderr.includes('fixture diagnostic')) sawDiagnostic();
  });
  const outputClosed = once(native.stdout, 'end');
  const errorClosed = once(native.stderr, 'end');

  try {
    observed.ready = await within(native.ready, signal);
    assert.equal(observed.ready, true);
    if (scenario === 'stop-before-admission') {
      const terminal = await within(native.stop(), signal);
      observed.terminal = terminal;
      assert.deepEqual(
        { outcome: terminal.outcome, acquired: terminal.acquired, joined: terminal.joined },
        { outcome: 'stopped', acquired: false, joined: false }
      );
      const identity = await within(native.spawned, signal);
      assert.equal(identity, undefined);
      observed.target = null;
      assert.deepEqual(await within(lines.next(), signal), { value: undefined, done: true });
    } else {
      const { scopeId, attemptId } = binding;
      if (scenario === 'single-process' || scenario === 'forced-parent') {
        observed.ownerPid = process.pid;
        observed.confirmed = [];
        for (const role of ['main', 'scope']) {
          const capability = binding[`${role}Capability`];
          channels.set(
            role,
            openWindowsOwnerChannel({ scopeId, attemptId, role, capability, signal })
          );
        }
        for (const [role, channel] of channels) {
          assert.equal(await within(channel.admitted, signal), true);
          assert.equal(await within(channel.confirmed, signal), true);
          observed.confirmed.push(role);
        }
      } else {
        peers.push(owner({ scopeId, attemptId }, 'main', binding.mainCapability));
        peers.push(owner({ scopeId, attemptId }, 'scope', binding.scopeCapability));
      }
      const identity = await within(native.spawned, signal);
      observed.target = identity ?? null;
      if (scenario === 'spawn-failed') {
        assert.equal(identity, undefined);
        const terminal = await within(native.terminal, signal);
        observed.terminal = terminal;
        assert.equal(terminal.outcome, 'spawn-failed');
        assert.equal(terminal.acquired, false);
        assert.equal(terminal.cleanupError, 0);
        assert.equal(terminal.code, null);
        assert.equal(terminal.error, 2);
      } else {
        assert.ok(
          Number.isSafeInteger(identity?.pid) && identity.pid > 0 && identity.pid !== process.pid
        );
        assert.equal(identity.executable, request.executable);
        assert.deepEqual(await within(lines.next(), signal), {
          value: 'fixture ready one "quoted" argument',
          done: false,
        });
        if (scenario === 'forced-parent') {
          let ownerLost = false;
          const markLost = () => {
            ownerLost = true;
          };
          for (const channel of channels.values()) void channel.closed.then(markLost, markLost);
          const held = once(process, 'message');
          process.send(observed);
          assert.equal((await within(held, signal))[0], 'held');
          native.stdin.write('fixture parent exit\n');
          assert.equal((await within(lines.next(), signal)).value, 'fixture parent exit');
          signal.throwIfAborted();
          assert.equal(ownerLost, false);
          // No stop, channel closure or finally block may precede process loss.
          process.exit(42);
        }
        if (scenario === 'stop-after-resume') {
          await within(diagnostic, signal);
          assert.ok(
            peers.every(({ child }) => child.exitCode === null && child.signalCode === null)
          );
          const stopped = await within(
            stopWindowsGuardianFromPort({
              deadline: Date.now() + 5000,
              async waitForOrdinaryStop() {
                native.stdin.write('fixture ordinary stop\n');
                assert.deepEqual(await within(lines.next(), signal), {
                  value: 'fixture ordinary stop',
                  done: false,
                });
              },
              requestNativeStop(waitMs) {
                const pending = native.stop(waitMs);
                assert.equal(native.stop(waitMs), pending);
                return pending;
              },
            }),
            signal
          );
          assert.equal(stopped.ordinary.kind, 'finished');
          assert.equal(stopped.native.kind, 'reported');
          const terminal = stopped.native.result;
          observed.ordinary = stopped.ordinary.kind;
          observed.terminal = terminal;
          assert.deepEqual(terminal, {
            kind: 'terminal',
            outcome: 'stopped',
            acquired: true,
            resumed: true,
            joined: true,
            error: 0,
            cleanupError: 0,
            code: 1223,
          });
        } else {
          if (scenario === 'single-process') {
            // This original target must still echo and finish after its peer's loss.
            await observeForcedExit(observed, signal);
            await observeGracefulExit(native, lines, signal, observed);
            for (const channel of channels.values()) await within(channel.closed, signal);
            observed.channelsClosed = true;
          } else {
            native.stdin.end('fixture input\n');
            assert.deepEqual(await within(lines.next(), signal), {
              value: 'fixture input',
              done: false,
            });
          }
          const terminal = await within(native.terminal, signal);
          observed.terminal = terminal;
          assert.deepEqual(terminal, {
            kind: 'terminal',
            outcome: 'completed',
            acquired: true,
            resumed: true,
            joined: true,
            error: 0,
            cleanupError: 0,
            code: 37,
          });
        }
        await within(errorClosed, signal);
        assert.equal(stderr.trim(), 'fixture diagnostic');
      }
      for (const { closed } of peers) {
        const actual = await within(closed, signal);
        observed.ownerExits.push(actual);
        assert.deepEqual(actual, [0, null]);
      }
    }
    await within(outputClosed, signal);
    observed.stdoutClosed = true;
  } finally {
    binding.mainCapability.fill(0);
    binding.scopeCapability.fill(0);
    stdout.close();
    native.stdin.destroy();
    await within(native.stop(), globalThis.AbortSignal.timeout(6_000)).catch(() => undefined);
    for (const channel of channels.values())
      await within(channel.close(), globalThis.AbortSignal.timeout(5_000));
    for (const { child, closed } of peers) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await within(closed, globalThis.AbortSignal.timeout(5_000));
    }
  }
}

if (process.argv[2] === '--fixture-parent') {
  assert.ok(process.connected);
  await verify('forced-parent', { signal: globalThis.AbortSignal.timeout(20_000) }, {});
  assert.fail('Fixture parent returned instead of exiting');
}

for (const scenario of [
  'normal-stdio-exit',
  'spawn-failed',
  'stop-before-admission',
  'stop-after-resume',
]) {
  test(`Windows private guardian launcher: ${scenario}`, { timeout: 30_000 }, async (context) => {
    const observed = { ownerExits: [] };
    try {
      await verify(scenario, context, observed);
      if (scenario === 'normal-stdio-exit') {
        observed.singleProcess = {};
        await verify('single-process', context, observed.singleProcess);
      }
    } finally {
      witnessObservation(context, observed);
    }
  });
}
