import { app, powerMonitor } from 'electron';
import {
  TELEMETRY_DISABLE_ENV_VARS,
  isEnvFlagOn,
  isTelemetryDisabledByEnv,
  type TelemetryEnv,
} from '@dorkos/shared/telemetry-consent';
import { readDesktopEnv } from '../../env';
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
 * The switch stops only the checks nobody asked for: at launch, on a timer, on
 * coming back to the app and on waking up. "Check for Updates…" in the app menu
 * and "Check for updates" in the header menu still ask, because a person chose
 * them.
 *
 * A check is three small requests to github.com pages, not to its rate-limited
 * API, so asking twice an hour is cheap. Checking again over an update that is
 * already staged is not: the updater stages the whole app a second time. So a
 * staged update keeps the slow pace, which still picks up a newer release, and
 * only the timer checks then: coming back to the app is when a person presses
 * Restart, and a check that breaks takes the restart card away.
 *
 * @module main/updater/background-checks
 */

/** The switch that stops update checks, shared with the server and the CLI. */
const UPDATE_CHECK_DISABLE_ENV_VAR = 'DORKOS_UPDATE_CHECK_DISABLED';

/** Every variable that stops the background checks. */
const SWITCHES = [UPDATE_CHECK_DISABLE_ENV_VAR, ...TELEMETRY_DISABLE_ENV_VARS];

/**
 * Whether an environment turns the update checks off.
 *
 * @param env - The variables to read.
 */
function updateChecksDisabledByEnv(env: TelemetryEnv): boolean {
  return isEnvFlagOn(env[UPDATE_CHECK_DISABLE_ENV_VAR]) || isTelemetryDisabledByEnv(env);
}

/** How often the timer looks. */
const CHECK_INTERVAL_MS = 30 * 60 * 1000;

/** The least time between two checks, however often the app is focused. */
const MIN_GAP_MS = 15 * 60 * 1000;

/** The least time between two checks while an update waits for a restart. */
const STAGED_GAP_MS = 4 * 60 * 60 * 1000;

/** How long after waking to check, so the network has time to come back. */
const WAKE_DELAY_MS = 10 * 1000;

/** What the updater is doing: nothing, downloading or restarting, or holding a staged update. */
export type UpdaterActivity = 'idle' | 'busy' | 'staged';

/**
 * Check now, then every half hour, and when the app is focused or the computer
 * wakes, unless a switch is on. Never more often than {@link MIN_GAP_MS}.
 *
 * The timers are unref'd, so they never keep the app running on their own.
 *
 * @param check - Starts one background check.
 * @param activity - What the updater is doing right now.
 * @returns Whether the checks were started.
 */
export function startBackgroundChecks(check: () => void, activity: () => UpdaterActivity): boolean {
  const inherited = readDesktopEnv();
  if (updateChecksDisabledByEnv({ ...readLoginShellEnv(SWITCHES, inherited), ...inherited })) {
    updaterLog.info(
      `[updater] Background update checks are off (${SWITCHES.join(', ')}). ` +
        'Check for Updates in the app menu still works.'
    );
    return false;
  }

  let lastCheckAt = Date.now();
  check();

  const checkIfDue = (): void => {
    const now = activity();
    if (now === 'busy') return;
    const gap = now === 'staged' ? STAGED_GAP_MS : MIN_GAP_MS;
    if (Date.now() - lastCheckAt < gap) return;
    lastCheckAt = Date.now();
    check();
  };
  const checkOnReturn = (): void => {
    if (activity() === 'idle') checkIfDue();
  };

  setInterval(checkIfDue, CHECK_INTERVAL_MS).unref();
  app.on('browser-window-focus', checkOnReturn);
  powerMonitor.on('resume', () => {
    setTimeout(checkOnReturn, WAKE_DELAY_MS).unref();
  });
  return true;
}
