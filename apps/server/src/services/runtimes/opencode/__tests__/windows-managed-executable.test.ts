import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initConfigManager } from '../../../core/config-manager.js';
import { openCodeCreditsFingerprint } from '../credits-sidecar.js';
import {
  checkOpenCodeDependencies,
  resolveOpenCodeBinaryPath,
  resolveOpenCodeExecutable,
} from '../providers/check-dependencies.js';
import {
  OPENCODE_PACKAGE_VERSION,
  resolveOpenCodeProvisionDir,
  resolveProvisionedOpenCodePackageJsonPath,
} from '../providers/provision.js';
import { OpenCodeServerManager } from '../server-manager.js';
import type { SidecarSpawnPort } from '../sidecar-custody.js';

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: vi.fn(),
  spawn: vi.fn(),
}));

const nativePlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
const nativeArch = Object.getOwnPropertyDescriptor(process, 'arch')!;
let home: string;
let config: ReturnType<typeof initConfigManager>;
let binary: string;
let shim: string;
let onPath: string;

const planSidecar = async () => ({
  mode: 'credits' as const,
  fingerprint: openCodeCreditsFingerprint([]),
  models: [],
});

function packageManifest(bin: string) {
  return {
    name: 'opencode-ai',
    version: OPENCODE_PACKAGE_VERSION,
    bin: { opencode: bin },
  };
}

function writeManifest(entry: string) {
  writeFileSync(
    resolveProvisionedOpenCodePackageJsonPath(),
    JSON.stringify(packageManifest(entry))
  );
}

function prepareLayout(arch: 'arm64' | 'x64', entry = 'bin/opencode.exe') {
  Object.defineProperty(process, 'arch', { ...nativeArch, value: arch });
  writeManifest(entry);
  // Only the headers needed to recognize the fixture. These bytes are never executed.
  const optionalSize = 240;
  const pe = Buffer.alloc(64 + 24 + optionalSize + 40);
  pe.write('MZ');
  pe.writeUInt32LE(64, 60);
  pe.write('PE\0\0', 64);
  pe.writeUInt16LE(arch === 'x64' ? 0x8664 : 0xaa64, 68);
  pe.writeUInt16LE(1, 70);
  pe.writeUInt16LE(optionalSize, 84);
  pe.writeUInt16LE(0x0002, 86);
  pe.writeUInt16LE(0x020b, 88);
  writeFileSync(binary, pe);
}

beforeEach(() => {
  vi.resetAllMocks();
  home = realpathSync(mkdtempSync(path.join(tmpdir(), 'managed-windows-opencode-')));
  vi.stubEnv('DORK_HOME', home);
  config = initConfigManager(home);
  Object.defineProperty(process, 'platform', { ...nativePlatform, value: 'win32' });
  const modules = path.join(resolveOpenCodeProvisionDir(), 'node_modules');
  binary = path.join(modules, 'opencode-ai', 'bin', 'opencode.exe');
  shim = path.join(modules, '.bin', 'opencode.cmd');
  onPath = path.join(home, 'path-opencode.exe');
  mkdirSync(path.dirname(binary), { recursive: true });
  mkdirSync(path.dirname(shim), { recursive: true });
  writeFileSync(shim, 'fixture shim');
  writeFileSync(onPath, 'fixture PATH program');
  vi.mocked(execFile).mockImplementation(((
    _file: string,
    args: readonly string[],
    _opts: unknown,
    done: (error: Error | null, stdout: string, stderr: string) => void
  ) => {
    if (args[0] === 'opencode') done(null, `${onPath}\n`, '');
    else if (args[0] === '--version') done(null, '1.17.13\n', '');
    else done(null, '1 credential\n', '');
  }) as typeof execFile);
});

afterEach(() => {
  Object.defineProperty(process, 'platform', nativePlatform);
  Object.defineProperty(process, 'arch', nativeArch);
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

it('hands the managed x64 executable to readiness probes and the ordinary sidecar launcher', async () => {
  prepareLayout('x64', './bin/opencode.exe');
  const [cli, auth] = await checkOpenCodeDependencies();
  expect(cli).toMatchObject({ status: 'satisfied', version: '1.17.13' });
  expect(cli.requiredVersion).toBeUndefined();
  expect(auth.status).toBe('satisfied');
  expect(vi.mocked(execFile).mock.calls.map(([file, args]) => [file, args])).toEqual([
    [binary, ['--version']],
    [binary, ['auth', 'list']],
  ]);

  const stop = new Error('Stop at the process boundary');
  vi.mocked(spawn).mockImplementation(() => {
    throw stop;
  });
  const manager = new OpenCodeServerManager({
    runsOnCredits: () => true,
    planSidecar,
  });
  try {
    await expect(manager.getClient(home)).rejects.toBe(stop);
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      binary,
      ['serve', '--hostname=127.0.0.1', '--port=0'],
      expect.objectContaining({ detached: false })
    );
  } finally {
    await manager.shutdown();
  }
});

it('binds a managed-only port to the selected source, even if the setting changes during planning', async () => {
  prepareLayout('x64');
  const stopAndJoin = vi.fn(async () => ({ kind: 'cleaned-owned' as const }));
  const start = vi.fn<SidecarSpawnPort['start']>().mockResolvedValue({
    pid: 731,
    spawn: Promise.resolve({ kind: 'spawned', pid: 731 }),
    exit: new Promise(() => {}),
    close: new Promise(() => {}),
    stdout: {
      read: vi
        .fn()
        .mockResolvedValueOnce({
          kind: 'bytes',
          frame: new TextEncoder().encode('opencode server listening on http://127.0.0.1:4096\n'),
        })
        .mockResolvedValue({ kind: 'eof' }),
    },
    stopAndJoin,
  });
  const direct = new Error('Stop at direct spawn');
  vi.mocked(spawn).mockImplementation(() => {
    throw direct;
  });
  const manager = new OpenCodeServerManager({
    custody: { managedOnly: true, start },
    runsOnCredits: () => true,
    planSidecar: vi.fn(planSidecar).mockImplementationOnce(async () => {
      config.setDot('runtimes.opencode.binaryPath', binary);
      return planSidecar();
    }),
  });
  try {
    await manager.getClient(home);
    expect(start.mock.calls[0]?.[0].executable).toBe(binary);
    expect(spawn).not.toHaveBeenCalled();
    await manager.recycle();
    expect(stopAndJoin).toHaveBeenCalledExactlyOnceWith('recycle', expect.any(Number));
    await expect(manager.getClient(home)).rejects.toBe(direct);
    expect(vi.mocked(spawn).mock.calls[0]?.[0]).toBe(binary);
    config.setDot('runtimes.opencode.binaryPath', path.join(home, 'absent.exe'));
    await expect(manager.getClient(home)).rejects.toThrow('OpenCode CLI not found');
    expect(execFile).not.toHaveBeenCalled();
    expect(spawn).toHaveBeenCalledTimes(1);
    config.setDot('runtimes.opencode.binaryPath', null);
    rmSync(shim);
    await expect(manager.getClient(home)).rejects.toBe(direct);
    expect(vi.mocked(spawn).mock.calls[1]?.[0]).toBe(onPath);
    expect(start).toHaveBeenCalledTimes(1);
  } finally {
    await manager.shutdown();
  }
});

it.each(['shutdown', 'recycle'] as const)('cancels a pending selection on %s', async (retire) => {
  prepareLayout('x64');
  const start = vi.fn<SidecarSpawnPort['start']>();
  const manager = new OpenCodeServerManager({
    custody: { managedOnly: true, start },
    runsOnCredits: () => true,
    planSidecar,
  });
  try {
    const pending = expect(manager.getClient(home)).rejects.toThrow('startup was cancelled');
    await manager[retire]();
    await pending;
    expect(start).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    await manager.shutdown();
  }
});

it('selects the ARM64 copy and preserves precedence for a configured binary', async () => {
  prepareLayout('arm64');
  await expect(resolveOpenCodeBinaryPath()).resolves.toBe(binary);
  await expect(resolveOpenCodeExecutable()).resolves.toEqual({ path: binary, source: 'managed' });
  config.setDot('runtimes.opencode.binaryPath', binary);
  await expect(resolveOpenCodeExecutable()).resolves.toEqual({
    path: binary,
    source: 'configured',
  });
  const configured = path.join(home, 'configured.exe');
  config.setDot('runtimes.opencode.binaryPath', configured);
  await expect(resolveOpenCodeBinaryPath()).resolves.toBeNull();
  writeFileSync(configured, 'fixture configured program');
  await expect(resolveOpenCodeBinaryPath()).resolves.toBe(configured);
  expect(execFile).not.toHaveBeenCalled();
});

it('reinstalls the pinned wrapper before selecting the refreshed native executable', async () => {
  prepareLayout('x64');
  const entry = 'bin/opencode.exe';
  writeFileSync(
    resolveProvisionedOpenCodePackageJsonPath(),
    JSON.stringify({ ...packageManifest(entry), version: '1.17.13' })
  );
  const node = path.join(home, 'node.exe');
  const npm = path.join(home, 'node_modules', 'npm', 'bin', 'npm-cli.js');
  mkdirSync(path.dirname(npm), { recursive: true });
  writeFileSync(node, 'fixture Node program');
  writeFileSync(npm, 'fixture npm CLI');
  const nativeExecPath = Object.getOwnPropertyDescriptor(process, 'execPath')!;
  Object.defineProperty(process, 'execPath', { ...nativeExecPath, value: node });
  vi.mocked(spawn).mockImplementation(() => {
    const child = new EventEmitter();
    queueMicrotask(() => {
      writeManifest(entry);
      child.emit('exit', 0);
    });
    return child as ChildProcess;
  });
  try {
    await expect(resolveOpenCodeBinaryPath()).resolves.toBe(binary);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(spawn).mock.calls[0]?.[1]).toContain(
      `opencode-ai@${OPENCODE_PACKAGE_VERSION}`
    );
    expect(execFile).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, 'execPath', nativeExecPath);
  }
});

it('uses PATH for a managed executable truncated after its PE32+ magic', async () => {
  prepareLayout('x64');
  truncateSync(binary, 90);
  await expect(resolveOpenCodeExecutable()).resolves.toEqual({ path: onPath, source: 'path' });
  expect(spawn).not.toHaveBeenCalled();
});

it.each(['missing shim', 'missing executable', 'wrong manifest entry', 'wrong architecture'])(
  'uses PATH when the managed layout has %s',
  async (problem) => {
    prepareLayout('x64');
    if (problem === 'missing shim') rmSync(shim);
    if (problem === 'missing executable') rmSync(binary);
    if (problem === 'wrong manifest entry') writeManifest('bin/other.exe');
    if (problem === 'wrong architecture')
      Object.defineProperty(process, 'arch', { ...nativeArch, value: 'arm64' });
    await expect(resolveOpenCodeBinaryPath()).resolves.toBe(onPath);
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      'where',
      ['opencode'],
      expect.any(Object),
      expect.any(Function)
    );
    expect(spawn).not.toHaveBeenCalled();
  }
);
