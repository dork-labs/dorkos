// Manual diagnostic. Append "peer" to the isolated eval-server.mjs invocation.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { URL } from 'node:url';

const binary = (home) => join(home, 'sidecar.mjs');
const script = `#!${process.execPath}\nimport { serve } from ${JSON.stringify(import.meta.url)};\nawait serve();\n`;
const rescueMs = 30_000;

/** Run the inert configured executable, or its single ordinary fork. */
export async function serve() {
  setTimeout(() => process.exit(1), rescueMs);
  if (process.argv[2] === 'member') {
    process.send(process.pid);
    return;
  }
  assert.deepEqual(process.argv.slice(2), ['serve', '--hostname=127.0.0.1', '--port=0']);
  const member = fork(process.argv[1], ['member'], {
    execArgv: [],
    env: {},
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const [pid] = await once(member, 'message');
  assert.equal(pid, member.pid);
  const server = createServer(() => assert.fail('No SDK request is expected'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const peers = { anchor: process.ppid, sidecar: process.pid, member: pid };
  await writeFile(join(dirname(process.argv[1]), 'peers.json'), JSON.stringify(peers), {
    flag: 'wx',
  });
  process.stdout.write(`opencode server listening on http://127.0.0.1:${server.address().port}\n`);
}

/** Make eval readiness depend on the actual configured manager and its stock POSIX owner. */
export async function startPeer(home, dorkHome) {
  assert.equal(dorkHome, join(home, '.dork'));
  assert.equal(await readFile(binary(home), 'utf8'), script);
  await import('tsx');
  const source = import.meta.resolve('@dorkos/server');
  const { initConfigManager } = await import(new URL('services/core/config-manager.ts', source));
  const config = initConfigManager(dorkHome).get('runtimes').opencode;
  assert.equal(config.binaryPath, binary(home));
  assert.equal(config.port, 0);
  assert.equal(config.provider, 'fixture');
  assert.equal(config.defaultModel, 'fixture/example');
  assert.equal(config.baseURL, null);
  const { composeOpenCodeSidecarOwnership } = await import(
    new URL('startup/runtimes/opencode-sidecar.ts', source)
  );
  const { OpenCodeServerManager } = await import(
    new URL('services/runtimes/opencode/server-manager.ts', source)
  );
  const custody = composeOpenCodeSidecarOwnership(dorkHome);
  assert.ok(custody && !custody.managedOnly);
  // The local own plan never requests a grant. This provider has no credential mapping.
  const manager = new OpenCodeServerManager({ custody, runsOnCredits: () => false });
  process.once('SIGTERM', async () => {
    await manager.shutdown();
    process.exit(0);
  });
  await manager.getClient(home);
  // This ordinary child inherits the eval server's group. The separate
  // OpenCode owner cannot retire it.
  const ordinary = fork(binary(home), ['member'], {
    execArgv: [],
    env: {},
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const [pid] = await once(ordinary, 'message');
  assert.equal(pid, ordinary.pid);
  await writeFile(join(home, 'ordinary.json'), JSON.stringify(pid), { flag: 'wx' });
  return () => manager.shutdown();
}

export async function observer(selection) {
  const api = await import('@dorkos/test-utils/run-custody/posix');
  if (process.platform === 'linux') return api.observeLinuxIdentity;
  const { path } = await api.validateDarwinObserver(selection);
  const base = import.meta.resolve('@dorkos/test-utils/run-custody/posix');
  const { observeDarwinIdentity } = await import(new URL('darwin-observer.mjs', base));
  return (pid) => observeDarwinIdentity(path, pid);
}

async function identify(home, baseUrl, token, inspect) {
  assert.equal(new URL(baseUrl).hostname, '127.0.0.1');
  const response = await globalThis.fetch(`${baseUrl}/api/health`, {
    redirect: 'error',
    signal: globalThis.AbortSignal.timeout(1_000),
  });
  const [echo, server] = await response.json();
  assert.equal(echo, token);
  const { anchor, sidecar, member } = JSON.parse(await readFile(join(home, 'peers.json'), 'utf8'));
  const ordinary = JSON.parse(await readFile(join(home, 'ordinary.json'), 'utf8'));
  const pids = { server, ordinary, anchor, sidecar, member };
  assert.equal(new Set(Object.values(pids)).size, Object.keys(pids).length);
  const executable = await realpath(process.execPath);
  const ids = {};
  for (const [role, pid] of Object.entries(pids)) {
    assert.ok(Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid);
    const id = await inspect(pid);
    assert.ok(id?.birth && id.pid === pid && id.executable === executable, `No live Node ${role}`);
    ids[role] = id;
  }
  assert.equal(ids.ordinary.parent, server);
  assert.equal(ids.ordinary.group, ids.server.group);
  assert.equal(ids.anchor.parent, server);
  assert.equal(ids.sidecar.parent, anchor);
  assert.equal(ids.member.parent, sidecar);
  assert.notEqual(ids.server.group, anchor);
  assert.deepEqual(
    [ids.anchor.group, ids.sidecar.group, ids.member.group],
    [anchor, anchor, anchor]
  );
  return ids;
}

function presence(id) {
  try {
    // Probe only verified positive IDs. A zombie or reused PID also prevents a clean verdict.
    process.kill(id.pid, 0);
    return 'pid-present';
  } catch (error) {
    return error.code === 'ESRCH' ? 'absent' : 'unknown';
  }
}

const absent = (sample) => Object.values(sample).every((value) => value === 'absent');
const now = () => Number(process.hrtime.bigint()) / 1e6;

// Corroborate presence where possible. An exited/reused PID or failed read cannot pass.
async function confirm(role, id, inspect) {
  const current = await inspect(id.pid);
  return [role, current?.birth === id.birth && current.executable === id.executable];
}

/** Preserve separate observations at return and within the original disposal deadline. */
export async function checkPeer(home, boot, token, selection, budget) {
  assert.equal(budget, 5_000);
  const inspect = await observer(selection);
  assert.match(process.execPath, /^\/\S+$/);
  await writeFile(binary(home), script, { mode: 0o700, flag: 'wx' });
  const began = now();
  const ready = await boot('peer', binary(home));
  let ids;
  try {
    ids = await identify(home, ready.baseUrl, token, inspect);
    assert.ok(now() + budget < began + rescueMs, 'Fixture safety timeout overlaps observation');
  } catch (error) {
    await ready.dispose();
    throw error;
  }
  const start = now();
  let joined = false;
  try {
    await ready.dispose();
    joined = true;
  } finally {
    const atReturn = Object.fromEntries(
      Object.entries(ids).map(([role, id]) => [role, presence(id)])
    );
    const returnMs = now() - start;
    const confirmations = Promise.all(
      Object.entries(ids)
        .filter(([role]) => atReturn[role] === 'pid-present')
        .map(([role, id]) => confirm(role, id, inspect))
    );
    const last = { ...atReturn };
    let lastMs = returnMs;
    while (!absent(last) && now() - start < budget) {
      await delay(20);
      if (now() - start > budget) break;
      for (const [role, id] of Object.entries(ids)) {
        if (last[role] !== 'absent') last[role] = presence(id);
      }
      lastMs = now() - start;
    }
    const withinBudget = absent(last) && lastMs <= budget;
    const sameIdentity = Object.fromEntries(await confirmations);
    const receipt = JSON.stringify({
      joined,
      atReturn,
      returnMs,
      sameIdentity,
      last,
      lastMs,
      withinBudget,
    });
    process.stdout.write(receipt + '\n');
    await writeFile(join(home, 'peer-join.json'), receipt, { flag: 'wx' });
    if (joined)
      assert.ok(absent(atReturn) && withinBudget, 'Eval disposal left cleanup unconfirmed');
  }
}

/** Keep the existing nested manager fixture live for an independently observed parent exit. */
export async function holdPeer(home, boot, token, selection) {
  const inspect = await observer(selection);
  await writeFile(binary(home), script, { mode: 0o700, flag: 'wx' });
  const began = now();
  const ready = await boot('peer', binary(home));
  const ids = await identify(home, ready.baseUrl, token, inspect);
  assert.ok(now() + 5_000 < began + rescueMs, 'Rescue timer overlaps parent-exit observation');
  return ids;
}
