// Run from packages/evals after a normal build to verify the emitted layout:
// env -i "$(command -v node)" src/runner/isolation/__tests__/fixtures/eval-server.mjs emitted
// On Darwin also pass both approved DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_* inputs to env -i.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';

const fixture = fileURLToPath(import.meta.url);
const env = process.env;
const observerKeys = [
  'DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR',
  'DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256',
];

async function listen() {
  const { DORKOS_HOST, DORKOS_PORT, FIXTURE_OWNER, FIXTURE_TOKEN, FIXTURE_MODE } = env;
  assert.equal(DORKOS_HOST, '127.0.0.1');
  assert.ok(FIXTURE_TOKEN && FIXTURE_OWNER);
  assert.ok(
    observerKeys.every((key) => !(key in env)),
    'Runner observer inputs reached the target'
  );
  // Direct fallback would make the runner this process's parent.
  assert.notEqual(process.ppid, Number(FIXTURE_OWNER));
  if (FIXTURE_MODE === 'peer') {
    const { startPeer } = await import('./eval-peer.mjs');
    const stop = await startPeer(env.HOME, env.DORK_HOME);
    const source = import.meta.resolve('@dorkos/server');
    const { registerProcessShutdown } = await import(
      new URL('startup/shutdown/process.ts', source)
    );
    registerProcessShutdown(async (onOpenCodeStopped) => {
      // Model the time a real server takes to drain other services first.
      await delay(400);
      await stop();
      if (env.FIXTURE_OMIT_RECEIPT !== 'true') onOpenCodeStopped();
    });
  }
  const windowsHealth =
    FIXTURE_MODE === 'windows'
      ? await (await import('./eval-windows.mjs')).prepareWindowsChild()
      : undefined;
  const server = createServer((req, res) => {
    assert.equal(req.url, '/api/health');
    if (FIXTURE_MODE === 'crash') {
      // Reaching the health poll means acquisition observed the live target.
      res.writeHead(503, { connection: 'close' }).end();
      server.close();
      process.stderr.write(`final line ${FIXTURE_TOKEN}\n`);
      process.exitCode = 17;
    } else if (FIXTURE_MODE === 'peer') res.end(JSON.stringify([FIXTURE_TOKEN, process.pid]));
    else if (windowsHealth) res.end(JSON.stringify(windowsHealth));
    else res.end(FIXTURE_TOKEN);
  });
  server.listen(Number(DORKOS_PORT), DORKOS_HOST);
  setTimeout(() => server.close(), 15_000).unref();
}

async function check(layout) {
  assert.ok(process.platform === 'linux' || process.platform === 'darwin');
  assert.ok(layout === 'source' || layout === 'emitted');
  if (process.platform === 'darwin') {
    assert.ok(
      observerKeys.every((key) => env[key]),
      'A Darwin observer is required'
    );
    // macOS may insert this entry even in a process started with an empty environment.
    delete env.__CF_USER_TEXT_ENCODING;
    assert.equal(Object.keys(env).length, observerKeys.length, 'Supply only the Darwin observer');
  } else {
    assert.equal(Object.keys(env).length, 0, 'Run this fixture in an empty environment');
  }
  const home = await mkdtemp(join(tmpdir(), 'eval-http-'));
  if (process.argv[3] === 'parent-exit') {
    assert.ok(process.send);
    process.send({ kind: 'fixture-home', home });
  }
  Object.assign(env, {
    HOME: home,
    DORK_HOME: join(home, '.dork'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CODEX_HOME: join(home, '.codex'),
    DORKOS_TEST_RUNTIME: 'true',
  });
  // The workspace server's harness-boot export is TypeScript in both layouts.
  await import('tsx');
  const base = new URL(
    layout === 'source' ? '../../../' : '../../../../../dist/src/runner/',
    import.meta.url
  );
  const ext = layout === 'source' ? 'ts' : 'js';
  const { startChildProcessServer } = await import(new URL(`harness-server.${ext}`, base));
  const { defaultChildLauncher, darwinObserverSelection } = await import(
    new URL(`isolation/child-process-launcher.${ext}`, base)
  );
  const { KILL_GRACE_MS } = await import(new URL(`isolation/owned-server.${ext}`, base));
  const token = randomUUID();
  const boot = (mode, binary = join(home, 'unused'), omitReceipt = false) =>
    startChildProcessServer({
      dorkHome: env.DORK_HOME,
      claudeConfigDir: env.CLAUDE_CONFIG_DIR,
      runtime: 'opencode',
      provider: 'fixture',
      model: 'fixture/example',
      openCodeBinaryPath: binary,
      launcher: defaultChildLauncher(true, undefined, {
        serverEntry: fixture,
        execArgv: [],
        managedShutdown: mode === 'peer',
      }),
      env: {
        FIXTURE_TOKEN: token,
        FIXTURE_OWNER: String(process.pid),
        FIXTURE_MODE: mode,
        FIXTURE_OMIT_RECEIPT: String(omitReceipt),
      },
      readyTimeoutMs: 10_000,
    });
  if (process.argv[3] !== undefined) {
    const mode = process.argv[3];
    if (mode === 'parent-exit') {
      assert.ok(process.send, 'Parent-exit fixture requires its owned IPC parent');
      const { holdPeer } = await import('./eval-peer.mjs');
      const ids = await holdPeer(home, boot, token, darwinObserverSelection());
      process.send({ kind: 'held-peer', home, ids });
      // The observer must kill this exact owner while its nested work stays live.
      await new Promise(() => {});
      return;
    }

    assert.ok(mode === 'peer' || mode === 'unconfirmed-peer');
    assert.equal(process.argv.length, 4);
    process.stdout.write(`Peer fixture home ${home}\n`);
    const { checkPeer } = await import('./eval-peer.mjs');
    const proof = checkPeer(
      home,
      (kind, binary) => boot(kind, binary, mode === 'unconfirmed-peer'),
      token,
      darwinObserverSelection(),
      KILL_GRACE_MS
    );
    if (mode === 'unconfirmed-peer') {
      await assert.rejects(proof, { message: 'Eval server cleanup could not be confirmed.' });
    } else {
      await proof;
    }
    await rm(home, { recursive: true });
    return;
  }
  const ready = await boot('ready');
  const { hostname, port } = new URL(ready.baseUrl);
  try {
    assert.equal(hostname, '127.0.0.1');
    const response = await globalThis.fetch(`${ready.baseUrl}/api/health`);
    assert.equal(await response.text(), token);
  } finally {
    const stopping = ready.dispose();
    assert.equal(ready.dispose(), stopping);
    await stopping;
  }
  const socket = createConnection({ host: hostname, port: Number(port) });
  try {
    await assert.rejects(
      once(socket, 'connect', { signal: globalThis.AbortSignal.timeout(1_000) }),
      { code: 'ECONNREFUSED' },
      'The disposed eval listener must refuse a fresh connection'
    );
  } finally {
    socket.destroy();
  }
  await assert.rejects(boot('crash'), {
    message: `Harness server exited before becoming healthy (code=17, signal=null).\nfinal line ${token}\n`,
  });
  await rm(home, { recursive: true });
  process.stdout.write(`${layout}: ready, disposed, early exit with stderr\n`);
}

if (env.FIXTURE_MODE || process.argv[2] === undefined) await listen();
else if (process.argv[3] === 'windows') {
  const { checkWindows } = await import('./eval-windows.mjs');
  await checkWindows(fixture, process.argv[2]);
} else await check(process.argv[2]);
