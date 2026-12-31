import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, inject, it, vi } from 'vitest';
import { SidecarCustodyAttempt } from '../sidecar-custody.js';
import { readLiveMode } from './free-local/free-local-run.js';
import { prepareLiveSidecar, resolveLiveBinary } from './live-sidecar.js';
import { createLiveManagerCustody } from './pinned-manager-custody.js';

it('refuses mocked conformance before live setup', async () => {
  await expect(prepareLiveSidecar(readLiveMode({}), 'unused')).rejects.toThrow(
    'live conformance was not requested'
  );
});

it.skipIf(process.platform === 'win32')(
  'checks the exact executable before configuring a live run',
  () => {
    expect(resolveLiveBinary(tmpdir(), process.execPath)).toBe(process.execPath);
    expect(() => resolveLiveBinary(tmpdir(), 'opencode')).toThrow('absolute path');
    expect(() => resolveLiveBinary(tmpdir(), join(process.execPath, 'missing'))).toThrow(
      'absolute path'
    );
  }
);

it.runIf(process.platform === 'darwin')(
  'reports a missing observer before preparing a live home',
  async () => {
    try {
      vi.stubEnv('DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR', undefined);
      await expect(
        prepareLiveSidecar({ live: true, free: true, paid: false }, 'unused')
      ).rejects.toThrow('Prepare the macOS observer');
    } finally {
      vi.unstubAllEnvs();
    }
  }
);

const canOpenScope =
  process.platform === 'linux' ||
  (process.platform === 'darwin' &&
    (process.env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR !== undefined ||
      process.env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256 !== undefined));

it.runIf(canOpenScope)(
  'joins the live manager scope after readiness and output during shutdown',
  { timeout: 30_000 },
  async ({ signal }) => {
    const owned = createLiveManagerCustody(inject('openCodeCustody'), signal);
    const attempt = new SidecarCustodyAttempt(owned.port);
    const home = await mkdtemp(join(tmpdir(), 'opencode-synthetic-'));
    // Only a readiness line. No server, model, CLI, or inherited environment.
    const script = `
      const deadline = setTimeout(() => process.exit(1), 20000);
      process.on('SIGTERM', () => {
        clearTimeout(deadline);
        process.stderr.write('closing');
        process.stdout.write('closed');
      });
      process.stdout.write('opencode server listening on http://127.0.0.1:4321\\n');
    `;
    const terminal: string[] = [];
    try {
      const url = await attempt.start(
        process.execPath,
        ['-e', script],
        {
          HOME: home,
          DORK_HOME: join(home, 'dork'),
          CLAUDE_CONFIG_DIR: join(home, 'claude'),
          DORKOS_TEST_RUNTIME: 'true',
        },
        15_000,
        (detail) => terminal.push(detail)
      );
      expect(url).toBe('http://127.0.0.1:4321');
      expect(owned.report()).toEqual({ retain: true, failures: [] });
    } finally {
      await attempt.stop('shutdown');
      if (!attempt.blocked && !owned.report().retain)
        await rm(home, { recursive: true, force: true });
    }
    expect(attempt.blocked).toBe(false);
    expect(owned.report()).toEqual({ retain: false, failures: [] });
    expect(terminal).toEqual([]);
  }
);
