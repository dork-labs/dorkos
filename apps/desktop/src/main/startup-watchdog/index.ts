/**
 * When the shell gives up on a server child that is still starting.
 *
 * A big install can take minutes to start, so a fixed window killed healthy
 * servers. The child now talks while it boots (`server-readiness.ts`): a beat
 * every few seconds, and the start and end of a data update. Two timers judge
 * it, both from spawn: silence ({@link STARTUP_SILENCE_MS}, reset by every
 * message and suspended during a data update, which blocks the child), and an
 * overall cap ({@link STARTUP_TIMEOUT_MS}) that holds whatever the child says.
 *
 * @module main/startup-watchdog
 */
import { STARTUP_SILENCE_MS, STARTUP_TIMEOUT_MS } from '../../shared/boot-timeouts';

/** Why startup gave up on a child that went quiet. */
const STARTUP_SILENT = 'DorkOS stopped responding while starting.';

/**
 * Why startup gave up at the cap. Nothing about the data: no test here proves
 * what a stop midway through a data update leaves, so the copy claims only that
 * the start was stopped. No advice to restart: the "DorkOS couldn't start"
 * dialog around it already gives it.
 */
const STARTUP_TOO_LONG = `DorkOS took over ${STARTUP_TIMEOUT_MS / 60_000} minutes to start, so it was stopped.`;

/** What a starting child says that the watchdog listens to. */
export type StartupMessage = 'booting' | 'migrating' | 'migrated';

/** The two timers over one start. */
export interface StartupWatchdog {
  /**
   * The child said something.
   *
   * @param step - With `booting`, the last boot step the server reached.
   */
  heard(message: StartupMessage, step?: string): void;
  /** The start is settled, either way: drop both timers. */
  stop(): void;
}

/**
 * Start watching a child that was just spawned.
 *
 * @param giveUp - Called at most once when a timer fires, with why (for the
 *   person), a log line naming the last boot step the server reported, and
 *   which timer it was.
 */
export function watchStartup(
  giveUp: (reason: string, logLine: string, kind: 'silent' | 'cap') => void
): StartupWatchdog {
  let migrating = false;
  let lastStep = 'none reported';
  let silence: NodeJS.Timeout | null = null;
  const quiet = (): void => {
    if (silence) clearTimeout(silence);
    silence = null;
  };
  const listen = (): void => {
    quiet();
    silence = setTimeout(
      () =>
        giveUp(
          STARTUP_SILENT,
          `Gave up after ${STARTUP_SILENCE_MS / 60_000} min of silence; last step: ${lastStep}`,
          'silent'
        ),
      STARTUP_SILENCE_MS
    );
  };
  const cap = setTimeout(
    () =>
      giveUp(
        STARTUP_TOO_LONG,
        `Gave up at the ${STARTUP_TIMEOUT_MS / 60_000} min cap` +
          `${migrating ? ' during a data update' : ''}; last step: ${lastStep}`,
        'cap'
      ),
    STARTUP_TIMEOUT_MS
  );
  listen();
  return {
    heard(message, step) {
      if (step) lastStep = step;
      if (message === 'migrating') migrating = true;
      if (message === 'migrated') migrating = false;
      // A data update blocks the child's event loop, so it has nothing to say
      // until it ends: only the cap holds meanwhile.
      if (migrating) quiet();
      else listen();
    },
    stop() {
      quiet();
      clearTimeout(cap);
    },
  };
}
