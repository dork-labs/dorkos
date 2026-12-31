/** Exercise ordinary EOF shutdown and, separately, loss of an eval runner with a busy server. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { clearInterval, setInterval } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';
import { checkedBytes } from '../../../../../../test-utils/src/run-custody/windows/artifact-files.mjs';
import {
  readWindowsOwnerSources,
  windowsOwnerFileNames,
  windowsOwnerReceipt,
} from '../../../../../../../scripts/windows-opencode-owner.mjs';

const { arch, env } = process;
const names = windowsOwnerFileNames(arch);
const cache = (home) => join(home, 'runtime-child-bundles', 'opencode-owner-win32-' + arch);
const elapsed = (start) => Math.round(performance.now() - start);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function checkedPair(home) {
  const leaf = cache(home);
  assert.equal(await realpath(leaf), leaf);
  const [artifact, receipt, sources] = await Promise.all([
    checkedBytes(join(leaf, names.image), 8 * 1024 * 1024),
    checkedBytes(join(leaf, names.receipt), 8192),
    readWindowsOwnerSources(),
  ]);
  const { compiler } = JSON.parse(receipt);
  assert.ok(
    receipt.equals(windowsOwnerReceipt({ architecture: arch, compiler, artifact, sources }))
  );
  return { image: hash(artifact), receipt: hash(receipt) };
}

/** Build the server's sibling owner. The abrupt case also starts a pinned sidecar. */
export async function prepareWindowsChild() {
  assert.equal(process.platform, 'win32');
  const { EVAL_SHUTDOWN_ARGUMENT } = await import('@dorkos/server/eval-shutdown');
  assert.equal(process.argv[2], EVAL_SHUTDOWN_ARGUMENT);
  const { windowsHostOwnerResolver } = await import('@dorkos/server/windows-owner');
  const { registerProcessShutdown } = await import(
    new URL('startup/shutdown/process.ts', import.meta.resolve('@dorkos/server'))
  );
  const started = performance.now();
  const owner = await windowsHostOwnerResolver(env.DORK_HOME)();
  const prepareMs = elapsed(started);
  assert.equal(owner, join(cache(env.DORK_HOME), names.image));
  const peer =
    env.FIXTURE_LOSS === 'runner'
      ? await (await import('./eval-windows-peer.mjs')).startWindowsPeer()
      : undefined;
  // The busy fixture deliberately ignores stdin. Ordinary EOF shutdown could otherwise
  // mask a broken Job. Its independent rescue is well outside the observer's budget.
  if (!peer) registerProcessShutdown(async (stopped) => stopped());
  return {
    token: env.FIXTURE_TOKEN,
    pid: process.pid,
    parent: process.ppid,
    prepareMs,
    peer,
  };
}

/** Check only physical layout files. A missing emitted .js must never resolve to source via tsx. */
async function layoutFiles(layout) {
  assert.ok(layout === 'source' || layout === 'emitted');
  const base = new URL(
    layout === 'source' ? '../../../' : '../../../../../dist/src/runner/',
    import.meta.url
  );
  const ext = layout === 'source' ? '.ts' : '.js';
  const files = [
    'harness-server',
    'isolation/child-process-launcher',
    'isolation/owned-server-windows',
    'isolation/windows-eval-artifact-home',
  ];
  const urls = files.map((file) => new URL(file + ext, base));
  for (const url of urls) {
    assert.equal(await realpath(url), fileURLToPath(url));
    assert.ok((await lstat(url)).isFile());
  }
  const serverSource = new URL('../../../../../../../apps/server/src/', import.meta.url);
  for (const [entry, name] of [
    ['harness-boot', 'harness-boot.ts'],
    ['windows-owner', 'startup/runtimes/opencode-sidecar.ts'],
    ['eval-shutdown', 'startup/shutdown/eval-contract.ts'],
  ]) {
    const resolved = new URL(import.meta.resolve('@dorkos/server/' + entry));
    assert.equal(await realpath(resolved), fileURLToPath(new URL(name, serverSource)));
  }
  return urls;
}

/** Run in the stock proof driver's isolated child, never through the paid eval runner. */
export async function checkWindows(fixture, layout) {
  assert.equal(process.platform, 'win32');
  assert.ok(process.send);
  const { HOME: home, DORK_HOME: data, CLAUDE_CONFIG_DIR: claudeConfigDir } = env;
  assert.equal(data, join(home, '.dork'));
  assert.equal(env.USERPROFILE, home);
  const report = { layout, phase: 'layout' };
  const phase = (name) => {
    report.phase = name;
    process.send(report);
  };
  phase('layout');
  const [harness, launcher] = await layoutFiles(layout);
  await import('tsx');
  const { startChildProcessServer } = await import(harness);
  const { defaultChildLauncher } = await import(launcher);
  const { EVAL_SHUTDOWN_CONFIRMED } = await import('@dorkos/server/eval-shutdown');
  const owned = defaultChildLauncher(true, undefined, {
    serverEntry: fixture,
    execArgv: ['--import', 'tsx'],
    managedShutdown: true,
  });
  const abrupt = env.FIXTURE_LOSS === 'runner';
  const binary = abrupt
    ? await (await import('./eval-windows-peer.mjs')).windowsPeer()
    : join(home, 'unused');
  const token = randomUUID();
  let launched;
  let privateHome;
  let start;
  const ready = await startChildProcessServer({
    dorkHome: data,
    claudeConfigDir,
    runtime: 'opencode',
    provider: 'fixture',
    model: 'fixture/example',
    openCodeBinaryPath: binary,
    env: { FIXTURE_MODE: 'windows', FIXTURE_TOKEN: token, FIXTURE_OWNER: String(process.pid) },
    readyTimeoutMs: 10_000,
    launcher: {
      id: owned.id,
      async launch(spec) {
        phase('owner-build');
        start = performance.now();
        // First sight of the final receipt rename is an upper bound on publication time.
        // A sample never authorizes the launch. The real selector validates both files.
        const sample = () => {
          if (privateHome) return;
          const entries = readdirSync(data).filter((entry) => entry.startsWith('.eval-owner-'));
          if (entries.length !== 1) return;
          const candidate = join(data, entries[0]);
          if (!existsSync(join(cache(candidate), names.receipt))) return;
          privateHome = candidate;
          report.ownerPublishedMs = elapsed(start);
          phase('owner-published');
        };
        const timer = setInterval(sample, 25);
        try {
          launched = await owned.launch(spec);
          sample();
          report.admittedMs = elapsed(start);
          phase('child-admitted');
          return launched;
        } catch (error) {
          report.launchFailedMs = elapsed(start);
          report.timeout =
            error?.name === 'TimeoutError' || error?.errors?.[0]?.name === 'TimeoutError';
          phase('launch-failed');
          throw error;
        } finally {
          clearInterval(timer);
        }
      },
    },
  });
  const { hostname, port } = new URL(ready.baseUrl);
  try {
    report.healthyMs = elapsed(start);
    phase('health');
    assert.equal(hostname, '127.0.0.1');
    const result = await globalThis.fetch(ready.baseUrl + '/api/health', {
      redirect: 'error',
      signal: globalThis.AbortSignal.timeout(1_000),
    });
    const child = await result.json();
    assert.equal(child.token, token);
    assert.ok([child.pid, child.parent].every((pid) => Number.isSafeInteger(pid) && pid > 0));
    assert.equal(new Set([process.pid, child.pid, child.parent]).size, 3);
    assert.ok(Number.isSafeInteger(child.prepareMs) && child.prepareMs >= 0);
    report.childBuildMs = child.prepareMs;
    phase('cache-pairs');
    assert.ok(privateHome);
    assert.notEqual(cache(privateHome), cache(data));
    report.runnerOwner = await checkedPair(privateHome);
    report.serverOwner = await checkedPair(data);
    report.childPid = child.pid;
    report.parentPid = child.parent;
    if (abrupt) {
      assert.ok(Number.isSafeInteger(child.peer) && child.peer > 0);
      // The outer driver holds the original Windows handles before ending this runner.
      // No disposal happens on that path. A failed observation still gets a normal stop.
      process.send({
        layout,
        phase: 'armed',
        peer: child.peer,
        server: child.pid,
        guardian: child.parent,
        helper: join(cache(privateHome), names.image),
        binary,
      });
      await once(process, 'disconnect', { signal: globalThis.AbortSignal.timeout(18_000) });
      throw new Error('Windows observer disconnected before runner termination');
    }
    phase('disposal');
  } finally {
    const stopped = ready.dispose();
    assert.equal(ready.dispose(), stopped);
    await stopped;
  }
  phase('retired');
  const exit = await launched.exited;
  assert.equal(exit.code, EVAL_SHUTDOWN_CONFIRMED);
  assert.equal(exit.code, 72);
  assert.equal(exit.signal, null);
  await assert.rejects(lstat(privateHome), { code: 'ENOENT' });
  assert.deepEqual(await checkedPair(data), report.serverOwner);
  const socket = createConnection({ host: hostname, port: Number(port) });
  try {
    await assert.rejects(
      once(socket, 'connect', { signal: globalThis.AbortSignal.timeout(1_000) }),
      { code: 'ECONNREFUSED' }
    );
  } finally {
    socket.destroy();
  }
  report.exit = exit.code;
  phase('passed');
}
