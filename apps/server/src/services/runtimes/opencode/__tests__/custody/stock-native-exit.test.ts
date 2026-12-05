/** Real pinned sidecar termination through the unchanged stock Vitest project. */
import { spawn } from 'node:child_process';
import { lstat, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { observeLinuxIdentity, queryGroupPresence } from '@dorkos/test-utils/run-custody/posix';
import { openPositiveControl } from './fixtures/runner-parent-exit-observer.js';
import { holdPinnedSidecar } from './fixtures/stock-native-exit.fixture.js';
import { pinnedOpenCode, sha256Of, OPENCODE_PIN } from '../pinned-opencode.js';

const heldWorker = 'holds the real pinned sidecar until its stock main exits';
const hostedLinux =
  process.env.GITHUB_ACTIONS === 'true' &&
  process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
  process.platform === 'linux' &&
  process.arch === 'x64';

async function until<T>(operation: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Stock native fixture deadline')),
          Math.max(0, deadline - Date.now())
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

if (process.env.DORKOS_TEST_STOCK_NATIVE_EXIT === 'worker') {
  it(heldWorker, { timeout: 30_000 }, holdPinnedSidecar);
} else {
  it.runIf(hostedLinux).each(['root', 'direct'])(
    'reaps the real pinned sidecar after stock %s main death with its worker held',
    { timeout: 50_000 },
    async (entry) => {
      const root = await realpath(await mkdtemp(join(tmpdir(), 'stock-native-')));
      const directory = await lstat(root, { bigint: true });
      const binary = pinnedOpenCode();
      if (!binary) throw new Error('Missing maintained pinned OpenCode binary');
      const server = fileURLToPath(new URL('../../../../../../', import.meta.url));
      const vitest = join(
        dirname(createRequire(import.meta.url).resolve('vitest/package.json')),
        'vitest.mjs'
      );
      const deadline = Date.now() + 40_000;
      const diagnostics: Record<string, unknown> = { entry, root, phase: 'spawn' };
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
          stdio: ['ignore', 'ignore', 'pipe'],
          env: {
            PATH: dirname(process.execPath) + ':/usr/bin:/bin',
            HOME: root,
            TMPDIR: root,
            TMP: root,
            TEMP: root,
            DORK_HOME: join(root, 'initial-dork'),
            CLAUDE_CONFIG_DIR: join(root, 'initial-claude'),
            CODEX_HOME: join(root, 'initial-codex'),
            XDG_CONFIG_HOME: join(root, 'initial-config'),
            XDG_DATA_HOME: join(root, 'initial-data'),
            XDG_CACHE_HOME: join(root, 'initial-cache'),
            XDG_STATE_HOME: join(root, 'initial-state'),
            DORKOS_TEST_RUNTIME: 'true',
            DORKOS_TEST_STOCK_NATIVE_EXIT: 'worker',
            VITEST_MAX_WORKERS: '1',
          },
        }
      );
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-32768);
      });
      const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
        (resolve, reject) => {
          child.once('error', reject);
          child.once('exit', (code, signal) => resolve({ code, signal }));
        }
      );
      void closed.catch(() => undefined);
      const positive = openPositiveControl(root);
      let passed = false;
      let heldWorkerPid: number | undefined;
      const failures: unknown[] = [];
      const ioClosed = new Promise<void>((resolve) => child.once('close', () => resolve()));
      async function receipt(name: string) {
        while (Date.now() < deadline) {
          try {
            return JSON.parse(await readFile(join(root, name + '.json'), 'utf8'));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
          if (name === 'native-held' && (child.exitCode !== null || child.signalCode !== null))
            throw new Error('Stock main exited before native readiness');
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        throw new Error('Missing stock native receipt: ' + name);
      }
      try {
        const held = await receipt('native-held');
        heldWorkerPid = held.worker;
        expect(held.main).toBe(child.pid);
        expect(held.target.kind).toBe('spawned');
        expect(dirname(held.socketDirectory)).toBe(await realpath('/tmp'));
        expect(basename(held.socketDirectory)).toMatch(/^dork-c-[A-Za-z0-9]{6}$/);
        const socketDirectory = await lstat(held.socketDirectory, { bigint: true });
        expect(socketDirectory.isDirectory()).toBe(true);
        expect(Number(socketDirectory.uid)).toBe(process.getuid?.());
        expect(socketDirectory.mode & 0o777n).toBe(0o700n);
        const [worker, native, control] = await Promise.all([
          observeLinuxIdentity(held.worker),
          observeLinuxIdentity(held.target.pid),
          observeLinuxIdentity(positive.pid!),
        ]);
        expect(worker).toMatchObject({
          parent: child.pid,
          executable: await realpath(process.execPath),
        });
        expect(native).toMatchObject({
          birth: held.target.birth,
          executable: await realpath(binary),
        });
        if (!native || !worker || !control) throw new Error('Missing live owned identities');
        const anchor = await observeLinuxIdentity(native.parent);
        expect(anchor).toMatchObject({ pid: native.group, group: native.group });
        expect(control.group).not.toBe(native.group);
        await until(positive.challenge('before parent exit'), deadline);
        diagnostics.live = { worker, native, anchor, control };
        diagnostics.phase = 'parent-death';
        expect(child.kill('SIGKILL')).toBe(true);
        expect(await until(closed, deadline)).toEqual({ code: null, signal: 'SIGKILL' });
        const stopAt = Math.min(Date.now() + 5_000, held.deadline - 1000);
        // Only ENOENT is absence. Unknown reads, zombies and PID reuse cannot count as success.
        while (true) {
          try {
            await readFile('/proc/' + native.pid + '/stat', 'utf8');
            const current = await observeLinuxIdentity(native.pid);
            if (current)
              expect(current).toMatchObject({ birth: native.birth, executable: native.executable });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            if (queryGroupPresence(native.group) === 'absent') break;
          }
          expect(Date.now()).toBeLessThan(stopAt);
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        expect(queryGroupPresence(native.group)).toBe('absent');
        expect(await observeLinuxIdentity(worker.pid)).toMatchObject({
          pid: worker.pid,
          birth: worker.birth,
          executable: worker.executable,
        });
        expect(await observeLinuxIdentity(control.pid)).toEqual(control);
        await until(positive.challenge('after native gone'), deadline);
        await expect(lstat(join(root, 'ordinary-cleanup'))).rejects.toMatchObject({
          code: 'ENOENT',
        });
        await expect(lstat(join(root, 'worker-exit.json'))).rejects.toMatchObject({
          code: 'ENOENT',
        });
        diagnostics.phase = 'native-gone-worker-held';
        diagnostics.observed = Date.now();
        expect(Date.now()).toBeLessThan(held.deadline);
        await writeFile(join(root, 'release.part'), 'observed\n', { flag: 'wx', mode: 0o600 });
        await rename(join(root, 'release.part'), join(root, 'release'));
        expect(await receipt('worker-exit')).toEqual({ worker: held.worker, released: true });
        try {
          const currentDirectory = await lstat(held.socketDirectory, { bigint: true });
          for (const key of ['dev', 'ino', 'birthtimeNs', 'mode', 'uid'] as const)
            expect(currentDirectory[key]).toBe(socketDirectory[key]);
          // rmdir cannot remove another scope's contents, even on failure.
          await rmdir(held.socketDirectory);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        passed = true;
      } catch (error) {
        failures.push(error);
      } finally {
        const cleanupDeadline = Date.now() + 6_000;
        // On failed observation, release only this worker to ordinary manager cleanup.
        if (!passed && heldWorkerPid) {
          try {
            await writeFile(join(root, 'release'), 'aborted\n', { flag: 'wx', mode: 0o600 });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') failures.push(error);
          }
          try {
            await until(receipt('worker-exit'), cleanupDeadline);
          } catch (error) {
            failures.push(error);
          }
        }
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        const cleanup = await Promise.allSettled([
          until(closed, cleanupDeadline),
          until(ioClosed, cleanupDeadline),
          until(positive.close(), cleanupDeadline),
        ]);
        for (const result of cleanup)
          if (result.status === 'rejected') failures.push(result.reason);
        if (cleanup[2].status === 'rejected') {
          try {
            await until(positive.retire(), Date.now() + 1000);
          } catch (error) {
            failures.push(error);
          }
        }
        // Failure keeps profiles and bounded stderr; no fallback signal is sent to a recorded PID.
        try {
          diagnostics.binaryAfter = sha256Of(binary);
          expect(diagnostics.binaryAfter).toBe(OPENCODE_PIN.sha256['linux-x64']);
        } catch (error) {
          failures.push(error);
        }
        diagnostics.stderr = stderr;
        diagnostics.errors = failures.map((error) => String(error));
        diagnostics.parent = {
          pid: child.pid,
          exitCode: child.exitCode,
          signalCode: child.signalCode,
        };
        await writeFile(join(root, 'outer-diagnostics.json'), JSON.stringify(diagnostics), {
          flag: 'wx',
          mode: 0o600,
        });
        if (passed && failures.length === 0) {
          const after = await lstat(root, { bigint: true });
          expect([after.dev, after.ino, after.birthtimeNs]).toEqual([
            directory.dev,
            directory.ino,
            directory.birthtimeNs,
          ]);
          await rm(root, { recursive: true });
          console.info(
            '[stock-native-exit]',
            entry,
            'real pinned sidecar gone while same worker held; positive alive'
          );
        } else console.error('[stock-native-exit] retained', root);
      }
      if (failures.length)
        throw new AggregateError(failures, 'Stock native parent-exit proof failed');
    }
  );
}
