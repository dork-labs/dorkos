import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it, vi } from 'vitest';
import {
  ChildProcessLauncher,
  darwinObserverSelection,
  defaultChildLauncher,
} from '../child-process-launcher.js';

const observer = darwinObserverSelection();

const runFixture = promisify(execFile);
const fixture = fileURLToPath(new URL('./fixtures/eval-server.mjs', import.meta.url));
const fixtureEnv = observer
  ? {
      DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR: observer.directory,
      DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256: observer.manifestSha256,
    }
  : {};

it.runIf(process.platform === 'linux' || !!observer)(
  'boots and joins an owned POSIX eval server and reports its last stderr line on early exit',
  async () => {
    const { stdout } = await runFixture(process.execPath, [fixture, 'source'], {
      env: fixtureEnv,
      timeout: 45_000,
    });
    expect(stdout).toContain('source: ready, disposed, early exit with stderr');
  },
  50_000
);

it.runIf(process.platform === 'linux' || !!observer)(
  'joins the separate OpenCode owner before confirming eval disposal',
  async () => {
    const { stdout } = await runFixture(process.execPath, [fixture, 'source', 'peer'], {
      env: fixtureEnv,
      timeout: 30_000,
    });
    expect(stdout).toContain('"joined":true');
    expect(stdout).toContain('"withinBudget":true');
  },
  35_000
);

it.runIf(process.platform === 'darwin')(
  'requires a complete, valid Darwin selection once opted in',
  async () => {
    const opts = { serverEntry: '/fixture/stub', nodeExecPath: '/fixture/unused' };
    const choose = () => defaultChildLauncher(true, undefined, opts);
    try {
      vi.stubEnv('DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR', undefined);
      vi.stubEnv('DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256', undefined);
      expect(choose()).toBeInstanceOf(ChildProcessLauncher);
      vi.stubEnv('DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR', '/fixture');
      expect(choose).toThrow('Incomplete Darwin observer selection');
      vi.stubEnv('DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256', 'invalid');
      await expect(
        choose().launch({ dorkHome: '/fixture/.dork', host: '127.0.0.1', port: 1, env: {} })
      ).rejects.toThrow('Invalid Darwin observer proof selection');
    } finally {
      vi.unstubAllEnvs();
    }
  }
);
