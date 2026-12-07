import {
  TELEMETRY_DISABLE_ENV_VARS,
  isEnvFlagOn,
  isTelemetryDisabledByEnv,
  type TelemetryEnv,
} from '@dorkos/shared/telemetry-consent';
import { readLoginShellEnv } from '../shell-path';
import { updaterLog } from './log';

/**
 * The desktop updater's background checks, and the switch that stops them
 * (DOR-5052).
 *
 * Checking GitHub for a newer version is a feature, not telemetry, but it is
 * still a request the app makes on its own, so it has an off switch: the same
 * `DORKOS_UPDATE_CHECK_DISABLED` the server and the `dorkos` command honour,
 * and the kill switches `DO_NOT_TRACK` and `DORKOS_TELEMETRY_DISABLED`, which
 * stop their update checks too. On the Mac each is read from the login shell
 * as well, the way the server child gets them, because an app opened from
 * Finder never sees a variable set in `~/.zshrc`.
 *
 * The switch stops only the checks nobody asked for: the one at launch and the
 * one every 4 hours. "Check for Updates…" in the app menu still asks, because
 * a person chose it.
 *
 * @module main/updater/background-checks
 */

/** The switch that stops update checks, shared with the server and the CLI. */
export const UPDATE_CHECK_DISABLE_ENV_VAR = 'DORKOS_UPDATE_CHECK_DISABLED';

/** Every variable that stops the background checks. */
const SWITCHES = [UPDATE_CHECK_DISABLE_ENV_VAR, ...TELEMETRY_DISABLE_ENV_VARS];

/**
 * Whether an environment turns the update checks off.
 *
 * @param env - The variables to read.
 */
export function updateChecksDisabledByEnv(env: TelemetryEnv): boolean {
  return isEnvFlagOn(env[UPDATE_CHECK_DISABLE_ENV_VAR]) || isTelemetryDisabledByEnv(env);
}

/**
 * Check now and then every `intervalMs`, unless a switch is on.
 *
 * The timer is unref'd, so it never keeps the app running on its own.
 *
 * @param check - Starts one background check.
 * @param intervalMs - How long to wait between checks.
 * @returns Whether the checks were started.
 */
export function startBackgroundChecks(check: () => void, intervalMs: number): boolean {
  // eslint-disable-next-line no-restricted-syntax -- the desktop has no env.ts; this is the app's own launch environment
  const inherited = process.env;
  if (updateChecksDisabledByEnv({ ...readLoginShellEnv(SWITCHES, inherited), ...inherited })) {
    updaterLog.info(
      `[updater] Background update checks are off (${SWITCHES.join(', ')}). ` +
        'Check for Updates in the app menu still works.'
    );
    return false;
  }
  check();
  setInterval(check, intervalMs).unref();
  return true;
}
