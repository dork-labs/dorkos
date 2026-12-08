import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { SidecarCustodyAttempt } from '../sidecar-custody.js';
import { createWindowsSidecarPort } from '../sidecar-owner/windows-sidecar.js';

type Protocol = NonNullable<Parameters<typeof createWindowsSidecarPort>[1]>;
type Launch = Parameters<Protocol['launch']>[0];
type Terminal = Awaited<ReturnType<Protocol['launch']>['terminal']>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

const helper = 'C:\\fixture\\owner.exe';
const executable = 'C:\\fixture\\opencode.exe';
const stopped: Terminal = {
  kind: 'terminal',
  outcome: 'stopped',
  acquired: true,
  resumed: true,
  joined: true,
  error: 0,
  cleanupError: 0,
  code: 0,
};

function fixture() {
  const terminal = deferred<Terminal>();
  const native = {
    ready: Promise.resolve(true),
    spawned: Promise.resolve({ pid: 71, executable }),
    stdin: null,
    stdout: Readable.from([Buffer.from('opencode server listening on http://127.0.0.1:49155\n')]),
    stderr: Readable.from([]),
    terminal: terminal.promise,
    stop: vi.fn(() => {
      terminal.resolve(stopped);
      return terminal.promise;
    }),
  };
  const launch = vi.fn((_input: Launch) => native);
  const opened = deferred<void>();
  const open = vi.fn((owner: Parameters<Protocol['open']>[0]) => {
    const closed = deferred<void>();
    const close = () => {
      closed.resolve();
      return closed.promise;
    };
    owner.signal.addEventListener('abort', close, { once: true });
    if (owner.role === 'scope') opened.resolve();
    return {
      admitted: Promise.resolve(true),
      confirmed: Promise.resolve(true),
      closed: closed.promise,
      close,
    };
  });
  const resolve = vi.fn(async () => helper);
  const port = createWindowsSidecarPort(resolve, { launch, open });
  const attempt = new SidecarCustodyAttempt(port);
  const ended = deferred<string>();
  const start = () => attempt.start(executable, ['serve'], {}, 2_000, ended.resolve);
  return { port, attempt, start, ended, native, terminal, launch, open, opened, resolve };
}

describe('Windows sidecar owner', () => {
  it('binds both owners to each launch and reports its own readiness, exit and join', async () => {
    const attempts = new Set<string>();
    for (const code of [37, 0]) {
      const run = fixture();
      expect(run.port.managedOnly).toBe(true);
      await expect(run.start()).resolves.toBe('http://127.0.0.1:49155');
      expect(run.launch).toHaveBeenCalledTimes(1);
      const input = run.launch.mock.calls[0][0];
      expect(input.helper).toBe(helper);
      expect(input.request).toMatchObject({ executable, argv: ['serve'] });
      const { scopeId, attemptId, mainCapability, scopeCapability } = input.binding;
      attempts.add(attemptId);
      const [main, scope] = run.open.mock.calls.map(([owner]) => owner);
      expect(main).toMatchObject({ role: 'main', attemptId, scopeId });
      expect(scope).toMatchObject({ role: 'scope', attemptId, scopeId });
      expect(main.capability).toBe(mainCapability);
      expect(scope.capability).toBe(scopeCapability);
      run.terminal.resolve({ ...stopped, outcome: 'completed', code });
      await expect(run.ended.promise).resolves.toBe(`native exit code ${code}`);
      await run.attempt.stop('completed');
      expect(run.attempt.blocked).toBe(false);
      expect(main.signal.aborted && scope.signal.aborted).toBe(true);
      expect(run.native.stop).toHaveBeenCalledTimes(1);
    }
    expect(attempts.size).toBe(2);
  });

  it('never launches if verification fails or completes after cancellation', async () => {
    const missing = fixture();
    missing.resolve.mockRejectedValue(new Error('Missing helper'));
    await expect(missing.start()).rejects.toThrow();
    expect(missing.launch).not.toHaveBeenCalled();

    const late = fixture();
    const entered = deferred<void>();
    const resource = deferred<string>();
    late.resolve.mockImplementation(() => {
      entered.resolve();
      return resource.promise;
    });
    const rejected = expect(late.start()).rejects.toThrow();
    await entered.promise;
    await late.attempt.stop('shutdown');
    resource.resolve(helper);
    await rejected;
    expect(late.launch).not.toHaveBeenCalled();
    expect(late.attempt.blocked).toBe(false);
  });

  it('cancels before identity and joins once without treating non-acquisition as uncertainty', async () => {
    const run = fixture();
    run.native.spawned = new Promise(() => {});
    const rejected = expect(run.start()).rejects.toThrow();
    await run.opened.promise;
    run.terminal.resolve({
      ...stopped,
      acquired: false,
      resumed: false,
      joined: false,
      code: null,
    });
    await run.attempt.stop('shutdown');
    await rejected;
    expect(run.attempt.blocked).toBe(false);
    expect(run.native.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps an incomplete native join blocked even after a second stop', async () => {
    const run = fixture();
    await run.start();
    run.terminal.resolve({ ...stopped, joined: false, cleanupError: 1, code: null });
    await run.attempt.stop('shutdown');
    await run.attempt.stop('recycle');
    expect(run.native.stop).toHaveBeenCalledTimes(1);
    expect(run.attempt.blocked).toBe(true);
  });

  it('rejects an unrelated identity and retires the original launch', async () => {
    const run = fixture();
    run.native.spawned = Promise.resolve({ pid: 72, executable: 'C:\\fixture\\other.exe' });
    await expect(run.start()).rejects.toThrow();
    await run.attempt.stop('startup-failed');
    expect(run.native.stop).toHaveBeenCalledTimes(1);
    expect(run.attempt.blocked).toBe(false);
  });

  it('bounds a missing terminal receipt and does not claim success from a late reply', async () => {
    const run = fixture();
    run.native.stop.mockImplementation(() => run.terminal.promise);
    const child = await run.port.start(
      {
        executable,
        argv: ['serve'],
        cwd: 'C:\\fixture',
        env: {},
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        deadline: Date.now() + 2_000,
      },
      new AbortController().signal
    );
    const stop = child.stopAndJoin('shutdown', Date.now() + 10);
    await expect(stop).resolves.toEqual({ kind: 'cleanup-uncertain' });
    run.terminal.resolve(stopped);
    expect(child.stopAndJoin('shutdown', Date.now() + 2_000)).toBe(stop);
    expect(run.open.mock.calls.every(([owner]) => owner.signal.aborted)).toBe(true);
  });
});
