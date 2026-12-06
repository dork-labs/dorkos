import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { RuntimeProvisionProgress } from '@dorkos/shared/transport';
import { logger } from '../../../../lib/logger.js';
import {
  OPENCODE_PACKAGE_VERSION,
  ensureProvisionedOpenCodeVersion,
  provisionOpenCode,
  resolveProvisionedOpenCodePath,
} from '../providers/provision.js';

// MOCK the spawned installer — never run a real npm install in CI.
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:fs', () => ({ existsSync: vi.fn(), readFileSync: vi.fn() }));
vi.mock('node:fs/promises', async () => {
  const { provisionFiles } =
    await import('../../shared/program/__tests__/provision-files.fixture.js');
  return provisionFiles();
});
vi.mock('../../../../lib/dork-home.js', () => ({ resolveDorkHome: () => '/dork-home-test' }));
vi.mock('../../../../lib/logger.js', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
  logError: vi.fn(() => ({ error: '' })),
}));

/** A fake npm child process the test drives (stdout/stderr streams + exit/error). */
class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
}

let child: FakeChild;
function armSpawn(): void {
  child = new FakeChild();
  vi.mocked(spawn).mockReturnValue(child as never);
}

/** Flush microtasks so the awaited mkdir resolves and listeners attach before we emit. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

const nativePlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeEach(() => {
  // These mock files represent the POSIX npm layout. The Windows tests use the
  // real managed file layout with the process boundary scripted.
  Object.defineProperty(process, 'platform', { ...nativePlatform, value: 'linux' });
});
afterEach(() => {
  Object.defineProperty(process, 'platform', nativePlatform);
});

describe('provisionOpenCode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    armSpawn();
    vi.stubEnv('MCP_API_KEY', 'synthetic-server');
    vi.stubEnv('NANGO_ENCRYPTION_KEY', 'synthetic-encryption');
    vi.stubEnv('ANTHROPIC_API_KEY', 'synthetic-model');
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-model');
    vi.stubEnv('DO_NOT_TRACK', '1');
  });

  afterEach(() => {
    try {
      for (const call of vi.mocked(spawn).mock.calls) {
        const options = call[2] as { env?: NodeJS.ProcessEnv };
        expect(options.env).toBeDefined();
        expect(options.env).toHaveProperty('DO_NOT_TRACK', '1');
        for (const name of [
          'MCP_API_KEY',
          'NANGO_ENCRYPTION_KEY',
          'ANTHROPIC_API_KEY',
          'OPENAI_API_KEY',
        ])
          expect(options.env).not.toHaveProperty(name);
        expect(JSON.stringify(call[1])).not.toContain('synthetic-');
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('installs successfully and resolves the provisioned binary (OpenCode flips to Ready)', async () => {
    vi.mocked(existsSync).mockReturnValue(true); // the installed binary is present
    const progress: RuntimeProvisionProgress[] = [];

    const resultP = provisionOpenCode((p) => progress.push(p));
    await flush();
    child.stdout.emit('data', Buffer.from('added 1 package'));
    child.emit('exit', 0);
    const result = await resultP;

    expect(result.ok).toBe(true);
    expect(result.binaryPath).toBe(resolveProvisionedOpenCodePath());
    // Installed into a dork-home-scoped location, never os.homedir().
    expect(vi.mocked(spawn).mock.calls[0][1]).toEqual(
      expect.arrayContaining([
        'install',
        '--prefix',
        path.join('/dork-home-test', 'runtimes', 'opencode'),
      ])
    );
    expect(progress.map((p) => p.stage)).toContain('starting');
    expect(progress.map((p) => p.stage)).toContain('done');
    // A successful install is not cleaned up.
    expect(rm).not.toHaveBeenCalled();
  });
});

describe('ensureProvisionedOpenCodeVersion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    armSpawn();
  });

  it('returns null (no re-provision attempted) when nothing is provisioned yet', async () => {
    vi.mocked(existsSync).mockReturnValue(false);

    const result = await ensureProvisionedOpenCodeVersion();

    expect(result).toBeNull();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('reuses the provisioned binary when its version matches the pin — no re-provision', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ version: OPENCODE_PACKAGE_VERSION }));

    const result = await ensureProvisionedOpenCodeVersion();

    expect(result).toBe(resolveProvisionedOpenCodePath());
    expect(spawn).not.toHaveBeenCalled();
  });

  it('re-provisions in place when the installed version has drifted from the pin', async () => {
    vi.mocked(existsSync).mockReturnValue(true); // binary present throughout, including post-install
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ version: '1.17.13' }));

    const resultP = ensureProvisionedOpenCodeVersion();
    await flush();
    child.stdout.emit('data', Buffer.from('added 1 package'));
    child.emit('exit', 0);
    const result = await resultP;

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(spawn).mock.calls[0][1]).toEqual(
      expect.arrayContaining([`opencode-ai@${OPENCODE_PACKAGE_VERSION}`])
    );
    expect(result).toBe(resolveProvisionedOpenCodePath());
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining(
        `provisioned opencode-ai 1.17.13 != pinned ${OPENCODE_PACKAGE_VERSION} — re-provisioning`
      )
    );
  });

  it('treats an unreadable/missing package.json as needing provisioning, without crashing', async () => {
    vi.mocked(existsSync).mockReturnValue(true); // binary present, but its package.json is gone/corrupt
    vi.mocked(readFileSync).mockImplementation(() => {
      throw new Error('ENOENT: no such file or directory');
    });

    const resultP = ensureProvisionedOpenCodeVersion();
    await flush();
    child.emit('exit', 0);

    await expect(resultP).resolves.toBe(resolveProvisionedOpenCodePath());
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('returns null when re-provisioning is attempted but fails', async () => {
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(readFileSync).mockReturnValue(JSON.stringify({ version: '1.17.13' }));

    const resultP = ensureProvisionedOpenCodeVersion();
    await flush();
    child.stderr.emit('data', Buffer.from('npm ERR! network timeout'));
    child.emit('exit', 1);

    await expect(resultP).resolves.toBeNull();
  });
});

// These child-process fixtures use an empty owner inheritance policy.
vi.mock('../../../core/config-manager.js', () => ({ configManager: { get: () => undefined } }));
