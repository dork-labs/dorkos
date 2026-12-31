import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { composeOpenCodeSidecarOwnership } from '../../../../startup/runtimes/opencode-sidecar.js';
import { prepareFreeLocalRun, type LiveMode } from './free-local/free-local-run.js';

/**
 * The `opencode` binary a live run should boot.
 *
 * `DORKOS_OPENCODE_BINARY` wins, then the DorkOS-provisioned install under the
 * operator's real `~/.dork` (which is where `Settings → Runtimes → OpenCode`
 * puts it, and it is NOT on `PATH`), then a plain `opencode` for a machine that
 * installed one itself. `resolveDorkHome()` is deliberately not consulted: under
 * vitest it answers `<cwd>/.temp/.dork`, which never holds a provisioned copy.
 */
function resolveLiveBinary(): string {
  const override = process.env.DORKOS_OPENCODE_BINARY;
  if (override) return override;
  const provisioned = path.join(
    os.homedir(),
    '.dork',
    'runtimes',
    'opencode',
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'opencode.cmd' : 'opencode'
  );
  return fs.existsSync(provisioned) ? provisioned : 'opencode';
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
 * @returns The shared manager and the temporary home to remove after shutdown.
 */
export async function prepareLiveSidecar(mode: LiveMode, paidModel: string) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dorkos-opencode-live-home-'));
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
          binaryPath: resolveLiveBinary(),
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
  // On POSIX the host owner observes worker loss. Configured Windows binaries
  // still use the direct launch path. This port cannot observe the test runner.
  const custody = composeOpenCodeSidecarOwnership(dorkHome);
  return { home, manager: new OpenCodeServerManager({ custody }) };
}
