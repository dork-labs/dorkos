import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { ChildProcessLauncher } from '../child-process-launcher.js';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const stopCases = [
  ['linux', 'already exited'],
  ['linux', 'late exit'],
  ['linux', 'no exit'],
  ['linux', 'error without exit'],
  ['win32', 'late exit'],
  ['win32', 'no exit'],
] as const;

it.each(stopCases)(
  'shares one bounded %s stop until the server exits (%s)',
  async (platform, outcome) => {
    vi.useFakeTimers();
    const stopGroup = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (platform === 'win32') throw new Error('Windows does not support group stop');
      return true;
    });
    const stopChild = vi.fn(() => true);
    const child = Object.assign(new EventEmitter(), {
      pid: 2147483647,
      exitCode: outcome === 'already exited' ? 0 : null,
      signalCode: null,
      kill: stopChild,
    });
    spawn.mockReturnValueOnce(child);
    const server = await new ChildProcessLauncher({
      serverEntry: '/fixture/src/server.ts',
      nodeExecPath: '/fixture/no-executable',
    }).launch({ dorkHome: '/fixture/.dork', host: '127.0.0.1', port: 1, env: {} });
    if (outcome === 'already exited') child.emit('exit', 0, null);
    const realPlatform = process.platform;
    let stopping: Promise<void>;
    try {
      Object.defineProperty(process, 'platform', { value: platform });
      stopping = server.kill();
    } finally {
      Object.defineProperty(process, 'platform', { value: realPlatform });
    }
    expect(server.kill()).toBe(stopping);
    if (outcome === 'already exited') {
      await stopping;
      expect(stopGroup).not.toHaveBeenCalled();
      expect(stopChild).not.toHaveBeenCalled();
      return;
    }
    const completed = vi.fn();
    void stopping.then(completed, completed);
    if (outcome === 'error without exit') child.emit('error', new Error('Fixture process error'));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(completed).not.toHaveBeenCalled();
    if (outcome === 'late exit') {
      child.emit('exit', null, 'SIGKILL');
      await stopping;
    } else {
      await vi.advanceTimersByTimeAsync(1);
      await expect(stopping).rejects.toThrow('exit was not confirmed');
    }
    expect(server.kill()).toBe(stopping);
    if (platform === 'win32') {
      expect(stopChild).toHaveBeenCalledExactlyOnceWith('SIGKILL');
      expect(stopGroup).not.toHaveBeenCalled();
    } else {
      expect(stopGroup).toHaveBeenCalledExactlyOnceWith(-child.pid, 'SIGKILL');
      expect(stopChild).not.toHaveBeenCalled();
    }
    expect(vi.getTimerCount()).toBe(0);
  }
);
