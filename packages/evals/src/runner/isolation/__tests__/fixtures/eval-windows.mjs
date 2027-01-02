/** Prepared and checkout owners share the inert server and ordinary EOF shutdown. */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readdirSync } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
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
const prepared = env.FIXTURE_PREPARED === 'true';
const pin = 'DORKOS_TEST_CUSTODY_WINDOWS_MANIFEST_SHA256';
const names = prepared ? undefined : windowsOwnerFileNames(arch);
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

/** The inert child builds a sibling owner only in the checkout-builder witness. */
export async function prepareWindowsChild() {
  assert.equal(process.platform, 'win32');
  const { EVAL_SHUTDOWN_ARGUMENT } = await import('@dorkos/server/eval-shutdown');
  assert.equal(process.argv[2], EVAL_SHUTDOWN_ARGUMENT);
  for (const key of [pin, 'OPENCODE_DB', 'DORKOS_TEST_RUNTIME', 'DORKOS_TEST_RUNTIME_SECONDARY']) {
    assert.equal(env[key], undefined);
  }
  const { registerProcessShutdown } = await import(
    new URL('startup/shutdown/process.ts', import.meta.resolve('@dorkos/server'))
  );
  let prepareMs = 0;
  if (!prepared) {
    const { windowsHostOwnerResolver } = await import('@dorkos/server/windows-owner');
    const started = performance.now();
    const owner = await windowsHostOwnerResolver(env.DORK_HOME)();
    prepareMs = elapsed(started);
    assert.equal(owner, join(cache(env.DORK_HOME), names.image));
  }
  const token = env.FIXTURE_TOKEN;
  assert.ok(token && env.DORK_HOME);
  const member = fork(new URL('./eval-windows-member.mjs', import.meta.url), {
    cwd: env.DORK_HOME,
    env: { FIXTURE_TOKEN: token, SystemRoot: env.SystemRoot },
    // Node 24.19.0's libuv otherwise adds its own kill-on-parent-exit Job.
    // Detached does not request breakaway from the guardian's outer Job.
    detached: true,
    windowsHide: true,
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const [ready] = await once(member, 'message', { signal: globalThis.AbortSignal.timeout(5_000) });
  assert.deepEqual(ready, { pid: member.pid, parent: process.pid, token });
  registerProcessShutdown(async (stopped) => {
    assert.ok(member.connected);
    stopped();
  });
  return { token, pid: process.pid, parent: process.ppid, prepareMs, member: member.pid };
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
    'opencode-sandbox',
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
    ['opencode-host', 'startup/runtimes/opencode-host.ts'],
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
  const [harness, launcher, sandbox] = await layoutFiles(layout);
  await import('tsx');
  const { resolveHostOpenCodeBinary } = await import(sandbox);
  const { OPENCODE_PACKAGE_VERSION } = await import('@dorkos/server/opencode-host');
  const { managedOpenCodeFixture } =
    await import('../../../__tests__/fixtures/managed-opencode.ts');
  const host = join(home, 'host');
  assert.ok(arch === 'x64' || arch === 'arm64');
  const { exe, install } = await managedOpenCodeFixture(host, arch);
  await install(OPENCODE_PACKAGE_VERSION);
  const openCodeBinaryPath = await resolveHostOpenCodeBinary({ dorkHome: host });
  assert.equal(openCodeBinaryPath, exe);
  const { startChildProcessServer } = await import(harness);
  const { defaultChildLauncher, windowsOwnedChildLauncher } = await import(launcher);
  const { EVAL_SHUTDOWN_CONFIRMED } = await import('@dorkos/server/eval-shutdown');
  const options = {
    serverEntry: fixture,
    execArgv: ['--import', 'tsx'],
    managedShutdown: true,
  };
  const owned = prepared
    ? defaultChildLauncher(true, undefined, options)
    : windowsOwnedChildLauncher(undefined, options);
  if (prepared) report.launcher = 'prepared';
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
    openCodeBinaryPath,
    env: {
      FIXTURE_MODE: 'windows',
      FIXTURE_TOKEN: token,
      FIXTURE_OWNER: String(process.pid),
      ...(prepared
        ? {
            [pin.toLowerCase()]: 'ignored',
            OpenCode_DB: 'ignored',
            dorkos_test_runtime: 'true',
            Dorkos_Test_Runtime_Secondary: 'true',
          }
        : {}),
    },
    readyTimeoutMs: 10_000,
    launcher: {
      id: owned.id,
      async launch(spec) {
        const config = JSON.parse(await readFile(join(data, 'config.json'), 'utf8'));
        assert.equal(config.runtimes.opencode.binaryPath, exe);
        phase(prepared ? 'verify-prepared' : 'owner-build');
        start = performance.now();
        // First sight of the final receipt rename is an upper bound on publication time.
        // A sample never authorizes the launch. The real selector validates both files.
        const sample = () => {
          if (prepared || privateHome) return;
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
    const pids = [process.pid, child.pid, child.parent, child.member];
    assert.ok(pids.every((pid) => Number.isSafeInteger(pid) && pid > 1));
    assert.equal(new Set(pids).size, pids.length);
    assert.ok(Number.isSafeInteger(child.prepareMs) && child.prepareMs >= 0);
    if (prepared) {
      assert.equal(child.prepareMs, 0);
      assert.ok(!readdirSync(data).some((entry) => entry.startsWith('.eval-owner-')));
      await assert.rejects(lstat(cache(data)), { code: 'ENOENT' });
    } else {
      report.childBuildMs = child.prepareMs;
      phase('cache-pairs');
      assert.ok(privateHome);
      assert.notEqual(cache(privateHome), cache(data));
      report.runnerOwner = await checkedPair(privateHome);
      report.serverOwner = await checkedPair(data);
    }
    report.childPid = child.pid;
    report.parentPid = child.parent;
    report.memberPid = child.member;
    await assert.rejects(lstat(join(data, 'member-finished.json')), { code: 'ENOENT' });
    process.kill(child.member, 0);
    phase('disposal');
  } finally {
    const stopped = ready.dispose();
    assert.equal(ready.dispose(), stopped);
    await stopped;
  }
  // Sample at disposal, before any other waits. A late cleanup cannot pass.
  assert.throws(() => process.kill(report.memberPid, 0), { code: 'ESRCH' });
  assert.deepEqual(JSON.parse(await readFile(join(data, 'member-finished.json'), 'utf8')), {
    pid: report.memberPid,
    parent: report.childPid,
    token,
  });
  report.memberFinishedAfterServer = true;
  phase('retired');
  const exit = await launched.exited;
  assert.equal(exit.code, EVAL_SHUTDOWN_CONFIRMED);
  assert.equal(exit.code, 72);
  assert.equal(exit.signal, null);
  if (!prepared) {
    await assert.rejects(lstat(privateHome), { code: 'ENOENT' });
    assert.deepEqual(await checkedPair(data), report.serverOwner);
  }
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
