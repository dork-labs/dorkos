import path from 'node:path';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prepareOpenCodeConfigDeps } from '../providers/config-deps.js';
import { OPENCODE_PACKAGE_VERSION } from '../providers/provision.js';

// The npm process is the one edge mocked: never run a real install in a test.
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

const PLUGIN = '@opencode-ai/plugin';

/** A fake npm process that exits with `code` on the next turn. */
class FakeNpm extends EventEmitter {
  kill = vi.fn();
}

let root: string;
let home: string;
let binary: string;
let exitCode: number;

const sidecarEnv = (extra: Record<string, string> = {}) => ({
  HOME: home,
  USERPROFILE: home,
  ...extra,
});
const globalDir = () => path.join(home, '.config', 'opencode');
const cwds = () => vi.mocked(spawn).mock.calls.map((call) => (call[2] as { cwd?: string }).cwd);

async function writeLockNamingPlugin(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: { '': { dependencies: { [PLUGIN]: '1.19.3' } } },
    })
  );
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'opencode-config-deps-'));
  home = path.join(root, 'home');
  await mkdir(home);
  vi.stubEnv('DORK_HOME', path.join(root, 'dork'));
  binary = path.join(root, 'dork', 'runtimes', 'opencode', 'node_modules', '.bin', 'opencode');
  await mkdir(path.dirname(binary), { recursive: true });
  await writeFile(binary, '');
  exitCode = 0;
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation(() => {
    const child = new FakeNpm();
    setImmediate(() => child.emit('exit', exitCode));
    return child as never;
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('prepareOpenCodeConfigDeps', () => {
  it("runs OpenCode's plugin install in a config folder whose lock lacks it", async () => {
    await prepareOpenCodeConfigDeps(sidecarEnv(), binary);

    expect(spawn).toHaveBeenCalledTimes(1);
    const [, args, options] = vi.mocked(spawn).mock.calls[0]!;
    expect(args).toEqual([
      'install',
      '--prefix',
      globalDir(),
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
      '--fetch-retries=0',
      `${PLUGIN}@${OPENCODE_PACKAGE_VERSION}`,
    ]);
    expect(options).toMatchObject({ cwd: globalDir() });
    // `~/.opencode` is read only when it exists, so it is never created.
    expect(existsSync(path.join(home, '.opencode'))).toBe(false);
  });

  it('does nothing in a folder whose lock already names the plugin', async () => {
    await writeLockNamingPlugin(globalDir());

    await prepareOpenCodeConfigDeps(sidecarEnv(), binary);

    expect(spawn).not.toHaveBeenCalled();
  });

  it("does nothing for an OpenCode outside DorkOS's provisioned folder", async () => {
    const ownInstall = path.join(root, 'own-install', 'opencode');
    await mkdir(path.dirname(ownInstall));
    await writeFile(ownInstall, '');

    await prepareOpenCodeConfigDeps(sidecarEnv(), ownInstall);

    expect(spawn).not.toHaveBeenCalled();
    expect(existsSync(path.join(home, '.config'))).toBe(false);
  });

  it('deletes nothing and does not throw when npm fails', async () => {
    exitCode = 1;
    const dir = globalDir();
    await mkdir(path.join(dir, 'node_modules', 'made-up-dep'), { recursive: true });
    await writeFile(path.join(dir, 'package.json'), '{"dependencies":{"made-up-dep":"1.0.0"}}');

    await expect(prepareOpenCodeConfigDeps(sidecarEnv(), binary)).resolves.toBeUndefined();

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(existsSync(path.join(dir, 'package.json'))).toBe(true);
    expect(existsSync(path.join(dir, 'node_modules', 'made-up-dep'))).toBe(true);
  });

  it('skips a config folder it cannot write', async () => {
    await writeLockNamingPlugin(globalDir());
    const readOnly = path.join(root, 'read-only-config');
    await mkdir(readOnly);
    await chmod(readOnly, 0o555);
    try {
      await prepareOpenCodeConfigDeps(sidecarEnv({ OPENCODE_CONFIG_DIR: readOnly }), binary);
    } finally {
      await chmod(readOnly, 0o755);
    }

    expect(cwds()).toEqual([]);
  });
});
