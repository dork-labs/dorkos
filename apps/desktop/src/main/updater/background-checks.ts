import {
  isEnvFlagOn,
  isTelemetryDisabledByEnv,
  type TelemetryEnv,
} from '@dorkos/shared/telemetry-consent';
import { readDesktopEnv } from '../../env';
import { OFF_SWITCHES, readLoginShellEnv, whenLoginShellAnswers } from '../shell-path';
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
 * Finder never sees a variable set in `~/.zshrc`. Until the shell has answered,
 * nobody knows whether one is set, so the app makes no check of its own.
 *
 * The switch stops only the checks nobody asked for: the one at launch and the
 * one every 4 hours. "Check for Updates…" in the app menu still asks, because
 * a person chose it.
 *
 * @module main/updater/background-checks
 */

/**
 * Whether an environment turns the update checks off.
 *
 * @param env - The variables to read.
 */
function updateChecksDisabledByEnv(env: TelemetryEnv): boolean {
  return isEnvFlagOn(env.DORKOS_UPDATE_CHECK_DISABLED) || isTelemetryDisabledByEnv(env);
}

/**
 * Check now and then every `intervalMs`, unless a switch is on. "Now" is once
 * the login shell has said whether one is.
 *
 * The timer is unref'd, so it never keeps the app running on its own.
 *
 * @param check - Starts one background check.
 * @param intervalMs - How long to wait between checks.
 */
export function startBackgroundChecks(check: () => void, intervalMs: number): void {
  whenLoginShellAnswers(() => {
    const inherited = readDesktopEnv();
    if (
      updateChecksDisabledByEnv({ ...readLoginShellEnv(OFF_SWITCHES, inherited), ...inherited })
    ) {
      updaterLog.info(
        `[updater] Background update checks are off (${OFF_SWITCHES.join(', ')}). ` +
          'Check for Updates in the app menu still works.'
      );
      return;
    }
    check();
    setInterval(check, intervalMs).unref();
  });
}
