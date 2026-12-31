import { fork } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeOpenCodeSidecarOwnership } from '../../../../startup/runtimes/opencode-sidecar.js';
import { waitForGroupAbsence } from '../sidecar-owner/posix-sidecar.js';
import { openPositiveControl } from './custody/fixtures/runner-parent-exit-observer.js';

const fixture = fileURLToPath(new URL('./fixtures/posix-sidecar-owner.mjs', import.meta.url));
const anchor = fileURLToPath(new URL('../sidecar-owner/anchor-entry.ts', import.meta.url));
const port = fileURLToPath(new URL('../sidecar-owner/posix-sidecar.ts', import.meta.url));

type Fixture = { target: number; member: number };

function isPresent(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    return false;
  }
}

describe('process group exit confirmation', () => {
  const denied = () => {
    throw Object.assign(new Error('Denied'), { code: 'EPERM' });
  };

  it('waits for explicit absence after a temporary macOS permission error', async () => {
    const observe = vi
      .fn(() => {
        throw Object.assign(new Error('Absent'), { code: 'ESRCH' });
      })
      .mockImplementationOnce(denied);
    await expect(waitForGroupAbsence(123, Date.now() + 1000, 'darwin', observe)).resolves.toBe(
      true
    );
    expect(observe.mock.calls).toEqual([
      [-123, 0],
      [-123, 0],
    ]);
  });

  it('keeps a denied check uncertain and respects the original deadline', async () => {
    const observe = vi.fn(denied);
    await expect(waitForGroupAbsence(123, Date.now() + 1000, 'linux', observe)).resolves.toBe(
      false
    );
    expect(observe).toHaveBeenCalledTimes(1);
    await expect(waitForGroupAbsence(123, Date.now() + 50, 'darwin', observe)).resolves.toBe(false);
    const expired = vi.fn(denied);
    await expect(waitForGroupAbsence(123, Date.now(), 'darwin', expired)).resolves.toBe(false);
    expect(expired).not.toHaveBeenCalled();
  });
});

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'ordinary OpenCode POSIX sidecar ownership',
  () => {
    let directory: string;
    let readyFile: string;
    beforeEach(async () => {
      directory = await mkdtemp(path.join(os.tmpdir(), 'dork-oc-owner-'));
      readyFile = path.join(directory, 'ready.json');
    });
    afterEach(async () => {
      await rm(directory, { recursive: true, force: true });
    });

    async function fixtureReady() {
      let result: Fixture | undefined;
      await expect
        .poll(
          async () => {
            try {
              result = JSON.parse(await readFile(readyFile, 'utf8')) as Fixture;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
            return result;
          },
          { timeout: 5_000 }
        )
        .toBeDefined();
      expect(result!.member).not.toBe(result!.target);
      expect(isPresent(result!.member)).toBe(true);
      return result!;
    }

    it.each(['recycle', 'shutdown', 'immediate-recycle'])(
      'retires the member after target exit during %s',
      async (reason) => {
        const abort = new AbortController();
        const child = await composeOpenCodeSidecarOwnership(directory)!.start(
          {
            executable: process.execPath,
            argv: [fixture, 'target', readyFile],
            cwd: directory,
            env: {},
            stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
            deadline: Date.now() + 5_000,
          },
          abort.signal
        );
        const positive = openPositiveControl(directory);
        try {
          const { target, member } = await fixtureReady();
          expect(child.pid).toBe(target);
          await positive.challenge('before retirement');
          const immediate = reason === 'immediate-recycle';
          const retired = child.stopAndJoin(reason, Date.now() + (immediate ? 2_000 : 5_000));
          if (!immediate) {
            await expect(child.exit).resolves.toMatchObject({ kind: 'exited' });
            expect(isPresent(member)).toBe(true);
          }
          await expect(retired).resolves.toEqual({ kind: 'cleaned-owned' });
          expect(isPresent(member)).toBe(false);
          await positive.challenge('after retirement');
        } finally {
          abort.abort('immediate-recycle');
          await child.stopAndJoin('immediate-recycle', Date.now() + 5_000);
          await positive.close();
        }
      },
      13_000
    );

    it('retires the target and member when the exact fixture owner disappears', async () => {
      // Match the shipped CJS build shape for the disposable server owner.
      await build({
        entryPoints: { anchor, port },
        outdir: directory,
        outExtension: { '.js': '.cjs' },
        bundle: true,
        format: 'cjs',
        platform: 'node',
        target: 'node22.22',
      });
      const owner = fork(
        fixture,
        ['owner', readyFile, path.join(directory, 'port.cjs'), path.join(directory, 'anchor.cjs')],
        {
          cwd: directory,
          execArgv: [],
          env: {},
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        }
      );
      const closed = new Promise<NodeJS.Signals | null>((resolve, reject) => {
        owner.once('error', reject);
        owner.once('close', (_code, signal) => resolve(signal));
      });
      void closed.catch(() => undefined);
      let reportedPid: number | undefined;
      owner.once('message', (message) => {
        if (typeof message === 'object' && message && 'pid' in message) {
          if (typeof message.pid === 'number') reportedPid = message.pid;
        }
      });
      const positive = openPositiveControl(directory);
      let ownerStopped = false;
      try {
        const { target, member } = await fixtureReady();
        await expect.poll(() => reportedPid).toBe(target);
        await positive.challenge('before owner exit');
        ownerStopped = owner.kill('SIGKILL');
        expect(ownerStopped).toBe(true);
        await expect(closed).resolves.toBe('SIGKILL');
        await expect
          .poll(() => isPresent(target) || isPresent(member), { timeout: 5_000 })
          .toBe(false);
        await positive.challenge('after owner exit');
      } finally {
        if (!ownerStopped && owner.connected) owner.send({ kind: 'stop-fixture' });
        await closed;
        await positive.close();
      }
    }, 13_000);
  }
);
