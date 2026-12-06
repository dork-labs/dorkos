import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveOpenCodePlatformManifest } from '@dorkos/test-utils/opencode-binary';
import { initConfigManager } from '../../../../core/config-manager.js';
import { resolveOpenCodeBinaryPath } from '../../providers/check-dependencies.js';
import { resolveOpenCodeProvisionDir } from '../../providers/provision.js';
import { OPENCODE_PIN } from '../pinned-opencode.js';
import {
  inspectManagedInstall,
  verifyArchives,
  verifyManagedVersion,
} from './fixtures/windows-managed-install.js';

describe('the installed Windows OpenCode layout', () => {
  it('checks the bytes in each cached npm archive before installation', async ({
    onTestFinished,
  }) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-archive-'));
    onTestFinished(() => fs.rmSync(home, { recursive: true, force: true }));
    const archive = path.join(home, `opencode-ai-${OPENCODE_PIN.version}.tgz`);
    fs.writeFileSync(archive, 'original');
    const pins = {
      'opencode-ai': 'sha512-' + createHash('sha512').update('original').digest('base64'),
    };
    await verifyArchives(home, pins);
    fs.writeFileSync(archive, 'different');
    await expect(verifyArchives(home, pins)).rejects.toThrow('Unexpected archive');
  });

  it('records only a clean version from the exact installed bytes', async ({ onTestFinished }) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-version-'));
    onTestFinished(() => fs.rmSync(home, { recursive: true, force: true }));
    const target = path.join(home, 'opencode.exe');
    fs.writeFileSync(target, 'fixture');
    const expected = createHash('sha256').update('fixture').digest('hex');
    const ok = {
      pid: 123,
      status: 0,
      signal: null,
      stdout: OPENCODE_PIN.version + '\r\n',
      stderr: '',
      output: [],
    };
    const spawn = vi.spyOn(childProcess, 'spawnSync').mockReturnValue(ok);
    onTestFinished(() => spawn.mockRestore());
    const check = () => verifyManagedVersion(target, expected, home);
    expect(await check()).toEqual({
      argument: '--version',
      version: OPENCODE_PIN.version,
      exitCode: 0,
    });
    expect(spawn).toHaveBeenCalledWith(
      target,
      ['--version'],
      expect.objectContaining({
        cwd: home,
        shell: false,
        timeout: 15_000,
        maxBuffer: 1024,
        env: expect.objectContaining({
          HOME: home,
          USERPROFILE: home,
          OPENCODE_DISABLE_AUTOUPDATE: '1',
        }),
      })
    );
    for (const failure of [
      { stdout: 'wrong' },
      { stdout: ok.stdout + 'extra' },
      { status: 1 },
      { status: null, error: new Error('timed out') },
    ]) {
      spawn.mockReturnValueOnce({ ...ok, ...failure });
      await expect(check()).rejects.toThrow();
    }
    spawn.mockImplementationOnce(() => {
      fs.writeFileSync(target, 'changed');
      return ok;
    });
    await expect(check()).rejects.toThrow('SHA-256');
    spawn.mockClear();
    await expect(check()).rejects.toThrow('SHA-256');
    expect(spawn).not.toHaveBeenCalled();
  });

  for (const { key, arch, sha256 } of OPENCODE_PIN.windowsLayout) {
    // A matching Windows installation must supply the package. Other hosts can inspect
    // the exact bytes offline when they have the optional fixture, without running it.
    let manifest: string | undefined;
    try {
      manifest = resolveOpenCodePlatformManifest(key);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw err;
    }
    const required = process.platform === 'win32' && process.arch === arch;
    it.runIf(required || Boolean(manifest))(
      `identifies the copied ${key} binary beside the managed shim`,
      async () => {
        if (!manifest) throw new Error(`Missing required test fixture opencode-${key}`);
        expect(JSON.parse(fs.readFileSync(manifest, 'utf8'))).toMatchObject({
          name: `opencode-${key}`,
          version: OPENCODE_PIN.version,
          os: ['win32'],
          cpu: [arch],
        });
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-layout-'));
        const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
        const architecture = Object.getOwnPropertyDescriptor(process, 'arch')!;
        vi.stubEnv('DORK_HOME', home);
        try {
          const config = initConfigManager(home);
          Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
          Object.defineProperty(process, 'arch', { ...architecture, value: arch });
          const modules = path.join(resolveOpenCodeProvisionDir(), 'node_modules');
          const wrapper = path.join(modules, 'opencode-ai');
          const shim = path.join(modules, '.bin', 'opencode.cmd');
          const target = path.join(wrapper, 'bin', 'opencode.exe');
          fs.mkdirSync(path.dirname(shim), { recursive: true });
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(shim, '');
          fs.writeFileSync(
            path.join(wrapper, 'package.json'),
            JSON.stringify({
              name: 'opencode-ai',
              version: OPENCODE_PIN.version,
              bin: { opencode: 'bin/opencode.exe' },
              optionalDependencies: { [`opencode-${key}`]: OPENCODE_PIN.version },
            })
          );
          // Vendor postinstall may copy its chosen binary from a temporary package.
          // The managed install then contains the target without any platform sibling.
          fs.copyFileSync(path.join(path.dirname(manifest), 'bin', 'opencode.exe'), target);
          const selected = await inspectManagedInstall(arch);
          expect(selected).toMatchObject({
            name: `opencode-${key}`,
            sha256,
            shim: 'opencode.cmd',
            resolvedExecutable: 'opencode.exe',
          });

          const configured = path.join(home, 'configured.exe');
          fs.writeFileSync(configured, '');
          config.setDot('runtimes.opencode.binaryPath', configured);
          await expect(resolveOpenCodeBinaryPath()).resolves.toBe(configured);
        } finally {
          Object.defineProperty(process, 'platform', platform);
          Object.defineProperty(process, 'arch', architecture);
          vi.unstubAllEnvs();
          fs.rmSync(home, { recursive: true, force: true });
        }
      }
    );
  }
});
