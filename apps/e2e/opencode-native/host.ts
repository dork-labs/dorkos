import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createConnection, createServer, type AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { EVAL_SHUTDOWN_ARGUMENT } from '../../server/src/startup/shutdown/eval-contract.js';
import { startOwnedApi } from './owned-api.js';

const HOST = '127.0.0.1';
const BOOT_MS = 120_000;
const SHUTDOWN_MS = 15_000;
const REQUEST_MS = 1500;

/** The disposable server process and the exact listeners assigned to it. */
export interface FixtureHost {
  child: Awaited<ReturnType<typeof startOwnedApi>>;
  origin: string;
  sidecarPort: number;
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
  const deadline = Date.now() + BOOT_MS;
  const boot = AbortSignal.any([signal, AbortSignal.timeout(BOOT_MS)]);
  const child = await startOwnedApi(
    {
      executable: process.execPath,
      argv: [
        '--import',
        'tsx',
        join(import.meta.dirname, 'start-api.ts'),
        EVAL_SHUTDOWN_ARGUMENT,
        String(sidecarPort),
      ],
      cwd: join(dirname(import.meta.dirname), '../server'),
      deadline,
      env: {
        ...env,
        DORKOS_PORT: String(apiPort),
        DORKOS_VERSION_OVERRIDE: version,
      },
    },
    logPath,
    boot
  );
  const host: FixtureHost = {
    child,
    origin: `http://${HOST}:${apiPort}`,
    sidecarPort,
  };
  owned.push(host);
  await waitFor(
    async () => {
      if (child.exited) {
        throw new Error('The fixture API exited before readiness. See its private startup log.');
      }
      const response = await fetch(`${host.origin}/api/health`, {
        signal: AbortSignal.any([boot, AbortSignal.timeout(REQUEST_MS)]),
      }).catch(() => null);
      if (!response?.ok) return false;
      assert.equal(((await response.json()) as { version: string }).version, version);
      const config = await fetch(`${host.origin}/api/config`, {
        signal: AbortSignal.any([boot, AbortSignal.timeout(REQUEST_MS)]),
      });
      assert.equal(config.status, 200);
      assert.equal(((await config.json()) as { dorkHome: string }).dorkHome, env.DORK_HOME);
      return true;
    },
    deadline - Date.now(),
    'owned API readiness',
    boot
  );
  boot.throwIfAborted();
  return host;
}

/** Ask the exact child to finish, then require proof that it and its OpenCode listener are gone. */
export async function stopHost(host: FixtureHost, graceful: boolean): Promise<void> {
  const [retirement] = await Promise.allSettled([host.child.stop(graceful)]);
  try {
    await waitFor(
      async () => !(await isListening(host.sidecarPort)),
      SHUTDOWN_MS,
      'OpenCode listener retirement'
    );
  } catch (cause) {
    if (retirement.status === 'rejected') {
      throw new AggregateError(
        [retirement.reason, cause],
        'Both API retirement and OpenCode listener verification failed.',
        { cause }
      );
    }
    throw cause;
  }
  if (retirement.status === 'rejected') throw retirement.reason;
}
