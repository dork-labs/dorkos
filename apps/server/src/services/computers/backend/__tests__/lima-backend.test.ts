import { installArtifact } from '../artifact-installer.js';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { mkdtemp, readFile, writeFile, mkdir, rm, symlink, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { LimaComputerBackend } from '../lima-backend.js';
import { runBounded } from '../subprocess.js';
import { privateDirectory } from '../private-storage.js';
import { ComputerService } from '../../computer-service.js';
import { ComputerStore } from '../../store.js';
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  platform: () => 'darwin',
  arch: () => 'arm64',
}));
vi.mock('../artifact-installer.js', () => ({
  installArtifact: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../subprocess.js', () => ({ runBounded: vi.fn() }));

let root: string;
let identity: { id: string; instanceName: string };
let phase: 'Running' | 'Stopped';
beforeEach(async () => {
  vi.clearAllMocks();
  root = await realpath(await mkdtemp(join(await realpath('/tmp'), 'c-')));
  identity = { id: randomUUID(), instanceName: '' };
  identity.instanceName = 'computer';
  phase = 'Stopped';
  vi.mocked(runBounded).mockImplementation(async (_executable, argv, options) => {
    if (argv[0] === 'create') {
      const instance = join(root, 'lima', identity.instanceName);
      await mkdir(instance);
      await writeFile(join(instance, 'lima.yaml'), await readFile(join(root, 'computer.yaml')));
    }
    if (argv[0] === 'start') phase = 'Running';
    if (argv[0] === 'stop') phase = 'Stopped';
    if (options.input) return { exitCode: 0, stderr: '', stdout: 'preserved\n' };
    if (argv.includes('/usr/local/sbin/dorkos-computer-credentials'))
      return {
        exitCode: 0,
        stderr: '',
        stdout: JSON.stringify({
          desktopPassword: 'd'.repeat(64),
          opencodePassword: 'e'.repeat(64),
        }),
      };
    return {
      exitCode: 0,
      stderr: '',
      stdout:
        argv[0] === 'list'
          ? JSON.stringify({
              name: identity.instanceName,
              dir: join(root, 'lima', identity.instanceName),
              status: phase,
            })
          : '',
    };
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

describe('managed persistent computer', () => {
  it('recovers a running legacy guest through Stop and Start before accepting chats', async () => {
    await new LimaComputerBackend({ storageRoot: root }).create(identity, 1);
    const record = join(root, 'owner.json');
    const owner = JSON.parse(await readFile(record, 'utf8'));
    delete owner.chatEnvironmentVersion;
    await writeFile(record, JSON.stringify(owner));
    const store = new ComputerStore(root);
    await store.write({ id: identity.id, generation: 1, phase: 'ready' }, 'create-observed');

    const backend = new LimaComputerBackend({ storageRoot: root });
    const service = new ComputerService({
      root,
      backend,
      enabled: () => true,
      supported: true,
      interruptTurns: async () => {},
      createSession: async (cwd) => ({ id: 'fixture-chat', cwd, runtime: 'computer-local' }),
    });
    vi.stubGlobal('fetch', async () => Response.json({ healthy: true, ready: true }));
    vi.mocked(runBounded).mockClear();
    await expect(service.start()).rejects.toMatchObject({ code: 'cleanup-uncertain' });
    expect(await service.status()).toMatchObject({ phase: 'uncertain', ready: false });
    await expect(service.session()).rejects.toMatchObject({ code: 'not-ready' });
    await expect(backend.endpoints(identity)).rejects.toThrow('not ready');
    await expect(backend.exec(identity, { argv: ['true'] })).rejects.toThrow('not running');
    expect(vi.mocked(runBounded).mock.calls.every(([, argv]) => argv[0] === 'list')).toBe(true);

    expect(await service.stop()).toMatchObject({ phase: 'stopped', generation: 2 });
    expect(await service.start()).toMatchObject({ phase: 'starting', generation: 3 });
    await vi.waitFor(() => expect(service.acceptingWork()).toBe(true));
    await expect(service.session()).resolves.toHaveProperty('id', 'fixture-chat');
    const reopened = new LimaComputerBackend({ storageRoot: root });
    expect(await reopened.status(identity)).toEqual({ phase: 'running', generation: 3 });
    expect(vi.mocked(runBounded).mock.calls.some(([, argv]) => argv[0] === 'create')).toBe(false);

    // Stop arrives while Start is still checking the retained generation.
    const run = vi.mocked(runBounded).getMockImplementation()!;
    let stopped: ReturnType<ComputerService['stop']> | undefined;
    vi.mocked(runBounded)
      .mockClear()
      .mockImplementationOnce(async (...args) => {
        expect(args[1][0]).toBe('list');
        stopped = service.stop();
        await new Promise<void>((resolve) => setImmediate(resolve));
        return run(...args);
      });
    await expect(service.start()).rejects.toMatchObject({ code: 'not-ready' });
    await expect(stopped).resolves.toMatchObject({ phase: 'stopped', generation: 4 });
    expect((await service.status()).phase).toBe('stopped');
    expect(vi.mocked(runBounded).mock.calls.some(([, argv]) => argv[0] === 'start')).toBe(false);
  });

  it('revokes a previous successful install when refreshing the hook fails', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    await backend.create(identity, 1);
    const original = vi.mocked(runBounded).getMockImplementation()!;
    vi.mocked(runBounded).mockImplementation(async (executable, argv, options) => {
      if (argv.some((arg) => arg.includes('DORKOS_OPENCODE_HOOK')))
        return { exitCode: 1, stderr: 'Fixture install failure', stdout: '' };
      return original(executable, argv, options);
    });
    expect(await backend.start(identity, 2)).toEqual({ phase: 'uncertain', generation: 2 });
    const reopened = new LimaComputerBackend({ storageRoot: root });
    expect(await reopened.status(identity)).toEqual({ phase: 'uncertain', generation: 2 });
    await expect(reopened.endpoints(identity)).rejects.toThrow('not ready');
  });

  it('prepares dependencies before the guest hook on retained starts', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    await backend.create(identity, 1);
    const configPath = join(root, 'lima/computer/lima.yaml');
    const config = await readFile(configPath, 'utf8');
    await backend.stop(identity, 2);
    vi.mocked(runBounded).mockClear();
    expect(await backend.start(identity, 3)).toEqual({ phase: 'running', generation: 3 });
    expect(await readFile(configPath, 'utf8')).toBe(config);
    const calls = vi.mocked(runBounded).mock.calls;
    const commands = calls.map(([, argv]) => argv);
    const seedIndex = calls.findIndex(([, , options]) => options.input !== undefined);
    const stopIndex = commands.findIndex(
      (argv) => argv.includes('/usr/bin/systemctl') && argv.includes('stop')
    );
    const setup = commands.filter((argv) =>
      argv.some((argument) => argument.includes('DORKOS_OPENCODE_HOOK'))
    );
    expect(stopIndex).toBeGreaterThanOrEqual(0);
    expect(seedIndex).toBeGreaterThan(stopIndex);
    expect(commands.indexOf(setup[0]!)).toBeGreaterThan(seedIndex);
    expect(calls[seedIndex]?.[1]).toEqual(
      expect.arrayContaining(['-u', 'agent', '--', '/usr/bin/python3'])
    );
    expect(setup).toHaveLength(1);
    expect(setup[0]?.slice(0, -1)).toEqual([
      'shell',
      '--workdir',
      '/home/lima-admin',
      'computer',
      'sudo',
      '-n',
      '/bin/bash',
      '-c',
    ]);
  });
  it('withholds readiness and retries an interrupted dependency transfer after restart', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    const original = vi.mocked(runBounded).getMockImplementation()!;
    vi.mocked(runBounded).mockImplementation(async (executable, argv, options) => {
      if (options.input) throw new Error('Fixture upload failure');
      return original(executable, argv, options);
    });

    expect(await backend.create(identity, 1)).toEqual({ phase: 'uncertain', generation: 1 });
    expect(await backend.status(identity)).toEqual({ phase: 'uncertain', generation: 1 });
    await expect(backend.endpoints(identity)).rejects.toThrow('not ready');
    const commands = vi.mocked(runBounded).mock.calls.map(([, argv]) => argv);
    expect(
      commands.some((argv) => argv.includes('/usr/bin/systemctl') && argv.includes('start'))
    ).toBe(true);
    expect(commands.some((argv) => argv.some((arg) => arg.includes('DORKOS_OPENCODE_HOOK')))).toBe(
      false
    );

    const recovered = new LimaComputerBackend({ storageRoot: root });
    expect(await recovered.create(identity, 2)).toEqual({ phase: 'uncertain', generation: 2 });
    expect(await recovered.stop(identity, 3)).toEqual({ phase: 'stopped', generation: 3 });
    vi.mocked(runBounded).mockClear();
    vi.mocked(runBounded).mockImplementation(original);
    expect(await recovered.start(identity, 4)).toEqual({ phase: 'running', generation: 4 });
    expect(vi.mocked(runBounded).mock.calls.some(([, , options]) => options.input)).toBe(true);
    expect(await recovered.status(identity)).toEqual({ phase: 'running', generation: 4 });
    await expect(recovered.endpoints(identity)).resolves.toHaveProperty('opencodeUrl');
  });
  it('does not restart the service in a guest that changed during preparation', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    const original = vi.mocked(runBounded).getMockImplementation()!;
    vi.mocked(runBounded).mockImplementation(async (executable, argv, options) => {
      if (options.input) {
        await writeFile(join(root, 'lima/computer/lima.yaml'), 'changed fixture configuration');
        throw new Error('Fixture upload failure');
      }
      return original(executable, argv, options);
    });

    expect(await backend.create(identity, 1)).toEqual({ phase: 'uncertain', generation: 1 });
    const commands = vi.mocked(runBounded).mock.calls.map(([, argv]) => argv);
    expect(
      commands.some((argv) => argv.includes('/usr/bin/systemctl') && argv.includes('start'))
    ).toBe(false);
    expect(commands.some((argv) => argv.some((arg) => arg.includes('DORKOS_OPENCODE_HOOK')))).toBe(
      false
    );
  });
  it('powers off an exactly owned guest after graceful shutdown loses SSH', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    await backend.create(identity, 1);
    const original = vi.mocked(runBounded).getMockImplementation()!;
    vi.mocked(runBounded).mockImplementation(async (executable, argv, options) => {
      if (argv[0] === 'stop' && !argv.includes('--force')) throw new Error('SSH deadline');
      return original(executable, argv, options);
    });
    expect(await backend.stop(identity, 2)).toEqual({ phase: 'stopped', generation: 2 });
    expect(vi.mocked(runBounded).mock.calls.some(([, argv]) => argv.includes('--force'))).toBe(
      true
    );
  });
  it('refuses power-off when configuration changes during graceful shutdown', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    await backend.create(identity, 1);
    const original = vi.mocked(runBounded).getMockImplementation()!;
    vi.mocked(runBounded).mockImplementation(async (executable, argv, options) => {
      if (argv[0] === 'stop') {
        await writeFile(join(root, 'lima/computer/lima.yaml'), 'foreign configuration');
        throw new Error('SSH deadline');
      }
      return original(executable, argv, options);
    });
    expect(await backend.stop(identity, 2)).toEqual({ phase: 'uncertain', generation: 2 });
    expect(vi.mocked(runBounded).mock.calls.some(([, argv]) => argv.includes('--force'))).toBe(
      false
    );
  });
  it('refuses storage exceeding the host socket limit before provisioning', () => {
    expect(() => new LimaComputerBackend({ storageRoot: '/Users/' + 'x'.repeat(104) })).toThrow(
      'socket limit'
    );
  });
  it('retains the disk and credentials across stop and backend restart', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    expect(await backend.create(identity, 1)).toEqual({ phase: 'running', generation: 1 });
    vi.mocked(runBounded).mockClear();
    await backend.start(identity, 2);
    expect(vi.mocked(runBounded).mock.calls.some(([, , options]) => options.input)).toBe(false);
    const endpoints = await backend.endpoints(identity);
    const disk = join(root, 'lima', identity.instanceName, 'diffdisk');
    await writeFile(disk, 'persistent project');
    expect(await backend.stop(identity, 3)).toEqual({ phase: 'stopped', generation: 3 });
    const restarted = new LimaComputerBackend({ storageRoot: root });
    await restarted.start(identity, 4);
    expect(await restarted.endpoints(identity)).toEqual(endpoints);
    expect(await readFile(disk, 'utf8')).toBe('persistent project');
  });
  it('rejects stale operations and foreign identities before subprocess admission', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    await backend.create(identity, 1);
    await expect(backend.start(identity, 1)).rejects.toThrow('Stale');
    await expect(backend.start({ ...identity, instanceName: 'default' }, 2)).rejects.toThrow(
      'Foreign'
    );
    expect(vi.mocked(runBounded).mock.calls.some(([, argv]) => argv.includes('default'))).toBe(
      false
    );
  });
  it('refuses changed ownership configuration without deleting anything', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    await backend.create(identity, 1);
    await writeFile(join(root, 'lima', identity.instanceName, 'lima.yaml'), 'mounts: ["~"]');
    vi.mocked(runBounded).mockClear();
    expect((await backend.stop(identity, 2)).phase).toBe('uncertain');
    expect((await backend.start(identity, 2)).phase).toBe('uncertain');
    expect(vi.mocked(runBounded).mock.calls.every(([, argv]) => argv[0] === 'list')).toBe(true);
    expect(await readFile(join(root, 'lima', identity.instanceName, 'lima.yaml'), 'utf8')).toBe(
      'mounts: ["~"]'
    );
  });
  it('distinguishes failure before ownership from an unknown existing instance', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    vi.mocked(installArtifact).mockRejectedValueOnce(new Error('download unavailable'));
    await expect(backend.create(identity, 1)).rejects.toThrow('download unavailable');
    expect(await backend.status(identity)).toEqual({ phase: 'missing', generation: 0 });
    await mkdir(join(root, 'lima', identity.instanceName), { recursive: true });
    expect(await backend.status(identity)).toEqual({ phase: 'uncertain', generation: 0 });
    expect(runBounded).not.toHaveBeenCalled();
  });

  it('retains unknown existing instances and never creates replacements', async () => {
    await mkdir(join(root, 'lima', identity.instanceName), { recursive: true });
    const backend = new LimaComputerBackend({ storageRoot: root });
    expect((await backend.create(identity, 1)).phase).toBe('uncertain');
    expect(vi.mocked(runBounded).mock.calls.some(([, argv]) => argv[0] === 'create')).toBe(false);
  });
  it('uses exact Lima home, minimal host environment and non-root argv execution', async () => {
    const backend = new LimaComputerBackend({ storageRoot: root });
    await backend.create(identity, 1);
    await backend.start(identity, 2);
    await backend.exec(identity, {
      argv: ['/bin/echo', '$(touch /host)'],
      cwd: '/home/agent/project',
    });
    const call = vi
      .mocked(runBounded)
      .mock.calls.find(([, argv]) => argv[0] === 'shell' && argv.includes('-C'));
    expect(call?.[1]).toContain('$(touch /host)');
    expect(call?.[1]).toEqual(
      expect.arrayContaining(['sudo', '-n', '-u', 'agent', '-i', '-C', '/home/agent/project'])
    );
    expect(call?.[2].env.LIMA_HOME).toBe(join(root, 'lima'));
    expect(call?.[2].env.SSH_AUTH_SOCK).toBeUndefined();
    expect(call?.[2].env.ANTHROPIC_API_KEY).toBeUndefined();
  });
  it('rejects a symlink storage ancestor', async () => {
    await mkdir(join(root, 'outside'));
    await symlink(join(root, 'outside'), join(root, 'link'));
    await expect(privateDirectory(join(root, 'link', 'computer'))).rejects.toThrow('Unsafe');
  });
});
