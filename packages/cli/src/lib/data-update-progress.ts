/**
 * Print the server's data update in the terminal while `dorkos` starts.
 *
 * After an upgrade the first start backs up and updates the local database,
 * which takes minutes on a big install. The server reports each step to a hook
 * on a process global (`startup/boot-watch/migration-phase.ts`); the
 * CLI leaves one there before it imports the server, and prints one line per
 * step, a reminder every 30 seconds, and how it ended. A start with nothing to
 * update sends only boot beats (`alive`), and a new install's first start
 * (`firstBoot`) is not an update, so both print nothing.
 *
 * @module lib/data-update-progress
 */
import { formatElapsed } from '../../server/lib/format-duration.js';

/** Where the server looks for the hook. Mirrors the server's own copy. */
const MIGRATION_PHASE = Symbol.for('dorkos.desktop.migrationPhase');

/** How often a long step gets a "still updating" line. */
const STILL_UPDATING_MS = 30_000;

/** What the server tells the hook. Mirrors `MigrationPhaseEvent` in the server. */
type MigrationPhaseEvent =
  /** The server's boot beat (`boot-progress.ts`); the terminal ignores it. */
  | { phase: 'alive'; step: string }
  | { phase: 'start'; pending: number; total: number; firstBoot: boolean }
  /** The update runs in a worker thread; the terminal ignores it. */
  | { phase: 'in-worker' }
  | { phase: 'step'; step: number; total: number; name: string }
  | { phase: 'heartbeat'; elapsedMs: number }
  | { phase: 'end' }
  | { phase: 'failed'; step: number; total: number; error: string };

/** The process surface the printer uses; a test passes its own. */
export interface ProgressProcess {
  /** Where the lines go. */
  write: (line: string) => void;
  /** Runs first on Ctrl+C. */
  prependListener: (signal: 'SIGINT', listener: () => void) => unknown;
  /** Removes it once the update is over. */
  off: (signal: 'SIGINT', listener: () => void) => unknown;
  /** Milliseconds now. */
  now: () => number;
}

const realProcess: ProgressProcess = {
  write: (line) => process.stdout.write(`${line}\n`),
  prependListener: (signal, listener) => process.prependListener(signal, listener),
  off: (signal, listener) => process.off(signal, listener),
  now: () => Date.now(),
};

/**
 * Leave the hook that prints the data update, unless one is already there.
 *
 * @param scope - Where the server looks; `globalThis` by default.
 * @param proc - Output, Ctrl+C and the clock; the real process by default.
 */
export function installDataUpdateProgress(
  scope: Record<symbol, unknown> = globalThis as Record<symbol, unknown>,
  proc: ProgressProcess = realProcess
): void {
  if (scope[MIGRATION_PHASE]) return;
  let startedAt = 0;
  let reminders = 0;
  let quiet = false;
  // Says it only: the server's own listener, next in line, stops the process at
  // once (`migration-phase.ts`), so a worker deep in one statement can't hold it.
  const onCtrlC = () => {
    proc.write('Stopped. Nothing is lost, but the update starts over next time.');
  };
  scope[MIGRATION_PHASE] = (event: MigrationPhaseEvent) => {
    if (event.phase === 'start') quiet = event.firstBoot === true;
    if (quiet) return;
    switch (event.phase) {
      case 'start':
        startedAt = proc.now();
        proc.prependListener('SIGINT', onCtrlC);
        break;
      case 'step':
        proc.write(`Updating your data (step ${event.step} of ${event.total})`);
        break;
      case 'heartbeat':
        if (Math.floor(event.elapsedMs / STILL_UPDATING_MS) > reminders) {
          reminders = Math.floor(event.elapsedMs / STILL_UPDATING_MS);
          proc.write(`  Still updating · ${formatElapsed(event.elapsedMs)}`);
        }
        break;
      case 'end':
        proc.off('SIGINT', onCtrlC);
        proc.write(`Data updated in ${formatElapsed(proc.now() - startedAt)}.`);
        break;
      case 'failed':
        proc.off('SIGINT', onCtrlC);
        proc.write("Couldn't update your data. Nothing was changed.");
        proc.write(`Step ${event.step} of ${event.total}: ${event.error}`);
        break;
    }
  };
}
