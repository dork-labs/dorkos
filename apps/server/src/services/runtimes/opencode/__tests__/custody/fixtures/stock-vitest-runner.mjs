/** Run only directly owned Vitest fixtures and read bounded, local evidence. */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, open, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import process from 'node:process';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

/** Metadata polling interval used by the external fixture observer. */
export const pollMs = 25;

/** Wait for one named observation within the existing case deadline. */
export async function until(check, deadline, description) {
  while (Date.now() < deadline) {
    const value = await check();
    if (value !== undefined) return value;
    await wait(pollMs);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

/** Read a bounded JSON report from the disposable profile. */
export async function receipt(root, filename) {
  let bytes;
  try {
    bytes = await readFile(join(root, filename));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
  assert.ok(bytes.length <= 64 * 1024, 'Fixture receipt exceeded its size bound');
  return JSON.parse(bytes);
}

/** Retain the exact child and independently observe exit and stdio close. */
export function ownedRunner(cwd, args, environment, executable = process.execPath) {
  const log = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
  const child = spawn(executable, args, {
    cwd,
    env: environment,
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const name of ['stdout', 'stderr']) {
    child[name].on('data', (chunk) => {
      const available = 32 * 1024 - log[name].length;
      if (available > 0) log[name] = Buffer.concat([log[name], chunk.subarray(0, available)]);
    });
  }
  let exit;
  let closed = false;
  let error;
  child.once('error', (value) => {
    error = value;
  });
  child.once('exit', (code, signal) => {
    exit = { code, signal };
  });
  child.once('close', () => {
    closed = true;
  });
  return {
    child,
    log,
    exit() {
      if (error) throw error;
      return exit;
    },
    closed: () => (closed ? true : undefined),
  };
}

/** Require the single selected case to have passed. */
export function checkPass(report, testName) {
  assert.ok(report, 'Missing Vitest case report');
  assert.equal(report.success, true);
  assert.equal(report.numPassedTests, 1);
  const passed = report.testResults.flatMap((file) =>
    file.assertionResults.filter((test) => test.status === 'passed').map((test) => test.title)
  );
  assert.deepEqual(passed, [testName]);
}

const ready = 'stock-vitest-watcher-ready';

/** Report actual watcher readiness and close Vitest normally after the file-triggered rerun. */
export default class WatchReporter {
  onInit(vitest) {
    this.vitest = vitest;
  }

  onWatcherRerun(files, trigger) {
    assert.equal(files.length, 1);
    assert.ok(files[0].replaceAll('\\', '/').endsWith(trigger.replaceAll('\\', '/')));
    this.changed = true;
  }

  async onWatcherStart() {
    if (this.changed) return this.vitest.close();
    const [file] = this.vitest.state.getFiles();
    const name = basename(file.filepath);
    // The first test can finish before Vite discovers its path in a large checkout.
    await until(
      () =>
        Object.values(this.vitest.vite.watcher.getWatched()).some((names) =>
          names.includes(name)
        ) || undefined,
      Date.now() + 30_000,
      'the fixture file to be watched'
    );
    process.stdout.write(ready + '\n');
  }
}

/** Replace the one-shot test selector with an exclusively created watched fixture. */
export async function stockWatch(args) {
  assert.equal(args[1], 'run');
  assert.ok(args.at(-1).endsWith('/custody/vitest-project.test.ts'));
  const reporter = fileURLToPath(import.meta.url);
  const filename = 'watch-' + randomBytes(16).toString('hex') + '.test.ts';
  const path = join(dirname(reporter), filename);
  const fixture = await open(path, 'wx', 0o600);
  const close = async () => {
    await fixture.close();
    await rm(path, { maxRetries: 3, retryDelay: 100 });
  };
  try {
    await fixture.writeFile("import './windows-watch-worker.js';\n");
  } catch (error) {
    await close();
    throw error;
  }
  return {
    args: [args[0], 'watch', ...args.slice(2, -1), '--reporter=' + reporter, filename],
    async rerun(root, runner, testName, deadline) {
      await until(
        () => {
          if (runner.exit()) throw new Error('Vitest exited before watch readiness');
          return runner.log.stdout.includes(ready) || undefined;
        },
        deadline,
        'stock Vitest watch readiness'
      );
      checkPass(await receipt(root, 'vitest-report.json'), testName);
      await rm(join(root, 'vitest-report.json'));
      await fixture.writeFile('// Rerun this owned test.\n');
      await fixture.close();
    },
    async verify(root, events) {
      const first = await receipt(root, 'watch-first.json');
      const next = await receipt(root, 'watch-next.json');
      assert.equal(first.runId, next.runId);
      assert.notEqual(first.generation, next.generation);
      assert.notEqual(first.inbox, next.inbox);
      for (const item of [first, next]) {
        assert.match(item.inbox, /^dorkos-custody-[a-zA-Z0-9]+$/);
        await assert.rejects(lstat(join(root, item.inbox)), { code: 'ENOENT' });
      }
      assert.equal(first.endpointId, events[0].endpointId);
      assert.equal(next.endpointId, events[4].endpointId);
      return {
        runId: first.runId,
        generations: [first.generation, next.generation],
        inboxesRetired: true,
        staleRequest: 'consumed-without-reply',
      };
    },
    close,
  };
}
