import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const HOST = '127.0.0.1';
const BOOT_MS = 120_000;
const SHUTDOWN_MS = 15_000;
const REQUEST_MS = 1500;

/** The disposable server process and the exact listeners assigned to it. */
export interface FixtureHost {
  child: ChildProcess;
  origin: string;
  sidecarPort: number;
  closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  spawnFailure?: Error;
}

/** Reserve separate local ports without handing out the same ephemeral number twice. */
export async function fixturePorts(): Promise<[api: number, sidecar: number]> {
  const a = createServer();
  const b = createServer();
  try {
    a.listen(0, HOST);
    b.listen(0, HOST);
    await Promise.all([once(a, 'listening'), once(b, 'listening')]);
    return [(a.address() as AddressInfo).port, (b.address() as AddressInfo).port];
  } finally {
    await Promise.all(
      [a, b].map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
    );
  }
}

/** Observe only a fixture's local listener. Return false only for an explicit refusal. */
export async function isListening(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(port, HOST);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') resolve(false);
      else reject(error);
    });
    socket.setTimeout(REQUEST_MS, () =>
      socket.destroy(new Error('Local listener observation timed out.'))
    );
  });
}

/** Poll a specific host milestone within its own bounded phase. */
export async function waitFor(
  check: () => Promise<boolean>,
  timeout: number,
  milestone: string,
  signal?: AbortSignal
) {
  const expires = Date.now() + timeout;
  do {
    signal?.throwIfAborted();
    if (await check()) return;
    await delay(200, undefined, { signal });
  } while (Date.now() < expires);
  throw new Error(`OpenCode restart witness did not reach ${milestone}.`);
}

/** Start the ordinary API entry with only the disposable profile and an exact boot stamp. */
export async function bootHost(
  ports: [number, number],
  env: NodeJS.ProcessEnv,
  logPath: string,
  owned: FixtureHost[],
  signal: AbortSignal
): Promise<FixtureHost> {
  signal.throwIfAborted();
  const [apiPort, sidecarPort] = ports;
  const version = `0.0.0-opencode-fixture-${randomUUID()}`;
  assert.equal(await isListening(apiPort), false, 'Fixture API port was already occupied.');
  assert.equal(await isListening(sidecarPort), false, 'Fixture sidecar port was already occupied.');
  const fd = openSync(logPath, 'w', 0o600);
  let child: ChildProcess;
  try {
    child = spawn(
      process.execPath,
      ['--import', 'tsx', join(import.meta.dirname, 'start-api.ts'), String(sidecarPort)],
      {
        cwd: join(dirname(import.meta.dirname), '../server'),
        stdio: ['ignore', fd, fd],
        env: {
          ...env,
          DORKOS_PORT: String(apiPort),
          DORKOS_VERSION_OVERRIDE: version,
        },
      }
    );
  } finally {
    closeSync(fd);
  }
  const host: FixtureHost = {
    child,
    origin: `http://${HOST}:${apiPort}`,
    sidecarPort,
    closed: new Promise((resolve) =>
      child.once('close', (code, signal) => resolve({ code, signal }))
    ),
  };
  child.on('error', (error) => {
    host.spawnFailure = error;
  });
  owned.push(host);
  await waitFor(
    async () => {
      if (host.spawnFailure || child.exitCode !== null || child.signalCode !== null) {
        throw new Error('The fixture API exited before readiness. See its private startup log.');
      }
      const response = await fetch(`${host.origin}/api/health`, {
        signal: AbortSignal.timeout(REQUEST_MS),
      }).catch(() => null);
      if (!response?.ok) return false;
      assert.equal(((await response.json()) as { version: string }).version, version);
      const config = await fetch(`${host.origin}/api/config`, {
        signal: AbortSignal.timeout(REQUEST_MS),
      });
      assert.equal(config.status, 200);
      assert.equal(((await config.json()) as { dorkHome: string }).dorkHome, env.DORK_HOME);
      return true;
    },
    BOOT_MS,
    'owned API readiness',
    signal
  );
  return host;
}

function exitedWithin(host: FixtureHost, signal: AbortSignal) {
  return Promise.race([host.closed, delay(SHUTDOWN_MS, undefined, { signal, ref: false })]);
}

/** Ask the exact child to finish, then require proof that it and its OpenCode listener are gone. */
export async function stopHost(host: FixtureHost, graceful: boolean): Promise<void> {
  const { child } = host;
  const live = () =>
    child.pid !== undefined && child.exitCode === null && child.signalCode === null;
  if (live()) child.kill('SIGTERM');
  const deadline = new AbortController();
  try {
    let exit = await exitedWithin(host, deadline.signal);
    if (!exit && !graceful && live()) {
      child.kill('SIGKILL');
      exit = await exitedWithin(host, deadline.signal);
    }
    assert.ok(exit, 'The exact fixture host did not exit by the shutdown deadline.');
    if (graceful) assert.deepEqual(exit, { code: 0, signal: null });
    await waitFor(
      async () => !(await isListening(host.sidecarPort)),
      SHUTDOWN_MS,
      'OpenCode listener retirement'
    );
  } finally {
    deadline.abort();
  }
}
