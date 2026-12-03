import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveOpenCodePlatformManifest } from '@dorkos/test-utils/opencode-binary';
import { initConfigManager } from '../../../../core/config-manager.js';
import { resolveOpenCodeBinaryPath } from '../../providers/check-dependencies.js';
import { resolveOpenCodeProvisionDir } from '../../providers/provision.js';
import { OPENCODE_PIN, sha256Of } from '../pinned-opencode.js';

describe('the installed Windows OpenCode layout', () => {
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
        vi.stubEnv('DORK_HOME', home);
        try {
          const config = initConfigManager(home);
          const modules = path.join(resolveOpenCodeProvisionDir(), 'node_modules');
          const wrapper = path.join(modules, 'opencode-ai');
          const shimName = process.platform === 'win32' ? 'opencode.cmd' : 'opencode';
          const shim = path.join(modules, '.bin', shimName);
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
            })
          );
          // Vendor postinstall may copy its chosen binary from a temporary package.
          // The managed install then contains the target without any platform sibling.
          fs.copyFileSync(path.join(path.dirname(manifest), 'bin', 'opencode.exe'), target);
          const selected = await resolveOpenCodeBinaryPath();
          expect(selected).toBe(shim);
          const selectedPackage = path.resolve(path.dirname(selected!), '..', 'opencode-ai');
          const { bin } = JSON.parse(
            fs.readFileSync(path.join(selectedPackage, 'package.json'), 'utf8')
          ) as {
            bin: { opencode: string };
          };
          expect(sha256Of(path.join(selectedPackage, bin.opencode))).toBe(sha256);

          const configured = path.join(home, shimName);
          fs.writeFileSync(configured, '');
          config.setDot('runtimes.opencode.binaryPath', configured);
          await expect(resolveOpenCodeBinaryPath()).resolves.toBe(configured);
        } finally {
          vi.unstubAllEnvs();
          fs.rmSync(home, { recursive: true, force: true });
        }
      }
    );
  }
});
