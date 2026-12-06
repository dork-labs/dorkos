import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runWindowsTestCompletion } from '../run-custody/windows/completion.mjs';

type Options = Parameters<typeof runWindowsTestCompletion>[0];
type Transport = NonNullable<Parameters<typeof runWindowsTestCompletion>[1]>;
type Native = ReturnType<Transport['launch']>;
type Terminal = Awaited<Native['terminal']>;
type Binding = Parameters<Transport['launch']>[0]['binding'];

const completed: Terminal = {
  kind: 'terminal',
  outcome: 'completed',
  acquired: true,
  resumed: true,
  joined: true,
  error: 0,
  cleanupError: 0,
  code: 7,
};

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

function fixture() {
  const main = new AbortController();
  const scope = new AbortController();
  const options: Options = {
    manifestSha256: '5'.repeat(64),
    mainSignal: main.signal,
    scopeSignal: scope.signal,
    request: {
      executable: 'C:\\fixture\\exact.exe',
      argv: ['run', 'a single argument'],
      cwd: 'C:\\fixture',
      env: { FIXTURE: 'synthetic' },
      deadline: Date.now() + 100,
    },
  };
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const terminal = deferred<Terminal>();
  const spawned = deferred<Awaited<Native['spawned']>>();
  const ready = deferred<boolean>();
  const scopeOpened = deferred<void>();
  const launch = vi.fn<Transport['launch']>(() => ({
    stdout,
    stderr,
    terminal: terminal.promise,
    spawned: spawned.promise,
    ready: ready.promise,
    stop,
  }));
  const stop = vi.fn<Native['stop']>(async () => {
    stdout.end();
    stderr.end();
    return { ...completed, outcome: 'stopped' };
  });
  const closeMain = vi.fn(async () => {});
  const closeScope = vi.fn(async () => {});
  const open = vi.fn<Transport['open']>(({ role }) => {
    if (role === 'scope') scopeOpened.resolve();
    return { confirmed: Promise.resolve(true), close: role === 'main' ? closeMain : closeScope };
  });
  const resolveHelper = vi.fn<Transport['resolveHelper']>(async () => 'C:\\fixture\\owner.exe');
  const transport: Transport = {
    clock: {
      wallNow: () => Date.now(),
      monotonicNow: () => Date.now(),
      setTimer: (callback, delay) => setTimeout(callback, delay),
      clearTimer: (timer) => clearTimeout(timer),
    },
    resolveHelper,
    launch,
    open,
  };
  return {
    options,
    transport,
    launch,
    resolveHelper,
    scopeOpened: scopeOpened.promise,
    closeMain,
    closeScope,
    open,
    stop,
    main,
    scope,
    stdout,
    stderr,
    terminal,
    spawned,
    ready,
    running() {
      const result = runWindowsTestCompletion(options, transport);
      ready.resolve(true);
      spawned.resolve({ pid: 42, executable: options.request.executable });
      return result;
    },
  };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }));
afterEach(() => vi.useRealTimers());

describe('standalone Windows test completion', () => {
  it('waits for the exact terminal and both streams with one scoped attempt', async () => {
    const f = fixture();
    const result = f.running();
    const settled = vi.fn();
    void result.then(settled);
    await f.scopeOpened;
    expect(f.resolveHelper).toHaveBeenCalledExactlyOnceWith(f.options.manifestSha256);
    expect(f.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        helper: 'C:\\fixture\\owner.exe',
        startupMs: 100,
        request: {
          executable: f.options.request.executable,
          cwd: f.options.request.cwd,
          argv: f.options.request.argv,
          env: f.options.request.env,
          stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        },
      })
    );
    expect(f.open.mock.calls.map(([owner]) => [owner.role, owner.signal])).toEqual([
      ['main', f.main.signal],
      ['scope', f.scope.signal],
    ]);
    const binding: Binding = f.launch.mock.calls[0]![0].binding;
    expect(binding.mainCapability.equals(binding.scopeCapability)).toBe(false);
    f.stdout.write('first');
    f.stderr.end('separate');
    f.terminal.resolve(completed);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    f.stdout.end('last');
    expect(await result).toEqual({
      kind: 'completed',
      status: 7,
      pid: 42,
      started: 'confirmed',
      stdout: Buffer.from('firstlast'),
      stderr: Buffer.from('separate'),
      cleanup: 'cleaned-owned',
    });
    expect(f.stop).not.toHaveBeenCalled();
    expect(f.closeMain).toHaveBeenCalledOnce();
    expect(f.closeScope).toHaveBeenCalledOnce();
    expect(binding.mainCapability.equals(Buffer.alloc(32))).toBe(true);
    expect(binding.scopeCapability.equals(Buffer.alloc(32))).toBe(true);
  });

  it('distinguishes a witnessed missing executable from any started child', async () => {
    const f = fixture();
    const result = runWindowsTestCompletion(f.options, f.transport);
    f.ready.resolve(true);
    await f.scopeOpened;
    f.spawned.resolve(undefined);
    f.stdout.end();
    f.stderr.end();
    f.terminal.resolve({
      ...completed,
      outcome: 'spawn-failed',
      acquired: false,
      resumed: false,
      joined: false,
      error: 2,
      code: null,
    });
    expect(await result).toEqual({
      kind: 'spawn-failed',
      code: 'ENOENT',
      pid: 0,
      started: 'never-started',
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      cleanup: 'never-acquired',
    });
    expect(f.stop).not.toHaveBeenCalled();
  });

  it('charges completed helper verification against the native startup deadline', async () => {
    const f = fixture();
    const helper = deferred<string>();
    f.resolveHelper.mockReturnValueOnce(helper.promise);
    const result = f.running();
    await vi.advanceTimersByTimeAsync(35);
    helper.resolve('C:\\fixture\\owner.exe');
    await f.scopeOpened;
    expect(f.launch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ startupMs: 65 }));
    f.stdout.end();
    f.stderr.end();
    f.terminal.resolve(completed);
    expect(await result).toMatchObject({ kind: 'completed', status: 7 });
  });

  it('uses one deadline through verification and refuses a late helper without launch', async () => {
    const f = fixture();
    const helper = deferred<string>();
    f.resolveHelper.mockReturnValueOnce(helper.promise);
    const result = f.running();
    await vi.advanceTimersByTimeAsync(100);
    expect(await result).toMatchObject({
      kind: 'incomplete',
      reason: 'deadline',
      pid: 0,
      started: 'never-started',
      cleanup: 'never-acquired',
    });
    helper.resolve('C:\\fixture\\owner.exe');
    await vi.advanceTimersByTimeAsync(1);
    expect(f.launch).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  });

  it('preserves partial output at the original deadline and clips an unconfirmed cleanup', async () => {
    const f = fixture();
    f.options.cleanupDeadline = f.options.request.deadline + 20;
    const lateStop = deferred<Terminal>();
    f.stop.mockReturnValueOnce(lateStop.promise);
    const result = f.running();
    const settled = vi.fn();
    void result.then(settled);
    await f.scopeOpened;
    f.stdout.write('partial');
    f.stderr.write('bounded');
    await vi.advanceTimersByTimeAsync(100);
    expect(f.stop).toHaveBeenCalledExactlyOnceWith(20);
    await vi.advanceTimersByTimeAsync(19);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual({
      kind: 'incomplete',
      reason: 'deadline',
      pid: 42,
      started: 'confirmed',
      cleanup: 'uncertain',
      stdout: Buffer.from('partial'),
      stderr: Buffer.from('bounded'),
    });
    lateStop.reject(new Error('Synthetic late stop failure'));
  });

  it.each(['main', 'scope'] as const)('stops once after only the %s owner ends', async (owner) => {
    const f = fixture();
    const result = f.running();
    await f.scopeOpened;
    f[owner].abort();
    expect(await result).toMatchObject({
      kind: 'incomplete',
      reason: owner === 'main' ? 'main-owner-lost' : 'scope-owner-lost',
      pid: 42,
      started: 'confirmed',
      cleanup: 'cleaned-owned',
    });
    expect(f.stop).toHaveBeenCalledExactlyOnceWith(5_000);
    expect(f.closeMain).toHaveBeenCalledOnce();
    expect(f.closeScope).toHaveBeenCalledOnce();
    expect(f[owner === 'main' ? 'scope' : 'main'].signal.aborted).toBe(false);
  });

  it('retains at most the output ceiling on a single stream and refuses success', async () => {
    const f = fixture();
    const result = f.running();
    await f.scopeOpened;
    f.stderr.end('also retained');
    f.stdout.end(Buffer.alloc(1_048_577, 42));
    f.terminal.resolve(completed);
    const outcome = await result;
    expect(outcome).toMatchObject({
      kind: 'incomplete',
      reason: 'output-limit',
      cleanup: 'cleaned-owned',
      stderr: Buffer.from('also retained'),
    });
    expect(outcome.stdout.equals(Buffer.alloc(1_048_576, 42))).toBe(true);
  });

  it('does not infer an output EOF from a clean native report or stream destruction', async () => {
    const f = fixture();
    const result = f.running();
    await f.scopeOpened;
    f.stdout.end('observed');
    f.terminal.resolve(completed);
    await vi.advanceTimersByTimeAsync(0);
    f.stderr.destroy();
    expect(await result).toMatchObject({
      kind: 'incomplete',
      reason: 'output-lost',
      pid: 42,
      started: 'confirmed',
      cleanup: 'cleaned-owned',
      stdout: Buffer.from('observed'),
    });
  });

  it('keeps the unobserved status when the terminal does not belong to the requested executable', async () => {
    const f = fixture();
    const result = runWindowsTestCompletion(f.options, f.transport);
    f.ready.resolve(true);
    await f.scopeOpened;
    f.stdout.end();
    f.stderr.end();
    f.spawned.resolve({ pid: 42, executable: 'C:\\fixture\\different.exe' });
    f.terminal.resolve(completed);
    expect(await result).toMatchObject({
      kind: 'incomplete',
      reason: 'terminal-unconfirmed',
      pid: 0,
      started: 'unobserved',
      cleanup: 'cleaned-owned',
    });
  });
});
