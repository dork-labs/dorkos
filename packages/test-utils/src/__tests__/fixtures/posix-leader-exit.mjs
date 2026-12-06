/** Offline Linux fixture for the owned-child lifecycle integration test. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import {
  allocatePosixSocketDirectory,
  openPosixGuardian,
  connectPosixScope,
  observeLinuxIdentity,
  queryGroupPresence,
} from '../../run-custody/posix/index.mjs';

const fixture = fileURLToPath(import.meta.url);
const mode = process.argv[2];
const socket = (root) => join(root, 'descendant.sock');

async function descendant(root) {
  const server = createServer((connection) => {
    connection.once('data', (bytes) => connection.end(bytes));
    connection.on('error', () => {});
  });
  server.listen(socket(root));
  await once(server, 'listening');
  await writeFile(
    join(root, 'descendant.part'),
    JSON.stringify({ pid: process.pid, parent: process.ppid, failSafeAt: Date.now() + 30_000 }),
    { flag: 'wx', mode: 0o600 }
  );
  await rename(join(root, 'descendant.part'), join(root, 'descendant.json'));
  // Independent fixture failsafe; not evidence that custody cleaned this process.
  setTimeout(() => process.exit(90), 30_000);
}
async function leader(root) {
  const child = spawn(process.execPath, [fixture, '--descendant', root], {
    cwd: root,
    env: {},
    stdio: 'ignore',
    detached: false,
  });
  child.on('error', (error) => {
    throw error;
  });
  child.unref();
  process.stdin.resume();
  process.stdin.once('end', () => process.exit(23));
}
async function bounded(promise, deadline) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Leader-exit fixture deadline')),
          Math.max(0, deadline - Date.now())
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function poll(check, deadline) {
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < deadline);
    await delay(15);
  }
}
async function missing(pid) {
  try {
    await readFile(`/proc/${pid}/stat`);
    return false;
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}
async function challenge(root, value, deadline) {
  const connection = createConnection(socket(root));
  const closed = once(connection, 'close');
  void closed.catch(() => undefined);
  try {
    await bounded(once(connection, 'connect'), deadline);
    const reply = once(connection, 'data');
    connection.end(value);
    assert.equal((await bounded(reply, deadline))[0].toString(), value);
  } finally {
    connection.destroy();
    await bounded(closed, deadline);
  }
}

async function witness() {
  assert.equal(process.platform, 'linux', 'This explicit witness needs Linux procfs identities');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'custody-leader-')));
  const identity = await lstat(root, { bigint: true });
  const deadline = Date.now() + 20_000;
  const mainLifetime = new globalThis.AbortController();
  const scopeLifetime = new globalThis.AbortController();
  let allocation, main, scope, child, control, controlClosed;
  let passed = false;
  const errors = [];
  const facts = { version: 1, platform: process.platform, node: process.version };
  try {
    allocation = await allocatePosixSocketDirectory();
    main = await openPosixGuardian({
      directory: allocation.directory,
      signal: mainLifetime.signal,
    });
    scope = await connectPosixScope({
      directory: allocation.directory,
      connection: main.connection,
      signal: scopeLifetime.signal,
      graceMs: 0,
    });
    child = await scope.port.start(
      {
        executable: process.execPath,
        argv: [fixture, '--leader', root],
        cwd: root,
        env: {},
        stdio: { stdin: 'pipe', stdout: 'ignore', stderr: 'ignore' },
        deadline,
      },
      new globalThis.AbortController().signal
    );
    control = spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
      cwd: root,
      env: {},
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    controlClosed = once(control, 'close');
    void controlClosed.catch(() => undefined);
    const lines = createInterface({ input: control.stdout })[Symbol.asyncIterator]();
    const echo = async (value) => {
      control.stdin.write(value + '\n');
      assert.equal((await bounded(lines.next(), deadline)).value, value);
    };
    const record = await poll(async () => {
      try {
        return JSON.parse(await readFile(join(root, 'descendant.json'), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') return;
        throw error;
      }
    }, deadline);
    const [leaderIdentity, descendantIdentity, positive] = await Promise.all([
      observeLinuxIdentity(child.pid),
      observeLinuxIdentity(record.pid),
      observeLinuxIdentity(control.pid),
    ]);
    assert.ok(leaderIdentity && descendantIdentity && positive);
    assert.equal(descendantIdentity.parent, leaderIdentity.pid);
    assert.equal(descendantIdentity.group, leaderIdentity.group);
    assert.equal(descendantIdentity.executable, await realpath(process.execPath));
    assert.notEqual(positive.group, leaderIdentity.group);
    await echo('positive-before-leader-exit');
    await challenge(root, 'descendant-before-leader-exit', deadline);
    facts.before = { leader: leaderIdentity, descendant: descendantIdentity, positive };
    assert.equal(child.stdin.end(), true);
    const leaderExit = await bounded(child.exit, deadline);
    assert.deepEqual(leaderExit, {
      kind: 'exited',
      code: 23,
      signal: null,
    });
    await poll(() => missing(leaderIdentity.pid), deadline);
    const remaining = await observeLinuxIdentity(record.pid);
    assert.ok(remaining);
    for (const key of ['pid', 'birth', 'group', 'executable'])
      assert.equal(remaining[key], descendantIdentity[key]);
    await challenge(root, 'descendant-alive-after-leader-exit', deadline);
    assert.equal(mainLifetime.signal.aborted, false);
    facts.leaderExitedDescendantLive = true;
    facts.afterLeaderExit = {
      leaderExit,
      leaderMissing: true,
      descendant: remaining,
      challenge: true,
      mainAlive: !mainLifetime.signal.aborted,
    };
    const cleanupDeadline = Math.min(Date.now() + 5000, deadline);
    assert.deepEqual(await child.stopAndJoin('leader-exit-witness', cleanupDeadline), {
      kind: 'cleaned-owned',
    });
    await poll(
      async () =>
        (await missing(record.pid)) && queryGroupPresence(leaderIdentity.group) === 'absent',
      cleanupDeadline
    );
    assert.ok(Date.now() < record.failSafeAt, 'Custody proof must precede descendant failsafe');
    const afterPositive = await observeLinuxIdentity(control.pid);
    assert.deepEqual(afterPositive, positive);
    await echo('positive-after-cohort-join');
    facts.cleanedOwned = true;
    facts.unrelatedPositiveAlive = true;
    facts.afterCleanup = {
      descendantMissing: true,
      groupAbsent: true,
      positive: afterPositive,
      challenge: true,
    };
    passed = true;
  } catch (error) {
    errors.push(error);
  } finally {
    const cleanupDeadline = Date.now() + 5000;
    if (child) {
      try {
        assert.deepEqual(await child.stopAndJoin('fixture-finally', cleanupDeadline), {
          kind: 'cleaned-owned',
        });
      } catch (error) {
        errors.push(error);
      }
    }
    scope?.close();
    main?.closeMain();
    if (main) {
      try {
        assert.equal(await main.join(cleanupDeadline), 'closed');
      } catch (error) {
        errors.push(error);
      }
    }
    if (control) {
      try {
        control.stdin.end();
        assert.deepEqual(await bounded(controlClosed, cleanupDeadline), [0, null]);
      } catch (error) {
        errors.push(error);
        if (control.exitCode === null && control.signalCode === null) control.kill();
        try {
          await bounded(controlClosed, cleanupDeadline);
        } catch (closeError) {
          errors.push(closeError);
        }
      }
    }
    if (allocation) {
      try {
        assert.equal(await allocation.remove(), 'closed');
      } catch (error) {
        errors.push(error);
      }
    }
    facts.errors = errors.map(String);
    facts.passed = passed && errors.length === 0;
    await writeFile(join(root, 'receipt.json'), JSON.stringify(facts), { flag: 'wx', mode: 0o600 });
    process.stdout.write(JSON.stringify({ root, ...facts }) + '\n');
    if (facts.passed) {
      const current = await lstat(root, { bigint: true });
      for (const key of ['dev', 'ino', 'birthtimeNs']) assert.equal(current[key], identity[key]);
      await rm(root, { recursive: true });
    }
  }
  if (errors.length) throw new AggregateError(errors, 'POSIX leader-exit witness failed');
}
if (mode === '--descendant') await descendant(process.argv[3]);
else if (mode === '--leader') await leader(process.argv[3]);
else if (mode === '--witness') await witness();
else throw new Error('Expected an explicit fixture mode');
