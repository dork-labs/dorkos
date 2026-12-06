/** Observe only this fixture's verified processes; never find or sweep processes by name. */
import assert from 'node:assert/strict';
import process from 'node:process';
import console from 'node:console';
import { setTimeout, clearTimeout } from 'node:timers';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { lstat, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';
import { observer } from './eval-peer.mjs';

const self = fileURLToPath(import.meta.url);
if (process.argv[2] === 'control') {
  const rescue = setTimeout(() => process.exit(1), 30_000);
  process.on('message', (message) => process.send(message));
  process.on('disconnect', () => {
    clearTimeout(rescue);
    process.exit(0);
  });
  process.send('control-ready');
} else {
  let parent, control, parentClosed, controlClosed, home, directory;
  const known = {};
  const deadline = Date.now() + 25_000;
  const bounded = async (promise, end = deadline) => {
    const timer = new globalThis.AbortController();
    try {
      return await Promise.race([
        promise,
        delay(Math.max(0, end - Date.now()), undefined, { signal: timer.signal }).then(() => {
          throw new Error('Owned parent-exit fixture deadline');
        }),
      ]);
    } finally {
      timer.abort();
    }
  };
  const keys = [
    'DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR',
    'DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256',
  ];
  const env = Object.fromEntries(
    keys.filter((key) => process.env[key]).map((key) => [key, process.env[key]])
  );
  const selection =
    process.platform === 'darwin'
      ? { directory: env[keys[0]], manifestSha256: env[keys[1]] }
      : undefined;
  const inspect = await observer(selection);
  const executable = await realpath(process.execPath);
  const observations = [];
  let confirmed = false;
  try {
    control = fork(self, ['control'], {
      execArgv: [],
      env: {},
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    controlClosed = once(control, 'exit');
    controlClosed.catch(() => {});
    assert.equal((await bounded(once(control, 'message')))[0], 'control-ready');
    const positive = await inspect(control.pid);
    assert.ok(positive?.birth && positive.executable === executable);
    parent = fork(
      fileURLToPath(new URL('./eval-server.mjs', import.meta.url)),
      ['source', 'parent-exit'],
      { execArgv: [], env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }
    );
    parentClosed = once(parent, 'exit');
    parentClosed.catch(() => {});
    const messages = [];
    let waiter;
    parent.on('message', (message) => {
      if (waiter) {
        const resolve = waiter;
        waiter = undefined;
        resolve(message);
      } else messages.push(message);
    });
    const receive = () =>
      messages.length
        ? Promise.resolve(messages.shift())
        : new Promise((resolve) => {
            waiter = resolve;
          });
    const created = await bounded(receive());
    assert.equal(created.kind, 'fixture-home');
    const temp = await realpath(tmpdir());
    home = await realpath(created.home);
    assert.equal(dirname(home), temp);
    assert.match(home.slice(temp.length + 1), /^eval-http-[A-Za-z0-9]+$/);
    directory = await lstat(home, { bigint: true });
    assert.ok(directory.isDirectory() && !directory.isSymbolicLink());
    const held = await bounded(receive());
    assert.equal(held.kind, 'held-peer');
    assert.deepEqual(Object.keys(held.ids).sort(), [
      'anchor',
      'member',
      'ordinary',
      'server',
      'sidecar',
    ]);
    assert.equal(await realpath(held.home), home);
    for (const [role, id] of Object.entries(held.ids)) {
      assert.ok(Number.isSafeInteger(id.pid) && id.pid > 1 && id.pid !== process.pid);
      const live = await inspect(id.pid);
      assert.ok(
        live && live.birth === id.birth && live.executable === executable,
        `Missing live ${role}`
      );
      known[role] = live;
    }
    const owner = await inspect(parent.pid);
    assert.ok(owner?.birth && owner.executable === executable);
    assert.notEqual(positive.group, known.server.group);
    assert.notEqual(positive.group, known.sidecar.group);
    assert.equal(known.anchor.parent, known.server.pid);
    assert.equal(known.sidecar.parent, known.anchor.pid);
    assert.equal(known.member.parent, known.sidecar.pid);
    assert.equal(parent.kill('SIGKILL'), true);
    assert.deepEqual(await bounded(parentClosed), [null, 'SIGKILL']);
    const end = Math.min(deadline, Date.now() + 5_000);
    const remaining = new Set(Object.keys(known));
    while (remaining.size && Date.now() < end) {
      for (const role of remaining) {
        const id = known[role];
        try {
          process.kill(id.pid, 0);
          const live = await inspect(id.pid);
          if (live)
            assert.ok(
              live.birth === id.birth && live.executable === id.executable,
              `Replaced ${role}`
            );
          // A transient unknown/zombie remains present until independently absent.
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
          remaining.delete(role);
        }
      }
      if (remaining.size) await delay(20);
    }
    assert.equal(remaining.size, 0, 'Abrupt eval owner exit left nested subjects present');
    const stillLive = await inspect(control.pid);
    assert.ok(stillLive?.birth === positive.birth && stillLive.executable === positive.executable);
    const response = once(control, 'message');
    control.send('positive-after-parent-exit');
    assert.equal((await bounded(response))[0], 'positive-after-parent-exit');
    confirmed = true;
    observations.push({
      parent: owner,
      subjects: known,
      positive,
      allAbsent: true,
      positiveResponsive: true,
    });
  } finally {
    const cleanupErrors = [];
    if (parent && parent.exitCode === null && parent.signalCode === null) {
      try {
        parent.kill('SIGTERM');
        try {
          await bounded(parentClosed, Date.now() + 3_000);
        } catch {
          parent.kill('SIGKILL');
          await bounded(parentClosed, Date.now() + 2_000);
        }
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    try {
      if (control?.connected) control.disconnect();
      if (controlClosed)
        assert.deepEqual(await bounded(controlClosed, Date.now() + 2_000), [0, null]);
    } catch (error) {
      cleanupErrors.push(error);
    }
    if (cleanupErrors.length) {
      confirmed = false;
      console.error('Owned fixture cleanup failed');
    }
    if (home) {
      await writeFile(
        join(home, 'parent-exit.json'),
        JSON.stringify({ confirmed, observations }) + '\n',
        { flag: 'wx' }
      );
      if (confirmed) {
        const current = await lstat(home, { bigint: true });
        assert.equal(current.dev, directory.dev);
        assert.equal(current.ino, directory.ino);
        await rm(home, { recursive: true, force: false });
      } else console.error('Retained owned failed fixture', home);
    }
  }
  assert.equal(confirmed, true, 'Owned fixture cleanup was not confirmed');
  console.log(JSON.stringify({ kind: 'eval-parent-exit', confirmed, observations }));
}
