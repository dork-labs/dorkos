import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inject } from 'vitest';
import { composeOpenCodeSidecarOwnership } from '../../../../startup/runtimes/opencode-sidecar.js';
import { prepareFreeLocalRun, type LiveMode } from './free-local/free-local-run.js';
import { createLiveManagerCustody } from './pinned-manager-custody.js';

/** Select an installed CLI before the manager checks the configured file. */
export function resolveLiveBinary(home: string, override?: string): string {
  const windows = process.platform === 'win32';
  const provisioned = path.join(
    home,
    '.dork',
    'runtimes',
    'opencode',
    'node_modules',
    '.bin',
    windows ? 'opencode.cmd' : 'opencode'
  );
  if (windows) return override || (fs.existsSync(provisioned) ? provisioned : 'opencode');
  const selected = override || provisioned;
  // A bare command fails the manager's configured-file check. Never check a
  // name in the worktree and then execute a different file found on PATH.
  if (!path.isAbsolute(selected) || !fs.existsSync(selected)) {
    throw new Error(
      'Set DORKOS_OPENCODE_BINARY to the absolute path of the installed OpenCode CLI.'
    );
  }
  return selected;
}

/**
 * Stand up a THROWAWAY `DORK_HOME` for a live run and point the config manager
 * at it, so the sidecar has a `runtimes.opencode` section to boot from without
 * this suite ever reading or writing the operator's real config.
 *
 * In FREE mode it confines OpenCode to a local model (`prepareFreeLocalRun`).
 * In PAID mode it also writes an `OPENCODE_CONFIG` file pinning the model and
 * exports the variable, which the sidecar merges with the ask-ruleset DorkOS
 * injects as `OPENCODE_CONFIG_CONTENT`.
 *
 * @param mode - The existing live-mode decision made by the conformance suite.
 * @param paidModel - The model pin used only by the paid smoke.
 * @returns The shared manager and the shutdown that confirms ownership before removing its home.
 */
export async function prepareLiveSidecar(mode: LiveMode, paidModel: string) {
  if (!mode.live) throw new Error('OpenCode live conformance was not requested');
  if (
    process.platform === 'darwin' &&
    (!process.env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_DIR ||
      !process.env.DORKOS_TEST_CUSTODY_DARWIN_OBSERVER_MANIFEST_SHA256)
  )
    throw new Error('Prepare the macOS observer first. See contributing/paid-paths.md.');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-opencode-live-home-'));
  try {
    return await configureLiveSidecar(home, mode, paidModel);
  } catch (error) {
    // No manager has been handed out, so no native start is possible yet.
    fs.rmSync(home, { recursive: true, force: true });
    throw error;
  }
}

async function configureLiveSidecar(home: string, mode: LiveMode, paidModel: string) {
  fs.mkdirSync(path.join(home, '.dork'), { recursive: true });
  const dorkHome = path.join(home, '.dork');
  fs.writeFileSync(
    path.join(dorkHome, 'config.json'),
    JSON.stringify({
      // A PARTIAL `runtimes` section, deliberately: `conf` merges its defaults
      // at the top level, so this replaces the whole section — and the only
      // thing a live sidecar boot reads out of it is `runtimes.opencode`.
      runtimes: {
        default: 'opencode',
        opencode: {
          enabled: true,
          binaryPath: resolveLiveBinary(os.homedir(), process.env.DORKOS_OPENCODE_BINARY),
          port: 0,
          provider: mode.paid ? 'openrouter' : null,
          baseURL: null,
          defaultModel: mode.paid ? paidModel : null,
          defaultTrustStop: null,
        },
      },
    }),
    'utf8'
  );
  (await import('../../../core/config-manager.js')).initConfigManager(dorkHome);

  if (mode.free) prepareFreeLocalRun(process.env, home);
  if (mode.paid) {
    const configFile = path.join(home, 'opencode.json');
    fs.writeFileSync(configFile, JSON.stringify({ model: paidModel }), 'utf8');
    // This suite owns the sidecar's environment for a manually-armed live run;
    // `server-manager.ts` preserves OPENCODE_CONFIG and supported model keys
    // in the projected turn environment, which is how the pin and key reach it.
    process.env.OPENCODE_CONFIG = configFile;
  }
  const { OpenCodeServerManager } = await import('../server-manager.js');
  const suite = new AbortController();
  // A POSIX run must bind to Vitest main as well as this worker. Configured
  // Windows binaries keep the existing host path until that backend is proved.
  const owned =
    process.platform === 'linux' || process.platform === 'darwin'
      ? createLiveManagerCustody(inject('openCodeCustody'), suite.signal)
      : undefined;
  const custody = owned ? owned.port : composeOpenCodeSidecarOwnership(dorkHome);
  const manager = new OpenCodeServerManager({ custody });
  return {
    manager,
    async shutdown() {
      try {
        await manager.shutdown();
        const report = owned?.report();
        if (report?.retain || report?.failures.length)
          throw new Error(
            'OpenCode live sidecar cleanup could not be verified. Temporary folders retained.'
          );
        fs.rmSync(home, { recursive: true, force: true });
      } finally {
        suite.abort();
      }
    },
  };
}
