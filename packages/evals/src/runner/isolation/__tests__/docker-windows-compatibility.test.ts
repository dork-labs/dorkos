import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { DockerLauncher, execDocker } from '../docker-launcher.js';
import { createLauncherResolver } from '../resolve-launcher.js';

it('preserves ordinary Windows availability, direct launch and cleanup on the existing CLI path', async () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const calls: string[][] = [];
  const selectEndpoint = vi.fn(() => {
    throw new Error('Unexpected new custody selection');
  });
  const run = vi.spyOn(execDocker, 'run').mockImplementation(async (args) => {
    calls.push(args);
    return {
      code: 0,
      stdout: args[0] === 'run' ? 'fixture-container\n' : args[0] === 'wait' ? '0\n' : '[]',
      stderr: '',
    };
  });
  Object.defineProperty(process, 'platform', { ...original, value: 'win32' });
  const resolver = createLauncherResolver({
    isolation: 'docker',
    runId: 'fixture-run',
    selectEndpoint,
  });
  let launched;
  try {
    expect((await resolver.forCase({}))?.id).toBe('docker');
    const launcher = new DockerLauncher({
      openChannel: () => ({
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        close() {},
      }),
    });
    launched = await launcher.launch({
      dorkHome: '/fixture/.dork',
      host: '127.0.0.1',
      port: 0,
      env: {},
    });
    expect(launched.containerId).toBe('fixture-container');
    await launched.kill();
    expect(selectEndpoint).not.toHaveBeenCalled();
    expect(calls.map(([command]) => command)).toEqual([
      'version',
      'image',
      'run',
      'wait',
      'logs',
      'rm',
    ]);
    expect(calls.at(-1)).toEqual(['rm', '--force', 'fixture-container']);
  } finally {
    await launched?.kill();
    resolver.close();
    run.mockRestore();
    Object.defineProperty(process, 'platform', original);
  }
});
