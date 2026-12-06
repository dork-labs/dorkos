import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { resolveWindowsNpm } from '../windows-npm.js';
import { createNpmProvisioner, honestInstallError } from '../provision-npm.js';

// MOCK the spawned installer — never run a real npm install in CI. Each
// runtime's own provision test covers its package, folder and environment.
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:fs/promises', async () => {
  const { provisionFiles } = await import('./provision-files.fixture.js');
  return provisionFiles();
});

/** A fake npm child process the test drives (stdout/stderr streams + exit/error). */
class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
}

let child: FakeChild;
let installed: string | null;
const provision = createNpmProvisioner({
  runtime: 'codex',
  label: 'Example',
  logTag: '[Example]',
  dir: () => '/dork-home-test/runtimes/example',
  spec: () => 'example@1.0.0',
  installedBinary: () => installed,
});

/** Flush microtasks so the awaited mkdir resolves and listeners attach before we emit. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('createNpmProvisioner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    child = new FakeChild();
    vi.mocked(spawn).mockReturnValue(child as never);
    installed = '/dork-home-test/runtimes/example/node_modules/.bin/example';
  });

  it('de-dupes concurrent calls: a second install piggybacks instead of racing a second npm install', async () => {
    // Two provision calls arrive before the first settles (double-click, two tabs).
    const firstP = provision();
    const secondP = provision();
    await flush();

    // Only ONE npm install spawned; the second call piggybacked on the first, so
    // its failure cleanup (rm -rf) can never race the other's in-flight files.
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1);
    child.emit('exit', 0);

    const [first, second] = await Promise.all([firstP, secondP]);
    expect(first).toEqual({ ok: true, binaryPath: installed });
    expect(second).toEqual(first);
    expect(rm).not.toHaveBeenCalled();
  });

  it('cleans up and returns an honest error when the installer exits non-zero', async () => {
    const resultP = provision();
    await flush();
    child.stderr.emit('data', Buffer.from('npm ERR! network timeout'));
    child.emit('exit', 1);
    const result = await resultP;

    expect(result).toEqual({
      ok: false,
      error:
        'Could not install Example (npm ERR! network timeout). Check your network and try again.',
    });
    // The partial tree is removed so no binary is left resolvable.
    expect(rm).toHaveBeenCalledWith('/dork-home-test/runtimes/example', {
      recursive: true,
      force: true,
    });
  });

  it('treats an exit-0 with no resolvable binary as a failure and cleans up', async () => {
    installed = null; // installer "succeeded" but left nothing usable

    const resultP = provision();
    await flush();
    child.emit('exit', 0);
    const result = await resultP;

    expect(result.ok).toBe(false);
    expect(result.error).toContain('Could not install Example');
    expect(rm).toHaveBeenCalled();
  });

  it('cleans up and returns an honest error when the installer fails to spawn', async () => {
    const resultP = provision();
    await flush();
    child.emit('error', new Error('spawn npm ENOENT'));
    const result = await resultP;

    expect(result.ok).toBe(false);
    expect(result.error).toContain('Could not install Example (spawn npm ENOENT)');
    expect(rm).toHaveBeenCalled();
  });

  it('passes npm its installation arguments directly under the paired Windows Node', async ({
    onTestFinished,
  }) => {
    const home = path.resolve('Example Node');
    const node = path.join(home, 'node.exe');
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    const executable = vi.spyOn(process, 'execPath', 'get').mockReturnValue(node);
    onTestFinished(() => {
      executable.mockRestore();
      platform.mockRestore();
    });
    const result = provision();
    await flush();
    child.emit('exit', 0);

    await expect(result).resolves.toEqual({ ok: true, binaryPath: installed });
    expect(spawn).toHaveBeenCalledWith(
      node,
      [
        path.join(home, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
        'install',
        '--prefix',
        '/dork-home-test/runtimes/example',
        '--no-audit',
        '--no-fund',
        '--loglevel=error',
        'example@1.0.0',
      ],
      { env: expect.any(Object), stdio: ['ignore', 'pipe', 'pipe'] }
    );
  });

  it('asks for Node and npm without touching a managed install when Windows has no pair', async ({
    onTestFinished,
  }) => {
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    const executable = vi
      .spyOn(process, 'execPath', 'get')
      .mockReturnValue(path.resolve('Desktop.exe'));
    vi.stubEnv('PATH', '');
    onTestFinished(() => {
      vi.unstubAllEnvs();
      executable.mockRestore();
      platform.mockRestore();
    });

    await expect(provision()).resolves.toEqual({
      ok: false,
      error: 'Install Node.js with npm, then try again.',
    });
    expect(spawn).not.toHaveBeenCalled();
    expect(mkdir).not.toHaveBeenCalled();
    expect(rm).not.toHaveBeenCalled();
  });

  it('finishes discovery even when a Windows installation cannot be read', async () => {
    vi.mocked(realpath).mockImplementationOnce(() => new Promise<never>(() => {}));
    await expect(resolveWindowsNpm(path.resolve('node.exe'), {}, 10)).resolves.toBeNull();
  });

  it('cleans the managed directory and reports a synchronous launch failure before retrying', async () => {
    const progress = vi.fn();
    vi.mocked(spawn).mockImplementationOnce(() => {
      throw new Error('spawn EINVAL');
    });

    await expect(provision(progress)).resolves.toEqual({
      ok: false,
      error: 'Could not install Example (spawn EINVAL). Check your network and try again.',
    });
    expect(rm).toHaveBeenCalledWith('/dork-home-test/runtimes/example', {
      recursive: true,
      force: true,
    });
    expect(progress).toHaveBeenLastCalledWith({ stage: 'error', message: 'spawn EINVAL' });

    const retry = provision();
    await flush();
    child.emit('exit', 0);
    await expect(retry).resolves.toEqual({ ok: true, binaryPath: installed });
  });

  it('aborts before spawning when the scoped directory cannot be created', async () => {
    vi.mocked(mkdir).mockRejectedValueOnce(new Error('EACCES'));

    const result = await provision();

    expect(result.ok).toBe(false);
    expect(result.error).toContain('Could not install Example');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('condenses an installer failure to its first non-blank line, or none', () => {
    expect(honestInstallError('Ollama', '\n  Error: no brew\nat stack')).toBe(
      'Could not install Ollama (Error: no brew). Check your network and try again.'
    );
    expect(honestInstallError('Ollama', undefined)).toBe(
      'Could not install Ollama. Check your network and try again.'
    );
  });
});
