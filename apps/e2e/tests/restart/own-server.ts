import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { expect } from '../../fixtures';
import type { ChatRun } from '@dorkos/shared/run-schemas';
import type { HistoryMessage } from '@dorkos/shared/types';
import { makeThrowawayHome, serverEnvOnThrowawayHome } from '../../throwaway-home';

/**
 * A server a restart spec starts, kills and starts again on one throwaway data
 * folder (spec `turns-survive-restarts` §8, Tier B).
 */

/** The server package, whose `src/index.ts` is the entry both boots run. */
const SERVER_DIR = join(import.meta.dirname, '..', '..', '..', 'server');

/** How long one boot may take to answer `/api/health`. CI boots from source. */
export const BOOT_MS = 120_000;

/** The lease (a minute) plus the worker's look after it, plus room for a slow runner. */
export const RECOVERY_MS = 150_000;

/** How long a step that should be quick may take: a send, a queued row, a scripted turn. */
export const STEP_MS = 20_000;

/** The statuses of a run that is over. */
export const FINISHED: ReadonlySet<string> = new Set(['ended', 'settled', 'cancelled']);

/** One running server process this spec started, and where it listens. */
export interface OwnServer {
  child: ChildProcess;
  origin: string;
}

/** A free TCP port on this machine. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === 'object' && address
          ? resolve(address.port)
          : reject(new Error('no port'))
      );
    });
  });
}

/**
 * Start the server entry on `dorkHome`, as one process whose pid is the server:
 * `node --import tsx`, not the `tsx` command, which runs the server in a child
 * of its own and would leave that child alive when its parent is killed.
 *
 * @param started - Every process this spec starts goes here before anything
 *   can fail, so the cleanup stops it even when it never answered.
 */
export async function boot(
  dorkHome: string,
  port: number,
  log: string,
  started: OwnServer[]
): Promise<OwnServer> {
  const fd = openSync(log, 'a', 0o600);
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: SERVER_DIR,
    stdio: ['ignore', fd, fd],
    env: {
      // eslint-disable-next-line no-restricted-syntax -- the spawned server needs the runner's PATH and nothing else of its environment
      PATH: process.env.PATH,
      // eslint-disable-next-line no-restricted-syntax -- the same: where temporary files go on this machine
      TMPDIR: process.env.TMPDIR,
      ...serverEnvOnThrowawayHome(dorkHome),
      DORK_HOME: dorkHome,
      DORKOS_PORT: String(port),
      DORKOS_TEST_RUNTIME: 'true',
      // The same locks every API leg sets (`playwright.config.ts`).
      DORKOS_SEARCH_NO_EXTERNAL_HISTORY: 'true',
      DORKOS_NO_ROOM_INTRODUCTIONS: 'true',
    },
  });
  closeSync(fd);
  // `localhost`, as the server binds it by default (`DORKOS_HOST`).
  const origin = `http://localhost:${port}`;
  const server = { child, origin };
  started.push(server);
  await expect
    .poll(
      async () => {
        if (child.exitCode !== null) throw new Error(`The server exited early; see ${log}`);
        return fetch(`${origin}/api/health`)
          .then((res) => res.ok)
          .catch(() => false);
      },
      { timeout: BOOT_MS, intervals: [500], message: `the server never answered on ${origin}` }
    )
    .toBe(true);
  return server;
}

/** Wait for a process this spec started to be gone. */
async function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve) => child.once('exit', resolve));
}

/** Stop a server this spec started, politely first. Never another process. */
async function stop({ child }: OwnServer): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([exited(child), new Promise((resolve) => setTimeout(resolve, 10_000))]);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  await exited(child);
}

/** A chat's runs, as `GET /api/sessions/:id/runs` reads them. */
export async function runsOf(
  request: APIRequestContext,
  origin: string,
  sessionId: string
): Promise<ChatRun[]> {
  const res = await request.get(`${origin}/api/sessions/${sessionId}/runs`);
  if (!res.ok()) throw new Error(`Reading the runs answered ${res.status()}: ${await res.text()}`);
  return ((await res.json()) as { runs: ChatRun[] }).runs;
}

/** A chat's transcript, as `GET /api/sessions/:id/messages` reads it. */
export async function historyOf(
  request: APIRequestContext,
  origin: string,
  sessionId: string,
  cwd: string
): Promise<HistoryMessage[]> {
  const res = await request.get(
    `${origin}/api/sessions/${sessionId}/messages?cwd=${encodeURIComponent(cwd)}`
  );
  if (!res.ok()) throw new Error(`Reading the transcript answered ${res.status()}`);
  return ((await res.json()) as { messages: HistoryMessage[] }).messages;
}

/** A throwaway data folder, outside the checkout, with the server's own home inside it. */
export async function newRestartHome(): Promise<{ dorkHome: string; log: string; port: number }> {
  const dorkHome = mkdtempSync(join(tmpdir(), 'dorkos-restart-'));
  execFileSync('sh', ['-c', makeThrowawayHome(dorkHome)]);
  return { dorkHome, log: join(dorkHome, 'server.log'), port: await freePort() };
}

/** `SIGKILL` to the pid the spec started, so no shutdown path runs. */
export async function killForReal({ child }: OwnServer): Promise<void> {
  expect(child.pid).toBeDefined();
  process.kill(child.pid!, 'SIGKILL');
  await exited(child);
  expect(child.signalCode).toBe('SIGKILL');
}

/** Stop every server the spec started, then remove the folders it made. */
export async function removeRestartHome(
  started: OwnServer[],
  dorkHome: string,
  agentDir: string | undefined
): Promise<void> {
  for (const server of started) await stop(server);
  rmSync(dorkHome, { recursive: true, force: true });
  if (agentDir) rmSync(agentDir, { recursive: true, force: true });
}
