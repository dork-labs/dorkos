import { inject, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { renameSync, writeFileSync } from 'node:fs';
import { lstat, mkdtemp, readFile, realpath, rm, rmdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import {
  confirmWindowsVitestWorkerObserver,
  connectWindowsVitestProofWorker,
  loadWindowsVitestProofInboxes,
  windowsVitestProofSelection,
} from './fixtures/windows-vitest-proof.js';
import { validRunDescriptor } from './metadata.js';
import { connectPosixWorker } from './posix-endpoint.js';
import { acquireWorkerCustody } from './worker.js';
import type {} from './global-setup.js';

const windowsProofEnv = process.env.DORKOS_TEST_WINDOWS_VITEST_CUSTODY_PROOF;
const windowsProof =
  process.platform === 'win32' && windowsProofEnv !== undefined
    ? windowsVitestProofSelection(windowsProofEnv)
    : undefined;

it('provides only cloneable custody metadata to the actual server project worker', async () => {
  const provided = inject('openCodeCustody');
  expect(provided).toEqual(structuredClone(provided));
  if (
    process.platform === 'win32' &&
    windowsProof === undefined &&
    process.env.DORKOS_TEST_WINDOWS_GUARDIAN_PROOF === undefined
  ) {
    expect(provided).toEqual({ kind: 'unavailable', reason: 'windows-acl-unverified' });
  } else {
    expect(provided.kind).toBe('available');
    if (provided.kind !== 'available') throw new Error('Expected server-project custody metadata');
    expect(Object.keys(provided).sort()).toEqual(['inbox', 'kind', 'run']);
    expect(Object.keys(provided.run).sort()).toEqual([
      'capability',
      'generation',
      'runId',
      'version',
    ]);
    expect(validRunDescriptor(provided.run)).toBe(true);
    expect(isAbsolute(provided.inbox)).toBe(true);
    if (process.platform !== 'win32') expect((await stat(provided.inbox)).mode & 0o077).toBe(0);
  }
  const connect = vi.fn();
  const loadInboxes = vi.fn();
  await expect(
    acquireWorkerCustody({
      admitted: false,
      provided,
      connect,
      loadInboxes,
      deadline: null,
      signal: new AbortController().signal,
    })
  ).rejects.toThrow(/gate/);
  expect(connect).not.toHaveBeenCalled();
  expect(loadInboxes).not.toHaveBeenCalled();
});

function writeWorkerProof(name: string, data: Record<string, number | string>) {
  const path = join(tmpdir(), name);
  writeFileSync(path + '.part', JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  renameSync(path + '.part', path + '.json');
}

async function reacquire<T>(acquire: () => Promise<T>, deadline: number) {
  for (;;) {
    try {
      return await acquire();
    } catch (error) {
      // The main keeps the name busy until it has joined the disconnected endpoint.
      if (
        !(error instanceof Error) ||
        error.message !== 'OpenCode custody request refused (busy)' ||
        Date.now() >= deadline
      )
        throw error;
    }
  }
}

it.runIf(windowsProof !== undefined)(
  'opens a separate disposable owner channel through the stock Windows Vitest broker',
  { timeout: 40_000 },
  async ({ signal }) => {
    if (!windowsProof) throw new Error('Expected a selected Windows Vitest custody proof');
    const deadline = Date.now() + 15_000;
    const scopeId = randomBytes(16).toString('hex');
    const acquire = () =>
      acquireWorkerCustody({
        admitted: true,
        provided: inject('openCodeCustody'),
        scopeId,
        signal,
        deadline,
        loadInboxes: () => loadWindowsVitestProofInboxes(windowsProof),
        connect: (reply, owner) => connectWindowsVitestProofWorker(windowsProof, reply, owner),
      });
    const worker = await acquire();
    const identity = { pid: process.pid, parentPid: process.ppid };
    const hold = windowsProof.holdWorkerMs;
    try {
      if (hold !== undefined) {
        // The outside observer retains the exact live worker before starting the hold.
        writeWorkerProof('worker-observing', { ...identity, deadline });
        await confirmWindowsVitestWorkerObserver(worker.channel.endpointId, deadline, signal);
        const stopAt = Date.now() + hold;
        process.once('exit', (code) =>
          writeWorkerProof('worker-exit', { ...identity, code, completedAt: Date.now() })
        );
        writeWorkerProof('worker-held', { ...identity, stopAt });
        const cell = new Int32Array(new SharedArrayBuffer(4));
        Atomics.wait(cell, 0, 0, Math.max(0, stopAt - Date.now()));
        writeWorkerProof('worker-resumed', { ...identity, completedAt: Date.now() });
      }
      // The observer sees scope EOF even before request cancellation can retire the main.
      await worker.channel.close();
      if (hold === undefined) {
        // Reuse the same scope before worker.close() can send its cancellation.
        const second = await reacquire(acquire, deadline);
        try {
          expect(second.channel.endpointId).not.toBe(worker.channel.endpointId);
          await second.channel.close();
        } finally {
          await second.close();
        }
      }
    } finally {
      await worker.close();
      if (hold !== undefined)
        writeWorkerProof('worker-cleaned', { ...identity, completedAt: Date.now() });
    }
  }
);

const canOpenScope =
  process.platform === 'linux' ||
  (process.platform === 'darwin' &&
    (process.env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR !== undefined ||
      process.env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256 !== undefined));

it.runIf(canOpenScope)(
  'releases a disconnected worker scope so the server project can open it again',
  { timeout: 30_000 },
  async ({ signal }) => {
    const provided = inject('openCodeCustody');
    const scopeId = randomBytes(16).toString('hex');
    const deadline = Date.now() + 15_000;
    const acquire = () =>
      acquireWorkerCustody({
        admitted: true,
        provided,
        scopeId,
        signal,
        deadline,
        async connect(reply, owner) {
          if (reply.transport !== 'posix') throw new Error('Expected a POSIX custody socket');
          const { close } = await connectPosixWorker(reply, owner);
          return { close, socket: join(reply.directory, `${reply.endpointId}.sock`) };
        },
      });

    const first = await acquire();
    try {
      expect((await stat(first.channel.socket)).isSocket()).toBe(true);
      // Only close the channel. Cancelling the request here would also release the scope.
      first.channel.close();
      const second = await reacquire(acquire, deadline);
      try {
        expect(second.channel.socket).not.toBe(first.channel.socket);
        expect((await stat(second.channel.socket)).isSocket()).toBe(true);
        await expect(stat(first.channel.socket)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await second.close();
      }
    } finally {
      await first.close();
    }
  }
);

// The nested invocation selects only this worker in the unchanged project config.
const heldWorker = 'holds one empty POSIX scope until its Vitest main exits';
if (process.env.DORKOS_TEST_STOCK_EXIT === 'worker') {
  it(heldWorker, { timeout: 30_000 }, async () => {
    const scratch = await lstat(tmpdir());
    expect(basename(tmpdir())).toMatch(/^stock-exit-[a-zA-Z0-9]{6}$/);
    expect(scratch.isDirectory() && scratch.uid === process.getuid?.()).toBe(true);
    expect(scratch.mode & 0o077).toBe(0);
    const cell = new Int32Array(new SharedArrayBuffer(4));
    const observer = new Worker(new URL('./fixtures/stock-main-exit.mjs', import.meta.url), {
      execArgv: [],
      workerData: { provided: inject('openCodeCustody'), cell },
    });
    try {
      const [scope] = await once(observer, 'message', { signal: AbortSignal.timeout(16_000) });
      const identity = { main: process.ppid, worker: process.pid };
      writeWorkerProof('worker-held', { ...identity, ...scope });
      const result = Atomics.wait(cell, 0, 0, 12_000);
      process.once('exit', () => writeWorkerProof('worker-exit', { ...identity, result }));
    } finally {
      await observer.terminate();
    }
  });
} else {
  const hostedLinux =
    process.env.GITHUB_ACTIONS === 'true' &&
    process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    process.platform === 'linux' &&
    process.arch === 'x64';
  it.runIf(hostedLinux).each(['root', 'direct'])(
    'closes the stock %s guardian before its blocked worker resumes',
    { timeout: 50_000 },
    async (entry) => {
      const server = fileURLToPath(new URL('../../../../../../', import.meta.url));
      const vitest = join(
        dirname(createRequire(import.meta.url).resolve('vitest/package.json')),
        'vitest.mjs'
      );
      const root = await realpath(await mkdtemp(join(tmpdir(), 'stock-exit-')));
      const owner = await lstat(root, { bigint: true });
      const child = spawn(
        process.execPath,
        [
          vitest,
          'run',
          ...(entry === 'root' ? ['--project=server'] : []),
          fileURLToPath(import.meta.url),
          '-t',
          heldWorker,
          '--maxWorkers=1',
          '--retry=0',
        ],
        {
          cwd: entry === 'root' ? join(server, '../..') : server,
          stdio: ['ignore', 'ignore', 'inherit'],
          env: {
            PATH: dirname(process.execPath) + ':/usr/bin:/bin',
            HOME: root,
            TMPDIR: root,
            DORK_HOME: join(root, 'dork'),
            CLAUDE_CONFIG_DIR: join(root, 'claude'),
            CODEX_HOME: join(root, 'codex'),
            DORKOS_TEST_RUNTIME: 'true',
            DORKOS_TEST_STOCK_EXIT: 'worker',
            VITEST_MAX_WORKERS: '1',
          },
        }
      );
      const limit = AbortSignal.timeout(45_000);
      const exit = once(child, 'exit', { signal: limit });
      // Also handle early startup errors while waiting for the readiness receipt.
      void exit.catch(() => {});
      async function receipt(name: string) {
        while (!limit.aborted) {
          try {
            return JSON.parse(await readFile(join(root, name + '.json'), 'utf8'));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
          if (name === 'worker-held' && (child.exitCode !== null || child.signalCode !== null))
            throw new Error('Stock Vitest exited before opening the fixture scope');
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        throw new Error('Missing stock Vitest receipt: ' + name);
      }
      try {
        const held = await receipt('worker-held');
        expect(held.main).toBe(child.pid);
        expect(held.worker).not.toBe(child.pid);
        expect(dirname(held.directory)).toBe(await realpath('/tmp'));
        expect(basename(held.directory)).toMatch(/^dork-c-[A-Za-z0-9]{6}$/);
        const created = await lstat(held.directory, { bigint: true });
        expect(created.isDirectory()).toBe(true);
        expect(created.mode & 0o777n).toBe(0o700n);
        expect(Number(created.uid)).toBe(process.getuid?.());
        const before = Date.now();
        expect(child.kill('SIGKILL')).toBe(true);
        expect(await exit).toEqual([null, 'SIGKILL']);
        writeFileSync(join(root, 'main-exited'), '', { flag: 'wx', mode: 0o600 });
        const worker = await receipt('worker-exit');
        expect(worker).toEqual({ worker: held.worker, main: child.pid, result: 'ok' });
        const eof = await receipt('scope-eof');
        expect(eof).toMatchObject({ worker: held.worker, ended: 4, closed: 4 });
        expect(eof.firstEnd).toBeGreaterThanOrEqual(before);
        expect(eof.observed).toBeLessThan(held.deadline);
        expect(eof.observed - before).toBeLessThanOrEqual(5_000);
        // Forced exit skips main teardown. Remove only the same empty socket directory.
        const current = await lstat(held.directory, { bigint: true });
        for (const key of ['dev', 'ino', 'birthtimeNs', 'mode', 'uid'] as const)
          expect(current[key]).toBe(created[key]);
        await rmdir(held.directory);
        const scratch = await lstat(root, { bigint: true });
        expect([scratch.dev, scratch.ino, scratch.birthtimeNs]).toEqual([
          owner.dev,
          owner.ino,
          owner.birthtimeNs,
        ]);
        await rm(root, { recursive: true });
        console.info('[stock-main-exit]', entry, '4 peer closures before worker wake and exit');
      } catch (error) {
        console.error('[stock-main-exit]', entry, 'retained fixture receipts at', root);
        throw error;
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    }
  );
}
