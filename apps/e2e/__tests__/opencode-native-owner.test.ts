import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { EVAL_SHUTDOWN_CONFIRMED } from '../../server/src/startup/shutdown/eval-contract.js';
import { startOwnedApi } from '../opencode-native/owned-api.js';

const {
  DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR,
  DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256,
} = process.env;
const supported =
  process.platform === 'linux' ||
  (process.platform === 'darwin' &&
    !!DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR &&
    !!DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256);

function gone(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
    throw error;
  }
}

it.runIf(supported).each([EVAL_SHUTDOWN_CONFIRMED, 0])(
  'requires the OpenCode shutdown receipt and both log streams on exit %i',
  async (code) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'oc-owner-')));
    const log = join(root, 'api.log');
    const boot = new AbortController();
    const host = await startOwnedApi(
      {
        executable: process.execPath,
        cwd: root,
        env: {},
        argv: [
          '-e',
          `process.stdin.resume().once('end', () => {
        console.log('server stopped');
        console.error('last diagnostic');
        process.exitCode = ${code};
      })`,
        ],
      },
      log,
      boot.signal
    );
    boot.abort();
    const stop = host.stop(true);
    expect(host.stop(false)).toBe(stop);
    if (code === EVAL_SHUTDOWN_CONFIRMED) await stop;
    else await expect(stop).rejects.toThrow('fixture retirement failed');
    expect(gone(host.pid)).toBe(true);
    expect((await stat(log)).mode & 0o777).toBe(0o600);
    expect((await readFile(log, 'utf8')).trim().split('\n').sort()).toEqual([
      'last diagnostic',
      'server stopped',
    ]);
    await rm(root, { recursive: true });
  },
  30_000
);

it.runIf(supported)(
  'retires a blocked API and its child after the real driver dies',
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'oc-driver-')));
    const owner = fork(join(import.meta.dirname, 'fixtures/opencode-owner-driver.ts'), [root], {
      cwd: join(import.meta.dirname, '..'),
      execArgv: ['--import', 'tsx'],
      env: {
        DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR,
        DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256,
      },
    });
    const closed = once(owner, 'close');
    try {
      const [message] = await once(owner, 'message', { signal: AbortSignal.timeout(12_000) });
      const log = join(root, 'api.log');
      await expect
        .poll(async () => (await readFile(log, 'utf8')).endsWith('\n'), { timeout: 5_000 })
        .toBe(true);
      const processes: number[] = JSON.parse(await readFile(log, 'utf8'));
      expect(processes).toHaveLength(2);
      expect(processes[0]).toBe(message.api);
      expect(new Set(processes).size).toBe(2);
      for (const pid of processes) {
        expect(Number.isSafeInteger(pid) && pid > 1).toBe(true);
        expect(gone(pid)).toBe(false);
      }
      expect(owner.kill('SIGKILL')).toBe(true);
      expect(await closed).toEqual([null, 'SIGKILL']);
      await expect.poll(() => processes.every(gone), { timeout: 7_000 }).toBe(true);
      await rm(root, { recursive: true });
    } finally {
      if (owner.connected) owner.disconnect();
      await closed;
    }
  },
  30_000
);
