import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { resolveChildBundle } from '../../server/src/services/core/child-bundle/child-bundle.js';
import { POSIX_SIDECAR_CHILD } from '../../server/src/services/runtimes/opencode/sidecar-owner/posix-sidecar.js';
import { helperBinary } from './helper-binary.js';

const runtime = new URL('../../server/src/services/runtimes/opencode/', import.meta.url);
const portSource = fileURLToPath(new URL('sidecar-owner/posix-sidecar.ts', runtime));
const fixture = fileURLToPath(new URL('__tests__/fixtures/posix-sidecar-owner.mjs', runtime));
// The disposable native member self-exits after 10 seconds as a failure backstop.
const WITNESS_MS = 9_000;

function within<T>(work: Promise<T>, deadline: number, phase: string): Promise<T> {
  const timer = new AbortController();
  const expired = delay(Math.max(0, deadline - performance.now()), undefined, {
    signal: timer.signal,
  }).then(() => {
    throw new Error(`OpenCode packaged smoke timed out during ${phase}`);
  });
  return Promise.race([work, expired]).finally(() => timer.abort());
}

function present(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    return false;
  }
}

async function readWitness(
  file: string,
  deadline: number
): Promise<{ target: number; member: number }> {
  while (performance.now() < deadline) {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await delay(25);
  }
  throw new Error('OpenCode packaged smoke timed out during native startup');
}

async function observeRetirement(target: number, member: number, deadline: number): Promise<void> {
  while (performance.now() < deadline) {
    if (!present(target) && !present(member)) return;
    await delay(25);
  }
  throw new Error('OpenCode packaged smoke could not confirm member retirement');
}

/**
 * Run the shipped owner on its own packaged Electron Helper against disposable Node fixtures.
 *
 * @param appPath - The macOS app bundle from the current package build.
 */
export async function assertOpenCodeSidecarOwner(appPath: string): Promise<string> {
  const resources = path.join(appPath, 'Contents', 'Resources');
  const archive = path.join(resources, 'app.asar');
  const entry = path.join(archive, 'dist', 'server', 'server-entry.mjs');
  const expected = path.join(resources, 'app.asar.unpacked', 'dist', 'server', POSIX_SIDECAR_CHILD);
  const helper = await realpath(helperBinary(appPath));
  assert((await stat(archive)).isFile(), 'Desktop app archive is missing');
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'dorkos-smoke-opencode-')));
  try {
    const child = await resolveChildBundle({
      fileName: POSIX_SIDECAR_CHILD,
      sources: [],
      devCacheDir: root,
      moduleUrl: pathToFileURL(entry).href,
      description: 'OpenCode sidecar owner',
    });
    assert.equal(child, expected);
    const port = path.join(root, 'port.cjs');
    await build({
      entryPoints: [portSource],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      target: 'node22.22',
      outfile: port,
    });
    return await witnessPackagedExit(root, helper, child, port);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function witnessPackagedExit(
  root: string,
  helper: string,
  anchor: string,
  port: string
): Promise<string> {
  const readyFile = path.join(root, 'ready.json');
  const deadline = performance.now() + WITNESS_MS;
  const owner = fork(fixture, ['owner', readyFile, port, anchor, process.execPath], {
    cwd: root,
    execPath: helper,
    execArgv: [],
    env: { ELECTRON_RUN_AS_NODE: '1', HOME: root, CFFIXED_USER_HOME: root, DORK_HOME: root },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  const ownerReport = once(owner, 'message');
  const ownerExit = once(owner, 'close');
  void ownerExit.catch(() => {});
  const control = spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
    cwd: root,
    env: {},
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const controlExit = once(control, 'close');
  void controlExit.catch(() => {});
  control.stdin.on('error', () => {});
  const lines = createInterface({ input: control.stdout });
  const replies = lines[Symbol.asyncIterator]();
  async function challenge(message: string) {
    control.stdin.write(message + '\n');
    const reply = await within(replies.next(), deadline, 'independent control');
    assert.equal(reply.value, message);
  }
  try {
    const [report] = await within(
      Promise.race([
        ownerReport,
        ownerExit.then(() => {
          throw new Error('Packaged OpenCode fixture owner exited before startup');
        }),
      ]),
      deadline,
      'helper startup'
    );
    assert.equal(await realpath(report.executable), helper);
    assert(typeof report.electron === 'string' && report.electron.length > 0);
    const { target, member } = await readWitness(readyFile, deadline);
    assert(Number.isSafeInteger(target) && target > 0 && target === report.pid);
    assert(Number.isSafeInteger(member) && member > 0 && member !== target);
    assert(present(target) && present(member), 'Disposable native group was never ready');
    await challenge('before owner exit');
    // The fixture exits immediately, without asking the sidecar port for a normal stop.
    owner.send({ kind: 'stop-fixture' });
    assert.deepEqual(await within(ownerExit, deadline, 'helper exit'), [0, null]);
    await observeRetirement(target, member, deadline);
    await challenge('after owner exit');
    return `Electron ${report.electron} Helper retired the native target and member after owner exit; independent control survived`;
  } finally {
    if (owner.pid !== undefined && owner.exitCode === null && owner.signalCode === null)
      owner.kill();
    lines.close();
    control.stdin.end();
    const cleanup = performance.now() + 2_000;
    try {
      await within(Promise.all([ownerExit, controlExit]), cleanup, 'fixture shutdown');
    } finally {
      if (control.exitCode === null && control.signalCode === null) control.kill();
    }
  }
}
