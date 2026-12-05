import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { ChildProcessLauncher } from '../child-process-launcher.js';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each(['already exited', 'late exit', 'no exit', 'error without exit'])(
  'shares one bounded stop until the server exits (%s)',
  async (outcome) => {
    vi.useFakeTimers();
    const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
    const child = Object.assign(new EventEmitter(), {
      pid: 2147483647,
      exitCode: outcome === 'already exited' ? 0 : null,
      signalCode: null,
    });
    spawn.mockReturnValueOnce(child);
    const server = await new ChildProcessLauncher({
      serverEntry: '/fixture/src/server.ts',
      nodeExecPath: '/fixture/no-executable',
    }).launch({ dorkHome: '/fixture/.dork', host: '127.0.0.1', port: 1, env: {} });
    if (outcome === 'already exited') child.emit('exit', 0, null);
    const stopping = server.kill();
    expect(server.kill()).toBe(stopping);
    if (outcome === 'already exited') {
      await stopping;
      expect(signal).not.toHaveBeenCalled();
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
    expect(signal).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  }
);
