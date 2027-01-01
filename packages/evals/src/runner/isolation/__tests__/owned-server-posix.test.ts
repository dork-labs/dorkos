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
  'requires a valid observer only for OpenCode evals on macOS',
  async () => {
    const opts = { serverEntry: '/fixture/stub', nodeExecPath: '/fixture/unused' };
    const choose = () => defaultChildLauncher(true, undefined, opts);
    try {
      vi.stubEnv('DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR', undefined);
      vi.stubEnv('DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256', undefined);
      expect(defaultChildLauncher(false, undefined, opts)).toBeInstanceOf(ChildProcessLauncher);
      expect(choose).toThrow('Prepare the macOS observer');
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

it.runIf(process.platform === 'linux' || !!observer)(
  'reaps nested test sidecars after abrupt eval-parent exit while an unrelated control survives',
  async () => {
    const source = fileURLToPath(new URL('./fixtures/eval-parent-exit.mjs', import.meta.url));
    const { stdout } = await runFixture(process.execPath, [source], {
      env: fixtureEnv,
      timeout: 40_000,
    });
    const receipt = JSON.parse(stdout.trim());
    expect(receipt).toMatchObject({ kind: 'eval-parent-exit', confirmed: true });
    expect(receipt.observations).toHaveLength(1);
    expect(receipt.observations[0]).toMatchObject({ allAbsent: true, positiveResponsive: true });
  },
  45_000
);
